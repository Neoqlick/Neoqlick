import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { toAccountLocale } from '../../common/schemas/common.schemas.js';
import { AppConfigService } from '../../config/app-config.service.js';
import type { CruisingProfile } from '../../generated/prisma/client.js';
import { MailService } from '../mail/mail.service.js';
import { sharesContact } from '../swipe/swipe-chat-guard.js';
import {
  EMBEDDED_ATTENDEES,
  CruisingCommunityRepository,
  type AttendanceFacts,
  type MeetupRow,
  type MeetupScope,
} from './cruising-community.repository.js';
import {
  addDays,
  confirmedExpiry,
  formatDay,
  goneEnds,
  MEETUP_KEEP_MS,
  meetupEnd,
  meetupIsOver,
  meetupTimeProblem,
  parseDay,
  SAFETY_ALERTS_PER_DAY,
  SAFETY_KEEP_MS,
  safetyActive,
  safetyExpiry,
  tripDatesProblem,
  tripsOverBefore,
  utcDay,
  VISITORS_WINDOW_DAYS,
  type SafetyKind,
} from './cruising-community.rules.js';
import {
  type MeetupInput,
  type MeetupsQuery,
  type SafetyAlertInput,
  type TripInput,
} from './cruising-community.schemas.js';
import { cruisingNoticeEmail } from './cruising-emails.js';
import { CruisingNotificationsService } from './cruising-notifications.service.js';
import { CruisingPushService } from './cruising-push.service.js';
import { cruisingKindPush, hasCruisingPush } from './cruising-push-state.js';
import { isSuspended, pageCursor, parsePageCursor, type Bbox } from './cruising.rules.js';
import { CruisingRepository } from './cruising.repository.js';
import { MAX_ACTIVE_IN_BOX, MAX_SPOTS_IN_CITY } from './cruising.schemas.js';
import { spotSummary, type CruisingSpotSummary } from './cruising.service.js';
import { CruisingSocialService } from './cruising-social.service.js';
import { ROOM_KEEP_MS } from './cruising-rooms.rules.js';

const DAY_MS = 24 * 60 * 60 * 1000;
/** Meetups, trips and alerts that are over are deleted by a check this often. */
const CLEANUP_EVERY_MS = 60 * 60 * 1000;
/** The spots a trip card shows. */
const TRIP_SPOTS = 5;
/** The meetups a trip card shows. */
const TRIP_MEETUPS = 10;
/** Meetups and visitors one page of their lists holds. */
const MEETUPS_PAGE = 100;
const VISITORS_PAGE = 100;
/** Attendees told of a cancellation in one go. */
const NOTIFY_BATCH = 100;
/** Trips, and people going to a meetup, one page of a list holds. */
const TRIPS_PAGE = 20;
const ATTENDEES_PAGE = 100;
/** What a meetup shows of the people going without asking for a page. */
const NO_FACTS: AttendanceFacts = { hidden: 0, mine: null };

/** A member as lists name them. */
type ProfileBits = {
  nickname: string | null;
  user: { adultVerification: { status: string } | null };
  suspendedAt: Date | null;
  suspendedUntil: Date | null;
} | null;

export interface CruisingMeetupView {
  id: string;
  spot: {
    id: string;
    slug: string;
    name: string;
    city: string;
    citySlug: string;
    countryCode: string;
  };
  startsAt: string;
  endsAt: string;
  title: string;
  description: string;
  /** Null: no limit. */
  capacity: number | null;
  /** Who said "I'm going" (anonymous ones too), without the people hidden from me. */
  going: number;
  /** No room left. */
  full: boolean;
  /** I am the host. */
  mine: boolean;
  /** My own "I'm going", or null. */
  attending: { anonymous: boolean } | null;
  host: { nickname: string; verified: boolean };
  /** The ones going who aren't anonymous. */
  attendees: { nickname: string; verified: boolean }[];
  /** More people go than the ones read for `attendees`: the rest is on their own page. */
  moreAttendees: boolean;
}

export interface CruisingTripView {
  id: string;
  countryCode: string;
  citySlug: string;
  city: string;
  from: string;
  to: string;
  listed: boolean;
  /** The city's spots with the most people now, then the best rated. */
  spots: (CruisingSpotSummary & { here: number })[];
  /** The city's meetups during the trip. */
  meetups: CruisingMeetupView[];
}

export interface CruisingVisitorView {
  nickname: string;
  verified: boolean;
  from: string;
  to: string;
}

export interface CruisingSafetyAlertView {
  id: string;
  kind: SafetyKind;
  note: string | null;
  createdAt: string;
  expiresAt: string;
  confirmations: number;
  /** I posted it (only ever said to the poster: the poster is never shown to others). */
  mine: boolean;
  /** What I said about it, if anything. */
  myVote: 'CONFIRM' | 'GONE' | null;
}

/** Whether a profile is someone a list may name now. */
function named(
  profile: ProfileBits,
  now: Date,
): profile is NonNullable<ProfileBits> & {
  nickname: string;
} {
  return !!profile?.nickname && !isSuspended(profile, now);
}

/**
 * Cruising: meetups at spots, trips and "Visiting
 * soon" and safety alerts. Everything here is for entered members;
 * texts go through the contact filter; nothing sent outside the app names a spot or a person.
 */
@Injectable()
export class CruisingCommunityService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(CruisingCommunityService.name);
  private timers: NodeJS.Timeout[] = [];
  /** Alerts and notices still being sent after their request answered. */
  private readonly pending = new Set<Promise<unknown>>();

  constructor(
    private readonly community: CruisingCommunityRepository,
    private readonly repository: CruisingRepository,
    private readonly social: CruisingSocialService,
    private readonly push: CruisingPushService,
    private readonly mail: MailService,
    private readonly config: AppConfigService,
    private readonly notifications: CruisingNotificationsService,
  ) {}

  onApplicationBootstrap(): void {
    if (this.config.isTest) return;
    this.timers.push(setInterval(() => void this.cleanup(), CLEANUP_EVERY_MS).unref());
  }

  onApplicationShutdown(): void {
    for (const timer of this.timers) clearInterval(timer);
  }

  /** Runs `work` after the request has answered: its errors are logged, never thrown. */
  private later(work: () => Promise<unknown>, what: string): void {
    const task: Promise<unknown> = Promise.resolve()
      .then(work)
      .catch((error: unknown) => {
        this.logger.error(`Cruising ${what} failed: ${String(error)}`);
      })
      .finally(() => this.pending.delete(task));
    this.pending.add(task);
  }

  /** Waits for the alerts and notices still being sent (for tests). */
  async idle(): Promise<void> {
    while (this.pending.size > 0) await Promise.all(this.pending);
  }

  /**
   * Deletes meetups 7 days after they end, trips the day after their last day, safety alerts a
   * day after they expire and city room messages after 7 days.
   */
  async cleanup(now = new Date()): Promise<void> {
    try {
      await this.community.deleteMeetupsEndedBefore(new Date(now.getTime() - MEETUP_KEEP_MS));
      await this.community.deleteTripsEndedBefore(tripsOverBefore(now));
      await this.community.deleteSafetyAlertsExpiredBefore(
        new Date(now.getTime() - SAFETY_KEEP_MS),
      );
      // City room messages go after 7 days.
      await this.community.deleteRoomMessagesBefore(new Date(now.getTime() - ROOM_KEEP_MS));
    } catch (error) {
      this.logger.error(`Cruising phase 5 cleanup failed: ${String(error)}`);
    }
  }

  // ---- Who may do what ---------------------------------------------------------------------------

  /** A member who has entered with the current rules (a suspended one can still read). */
  private async entered(userId: string): Promise<CruisingProfile> {
    const profile = await this.repository.findProfile(userId);
    if (!profile || profile.termsVersion !== this.config.cruisingTermsVersion) {
      throw new ForbiddenException('Confirm your age and accept the rules first');
    }
    return profile;
  }

  /** A member who may write now. */
  private async allowed(userId: string, now: Date): Promise<CruisingProfile> {
    const profile = await this.entered(userId);
    if (isSuspended(profile, now)) throw new ForbiddenException('Your account is suspended');
    return profile;
  }

  private needNickname(profile: CruisingProfile): void {
    if (!profile.nickname) throw new ConflictException('Choose a nickname first');
  }

  private async liveSpot(spotId: string) {
    const spot = await this.repository.findSpot(spotId);
    if (!spot || spot.status !== 'LIVE') throw new NotFoundException('Spot not found');
    return spot;
  }

  /** A text that shares a phone number, an email, a link or an outside app is refused. */
  private checkText(...texts: (string | null | undefined)[]): void {
    if (texts.some((text) => text && sharesContact(text))) {
      throw new BadRequestException(
        'For your safety, phone numbers, emails, links and other apps cannot be shared here',
      );
    }
  }

  // ---- Meetups ---------------------------------------------------------------------

  /**
   * A meetup as `viewerId` sees it. The counts (`going`, `full`, `attending`) come from the whole
   * attendance (`facts`), never from the attendees embedded here, which are only the first
   * `EMBEDDED_ATTENDEES` to join: the rest is `attendees(meetupId, after)`.
   */
  private meetupView(
    row: MeetupRow,
    viewerId: string,
    hidden: ReadonlySet<string>,
    now: Date,
    facts: AttendanceFacts = NO_FACTS,
  ): CruisingMeetupView {
    const visible = row.attendees.filter(
      (attendee) =>
        attendee.userId === viewerId ||
        (!hidden.has(attendee.userId) && !isSuspended(attendee.user.cruisingProfile, now)),
    );
    const total = row._count.attendees;
    const host = row.host.cruisingProfile;
    return {
      id: row.id,
      spot: {
        id: row.spot.id,
        slug: row.spot.slug,
        name: row.spot.name,
        city: row.spot.city,
        citySlug: row.spot.citySlug,
        countryCode: row.spot.countryCode,
      },
      startsAt: row.startsAt.toISOString(),
      endsAt: row.endsAt.toISOString(),
      title: row.title,
      description: row.description,
      capacity: row.capacity,
      going: Math.max(0, total - facts.hidden),
      full: row.capacity !== null && total >= row.capacity,
      mine: row.hostId === viewerId,
      attending: facts.mine,
      host: {
        nickname: host?.nickname ?? '—',
        verified: host?.user.adultVerification?.status === 'APPROVED',
      },
      attendees: visible.flatMap((attendee) => {
        const profile = attendee.user.cruisingProfile;
        return !attendee.anonymous && named(profile, now)
          ? [
              {
                nickname: profile.nickname,
                verified: profile.user.adultVerification?.status === 'APPROVED',
              },
            ]
          : [];
      }),
      moreAttendees: total > EMBEDDED_ATTENDEES,
    };
  }

  /**
   * Upcoming meetups: at a spot, in a city or a country, or, with no filter, at my favourite spots,
   * in my country and my trips' countries, and the ones I host or go to. With `member`, a
   * profile's: the ones that member hosts or goes to without being anonymous (`404` for an unknown,
   * suspended or blocked member, like their profile).
   */
  async meetups(
    userId: string,
    query: MeetupsQuery,
    now = new Date(),
  ): Promise<{ items: CruisingMeetupView[]; nextCursor: string | null }> {
    const start = query.after ? parsePageCursor(query.after) : undefined;
    if (start === null) throw new BadRequestException('Invalid page');
    const me = await this.entered(userId);
    const hidden = await this.repository.hiddenIds(userId);
    let scope: MeetupScope;
    if (query.member) {
      const target = await this.repository.findProfileByNickname(query.member);
      if (
        !target?.nickname ||
        isSuspended(target, now) ||
        (target.userId !== userId && hidden.includes(target.userId))
      ) {
        throw new NotFoundException('Member not found');
      }
      scope = { publicMemberId: target.userId };
    } else if (query.spotId) scope = { spotIds: [query.spotId] };
    else if (query.countryCode) {
      scope = { countryCode: query.countryCode, citySlug: query.citySlug };
    } else {
      const tripCountries = await this.community.tripCountries(userId, utcDay(now));
      scope = {
        favoriteOf: userId,
        countries: [...new Set([...(me.country ? [me.country] : []), ...tripCountries])],
        memberId: userId,
      };
    }
    const found = await this.community.upcomingMeetups(scope, now, hidden, MEETUPS_PAGE + 1, start);
    const rows = found.slice(0, MEETUPS_PAGE);
    const last = rows.at(-1);
    const nextCursor =
      found.length > MEETUPS_PAGE && last ? pageCursor(last.startsAt, last.id) : null;
    const hiddenSet = new Set(hidden);
    const facts = await this.community.attendanceFacts(
      rows.map((row) => row.id),
      userId,
      hidden,
      now,
    );
    return {
      items: rows.map((row) =>
        this.meetupView(row, userId, hiddenSet, now, facts.get(row.id) ?? NO_FACTS),
      ),
      nextCursor,
    };
  }

  /** Plans a meetup at a LIVE spot; the members who saved the spot are told. */
  async createMeetup(
    userId: string,
    input: MeetupInput,
    now = new Date(),
  ): Promise<CruisingMeetupView> {
    const me = await this.allowed(userId, now);
    this.needNickname(me);
    const spot = await this.liveSpot(input.spotId);
    const startsAt = new Date(input.startsAt);
    const problem = meetupTimeProblem(startsAt, input.hours, now);
    if (problem === 'too-soon') {
      throw new BadRequestException('A meetup starts at least 30 minutes from now');
    }
    if (problem === 'too-far') {
      throw new BadRequestException('A meetup starts at most 30 days from now');
    }
    if (problem) throw new BadRequestException('A meetup lasts 1 to 4 hours');
    this.checkText(input.title, input.description);
    const row = await this.community.createMeetup({
      spotId: spot.id,
      hostId: userId,
      title: input.title,
      description: input.description,
      startsAt,
      endsAt: meetupEnd(startsAt, input.hours),
      capacity: input.capacity ?? null,
      createdAt: now,
    });
    this.later(() => this.social.alertFavorites(spot.id, userId, now, 'meetup'), 'meetup alerts');
    return this.meetupView(row, userId, new Set(), now);
  }

  /**
   * The people going to a meetup who are named (not anonymous, not hidden from me, not
   * suspended), in the order they joined, a page of `ATTENDEES_PAGE`; `nextCursor` goes back as
   * `after` for the next one. This is how a meetup with more people than the card embeds stays
   * reachable.
   */
  async attendees(
    userId: string,
    meetupId: string,
    after: string | undefined,
    now = new Date(),
  ): Promise<{ items: { nickname: string; verified: boolean }[]; nextCursor: string | null }> {
    await this.entered(userId);
    await this.visibleMeetup(userId, meetupId, now);
    const start = after ? parsePageCursor(after) : undefined;
    if (start === null) throw new BadRequestException('Invalid page');
    const hidden = await this.repository.hiddenIds(userId);
    const found = await this.community.namedAttendees(
      meetupId,
      hidden,
      now,
      ATTENDEES_PAGE + 1,
      start,
    );
    const rows = found.slice(0, ATTENDEES_PAGE);
    const last = rows.at(-1);
    return {
      items: rows.flatMap((row) => {
        const profile = row.user.cruisingProfile;
        return named(profile, now)
          ? [
              {
                nickname: profile.nickname,
                verified: profile.user.adultVerification?.status === 'APPROVED',
              },
            ]
          : [];
      }),
      nextCursor:
        found.length > ATTENDEES_PAGE && last ? pageCursor(last.createdAt, last.userId) : null,
    };
  }

  /** A meetup I can see: LIVE, at a LIVE spot, its host not hidden from me nor suspended. */
  private async visibleMeetup(userId: string, meetupId: string, now: Date): Promise<MeetupRow> {
    const row = await this.community.findMeetup(meetupId);
    if (
      !row ||
      row.status !== 'LIVE' ||
      row.spot.status !== 'LIVE' ||
      isSuspended(row.host.cruisingProfile, now) ||
      (row.hostId !== userId && (await this.repository.hiddenIds(userId)).includes(row.hostId))
    ) {
      throw new NotFoundException('Meetup not found');
    }
    return row;
  }

  /** "I'm going" (or switches the anonymous flag): `409` when it is full or over. */
  async attend(
    userId: string,
    meetupId: string,
    anonymous: boolean,
    now = new Date(),
  ): Promise<void> {
    const me = await this.allowed(userId, now);
    this.needNickname(me);
    const row = await this.visibleMeetup(userId, meetupId, now);
    if (row.hostId === userId) throw new ConflictException('You are hosting this meetup');
    if (meetupIsOver(row.endsAt, now)) throw new ConflictException('This meetup is over');
    const result = await this.community.attend(
      row.id,
      row.hostId,
      userId,
      anonymous,
      row.capacity,
      now,
    );
    // A block that landed after the check above answers as a block always does.
    if (result === 'blocked') throw new NotFoundException('Meetup not found');
    if (result === 'full') throw new ConflictException('This meetup is full');
  }

  /** I'm not going after all (not going is fine). */
  async leave(userId: string, meetupId: string): Promise<void> {
    await this.entered(userId);
    const row = await this.community.findMeetup(meetupId);
    if (!row) throw new NotFoundException('Meetup not found');
    await this.community.leave(row.id, userId);
  }

  /** The host cancels: the attendees are told it was cancelled, never which one. */
  async cancelMeetup(userId: string, meetupId: string, now = new Date()): Promise<void> {
    await this.entered(userId);
    const row = await this.community.findMeetup(meetupId);
    if (!row || row.hostId !== userId || row.status === 'CANCELLED') {
      throw new NotFoundException('Meetup not found');
    }
    if (meetupIsOver(row.endsAt, now)) throw new ConflictException('This meetup is over');
    await this.community.setMeetupStatus(row.id, 'CANCELLED');
    this.later(() => this.notifyCancelled(row.id, now), 'meetup cancellation');
  }

  /**
   * Tells each attendee that a meetup they joined was cancelled: on their devices, or by email when
   * they have none (unless they turned Cruising's emails off). Suspended members aren't told.
   */
  async notifyCancelled(meetupId: string, now = new Date()): Promise<number> {
    const host = (await this.community.findMeetup(meetupId))?.hostId ?? null;
    let told = 0;
    // A page of attendees at a time, so a meetup of thousands is never read, mailed or pushed in
    // one go.
    for (let after: string | undefined; ;) {
      const recipients = await this.community.attendeeRecipients(meetupId, NOTIFY_BATCH, after);
      const pushTo = new Set<string>();
      const centre: string[] = [];
      const mails: Promise<void>[] = [];
      for (const user of recipients) {
        const profile = user.cruisingProfile;
        if (!profile) continue;
        // The centre hears of it whatever the member's standing; the push and the email do not.
        centre.push(user.id);
        if (isSuspended(profile, now)) continue;
        const locale = toAccountLocale(user.locale);
        if (this.push.enabled && hasCruisingPush(user)) {
          // With a device the alert goes by push when the member's choice for it is on, else by nothing.
          if (cruisingKindPush(user, 'MEETUP_CANCELLED')) {
            pushTo.add(user.id);
            told += 1;
          }
        } else if (profile.emailAlerts) {
          told += 1;
          mails.push(
            this.mail
              .send(
                cruisingNoticeEmail(
                  user.email,
                  locale,
                  'meetup-cancelled',
                  null,
                  this.config.webappUrl('cruising'),
                  this.config.siteUrl,
                ),
              )
              .catch((error: unknown) => {
                this.logger.error(`Cruising email not sent: ${String(error)}`);
              }),
          );
        }
      }
      await Promise.all(mails);
      try {
        await this.notifications.notifyMany(centre, 'MEETUP_CANCELLED', { meetupId }, now, {
          actorId: host,
          pushTo,
        });
      } catch (error) {
        // The people of the pages after this one are still told.
        this.logger.error(`A cancelled meetup was not told to a page of people: ${String(error)}`);
      }
      if (recipients.length < NOTIFY_BATCH) return told;
      after = recipients.at(-1)?.id;
    }
  }

  // ---- Trips -----------------------------------------------------------------------

  /**
   * My trips that haven't ended, each with the city's busiest spots and its meetups then: a page
   * of `TRIPS_PAGE`, with `nextCursor` (sent back as `after`) while there are more. Trips to
   * the same city share one look at the city.
   */
  async trips(
    userId: string,
    after?: string,
    now = new Date(),
  ): Promise<{ items: CruisingTripView[]; nextCursor: string | null }> {
    await this.entered(userId);
    const start = after ? parsePageCursor(after) : undefined;
    if (start === null) throw new BadRequestException('Invalid page');
    const found = await this.community.myTrips(userId, utcDay(now), TRIPS_PAGE + 1, start);
    const rows = found.slice(0, TRIPS_PAGE);
    const last = rows.at(-1);
    const nextCursor =
      found.length > TRIPS_PAGE && last ? pageCursor(last.startsOn, last.id) : null;
    const hidden = await this.repository.hiddenIds(userId);
    const hiddenSet = new Set(hidden);
    // One look at each city's spots, and at each window's meetups, however many trips share them.
    const spotLooks = new Map<string, Promise<CruisingTripView['spots']>>();
    const meetupLooks = new Map<string, Promise<MeetupRow[]>>();
    const spotsOf = (trip: { countryCode: string; citySlug: string }) => {
      const key = `${trip.countryCode}/${trip.citySlug}`;
      let look = spotLooks.get(key);
      if (!look) {
        look = (async () => {
          const spots = await this.repository.citySpots(
            trip.countryCode,
            trip.citySlug,
            MAX_SPOTS_IN_CITY,
          );
          const here = await this.repository.hereAt(
            spots.map((spot) => spot.id),
            now,
            hidden,
          );
          return spots
            .map((spot) => ({ ...spotSummary(spot), here: here.get(spot.id) ?? 0 }))
            .toSorted((x, y) => y.here - x.here)
            .slice(0, TRIP_SPOTS);
        })();
        spotLooks.set(key, look);
      }
      return look;
    };
    const meetupsOf = (trip: {
      countryCode: string;
      citySlug: string;
      startsOn: Date;
      endsOn: Date;
    }) => {
      const key = `${trip.countryCode}/${trip.citySlug}/${trip.startsOn.getTime()}/${trip.endsOn.getTime()}`;
      let look = meetupLooks.get(key);
      if (!look) {
        // The trip's days are in the query, so the ten shown are the soonest of that window.
        look = this.community.upcomingMeetups(
          {
            countryCode: trip.countryCode,
            citySlug: trip.citySlug,
            overlaps: { from: trip.startsOn, until: addDays(trip.endsOn, 1) },
          },
          now,
          hidden,
          TRIP_MEETUPS,
        );
        meetupLooks.set(key, look);
      }
      return look;
    };
    const busiest = await Promise.all(rows.map((trip) => spotsOf(trip)));
    const shown = await Promise.all(rows.map((trip) => meetupsOf(trip)));
    const facts = await this.community.attendanceFacts(
      [...new Set(shown.flat().map((meetup) => meetup.id))],
      userId,
      hidden,
      now,
    );
    const items = rows.map((trip, index): CruisingTripView => ({
      id: trip.id,
      countryCode: trip.countryCode,
      citySlug: trip.citySlug,
      city: trip.city,
      from: formatDay(trip.startsOn),
      to: formatDay(trip.endsOn),
      listed: trip.listed,
      spots: busiest[index] ?? [],
      meetups: (shown[index] ?? []).map((meetup) =>
        this.meetupView(meetup, userId, hiddenSet, now, facts.get(meetup.id) ?? NO_FACTS),
      ),
    }));
    return { items, nextCursor };
  }

  /** Announces a trip to a city with LIVE spots. */
  async createTrip(
    userId: string,
    input: TripInput,
    now = new Date(),
  ): Promise<Omit<CruisingTripView, 'spots' | 'meetups'>> {
    const me = await this.allowed(userId, now);
    this.needNickname(me);
    const city = await this.community.liveCity(input.countryCode, input.citySlug);
    if (!city) throw new NotFoundException('No spots in this city');
    const from = parseDay(input.from);
    const to = parseDay(input.to);
    const problem = tripDatesProblem(from, to, now);
    if (problem === 'past') throw new BadRequestException('A trip starts today or later');
    if (problem === 'too-far') {
      throw new BadRequestException('A trip starts at most 60 days from today');
    }
    if (problem === 'order') throw new BadRequestException('A trip ends on or after its start');
    if (problem) throw new BadRequestException('A trip lasts at most 14 days');
    const trip = await this.community.createTrip({
      userId,
      countryCode: input.countryCode,
      citySlug: input.citySlug,
      city,
      startsOn: from,
      endsOn: to,
      listed: input.listed,
      createdAt: now,
    });
    return {
      id: trip.id,
      countryCode: trip.countryCode,
      citySlug: trip.citySlug,
      city: trip.city,
      from: formatDay(trip.startsOn),
      to: formatDay(trip.endsOn),
      listed: trip.listed,
    };
  }

  async deleteTrip(userId: string, tripId: string): Promise<void> {
    await this.entered(userId);
    if (!(await this.community.deleteTrip(tripId, userId))) {
      throw new NotFoundException('Trip not found');
    }
  }

  /**
   * "Visiting soon": one row per person, their next listed trip to a city overlapping the next 60
   * days, by members with a nickname, never the blocked either way, never the suspended, never
   * mine; a page of `VISITORS_PAGE`, with `nextCursor` for the next.
   */
  async visitors(
    userId: string,
    countryCode: string,
    citySlug: string,
    after?: string,
    now = new Date(),
  ): Promise<{ items: CruisingVisitorView[]; nextCursor: string | null }> {
    await this.entered(userId);
    const start = after ? parsePageCursor(after) : undefined;
    if (start === null) throw new BadRequestException('Invalid page');
    const today = utcDay(now);
    const hidden = await this.repository.hiddenIds(userId);
    const found = await this.community.visitors(
      countryCode,
      citySlug,
      today,
      addDays(today, VISITORS_WINDOW_DAYS),
      [userId, ...hidden],
      this.config.cruisingTermsVersion,
      now,
      VISITORS_PAGE + 1,
      start,
    );
    const rows = found.slice(0, VISITORS_PAGE);
    const last = rows.at(-1);
    return {
      nextCursor:
        found.length > VISITORS_PAGE && last ? pageCursor(last.startsOn, last.userId) : null,
      items: rows.flatMap((row) => {
        const profile = row.profile;
        return named(profile, now)
          ? [
              {
                nickname: profile.nickname,
                verified: profile.user.adultVerification?.status === 'APPROVED',
                from: formatDay(row.startsOn),
                to: formatDay(row.endsOn),
              },
            ]
          : [];
      }),
    };
  }

  // ---- Safety alerts ---------------------------------------------------------------

  /** A spot's active alerts, newest first. Who posted one is never said (only "mine" to them). */
  async safetyAlerts(
    userId: string,
    spotId: string,
    now = new Date(),
  ): Promise<{ items: CruisingSafetyAlertView[] }> {
    await this.entered(userId);
    const spot = await this.liveSpot(spotId);
    const rows = await this.community.activeSafetyAlerts(spot.id, userId, now);
    return {
      items: rows.map((row) => ({
        id: row.id,
        kind: row.kind,
        note: row.note,
        createdAt: row.createdAt.toISOString(),
        expiresAt: row.expiresAt.toISOString(),
        confirmations: row._count.votes,
        mine: row.posterId === userId,
        myVote: row.votes[0]?.kind ?? null,
      })),
    };
  }

  /** Posts an alert at a LIVE spot (5 a day); the members who saved the spot are told. */
  async createSafetyAlert(
    userId: string,
    spotId: string,
    input: SafetyAlertInput,
    now = new Date(),
  ): Promise<CruisingSafetyAlertView> {
    await this.allowed(userId, now);
    const spot = await this.liveSpot(spotId);
    this.checkText(input.note);
    const today = await this.community.countSafetyAlertsSince(
      userId,
      new Date(now.getTime() - DAY_MS),
    );
    if (today >= SAFETY_ALERTS_PER_DAY) {
      throw new HttpException(
        `You can post ${SAFETY_ALERTS_PER_DAY} safety alerts a day`,
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    const alert = await this.community.createSafetyAlert({
      spotId: spot.id,
      posterId: userId,
      kind: input.kind,
      note: input.note,
      expiresAt: safetyExpiry(input.kind, now),
      createdAt: now,
    });
    this.later(() => this.social.alertFavorites(spot.id, userId, now, 'safety'), 'safety alerts');
    return {
      id: alert.id,
      kind: alert.kind,
      note: alert.note,
      createdAt: alert.createdAt.toISOString(),
      expiresAt: alert.expiresAt.toISOString(),
      confirmations: 0,
      mine: true,
      myVote: null,
    };
  }

  /**
   * A member says an alert is still true (it lasts 3 hours more, up to 24 hours from the first) or
   * gone (three of those end it). Once per member and alert; never on one's own.
   */
  async voteSafetyAlert(
    userId: string,
    alertId: string,
    kind: 'CONFIRM' | 'GONE',
    now = new Date(),
  ): Promise<void> {
    await this.allowed(userId, now);
    const alert = await this.community.findSafetyAlert(alertId);
    if (!alert || alert.spot.status !== 'LIVE' || !safetyActive(alert, now)) {
      throw new NotFoundException('Alert not found');
    }
    if (alert.posterId === userId) throw new ConflictException('You posted this alert');
    if (!(await this.community.vote(alert.id, userId, kind, now))) {
      throw new ConflictException('You already said something about this alert');
    }
    if (kind === 'CONFIRM') {
      const expiresAt = confirmedExpiry(alert.createdAt, alert.expiresAt);
      if (expiresAt.getTime() !== alert.expiresAt.getTime()) {
        await this.community.setSafetyExpiry(alert.id, expiresAt);
      }
    } else if (goneEnds(await this.community.countVotes(alert.id, 'GONE'))) {
      await this.community.setSafetyExpiry(alert.id, now);
    }
  }

  /**
   * The LIVE spots of a box of the map with active alerts (the map's warning markers), on the same
   * grid as active now; only for entered members.
   */
  async safetyInBox(
    userId: string,
    box: Bbox,
    now = new Date(),
  ): Promise<{ items: { spotId: string; alerts: number }[] }> {
    await this.entered(userId);
    return { items: await this.community.safetyInBox(box, now, MAX_ACTIVE_IN_BOX) };
  }
}

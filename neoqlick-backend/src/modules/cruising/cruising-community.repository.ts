import { Injectable } from '@nestjs/common';
import {
  Prisma,
  type CruisingMeetupStatus,
  type CruisingSafetyKind,
  type CruisingSafetyVoteKind,
} from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { lockAccounts, lockPair } from '../adult/pair-lock.js';
import { blockedBetween } from './cruising.repository.js';
import type { Bbox } from './cruising.rules.js';
import { pushStateSelect } from './cruising-push-state.js';

/** What names a member in a list: the nickname, the badge and whether they are suspended. */
const memberSelect = {
  nickname: true,
  // The account's verification gives the badge in the three 18+ apps.
  user: { select: { adultVerification: { select: { status: true } } } },
  suspendedAt: true,
  suspendedUntil: true,
} as const;

/**
 * The attendees a meetup embeds, the first to join: the count, `full` and the viewer's own place
 * never come from them (`attendanceFacts`), and the whole list is paged (`namedAttendees`).
 */
export const EMBEDDED_ATTENDEES = 200;

const meetupInclude = {
  spot: {
    select: {
      id: true,
      slug: true,
      name: true,
      city: true,
      citySlug: true,
      countryCode: true,
      status: true,
    },
  },
  host: { select: { cruisingProfile: { select: memberSelect } } },
  attendees: {
    orderBy: [{ createdAt: 'asc' }, { userId: 'asc' }],
    take: EMBEDDED_ATTENDEES,
    select: {
      userId: true,
      anonymous: true,
      createdAt: true,
      user: { select: { cruisingProfile: { select: memberSelect } } },
    },
  },
  // The real number of people going, whatever the embedded list holds.
  _count: { select: { attendees: true } },
} satisfies Prisma.CruisingMeetupInclude;

export type MeetupRow = Prisma.CruisingMeetupGetPayload<{ include: typeof meetupInclude }>;

/**
 * Members suspended right now, for a while or for good. Written as the positive condition, never
 * as `NOT` of `notSuspended`: a permanent suspension has a NULL end, and NOT of a test on NULL is
 * NULL, so it would leave the banned out.
 */
function suspendedNow(now: Date): Prisma.CruisingProfileWhereInput {
  return {
    suspendedAt: { not: null },
    OR: [{ suspendedUntil: null }, { suspendedUntil: { gt: now } }],
  };
}

/** Members not suspended right now. */
function notSuspended(now: Date): Prisma.CruisingProfileWhereInput {
  return { OR: [{ suspendedAt: null }, { suspendedUntil: { lte: now } }] };
}

/** What the whole attendance of a meetup says about it for one viewer. */
export interface AttendanceFacts {
  /** People going that the viewer does not see: blocked either way or suspended (never the viewer). */
  hidden: number;
  /** The viewer's own "I'm going", or null. */
  mine: { anonymous: boolean } | null;
}

/** Where a list of meetups looks: some spots, a city, or some countries (any of them). */
export interface MeetupScope {
  spotIds?: string[];
  /** The spots this member saved, however many (a relation filter: no list of ids is read). */
  favoriteOf?: string;
  countryCode?: string;
  citySlug?: string;
  countries?: string[];
  /** Also the meetups this member hosts or said they are going to. */
  memberId?: string;
  /** Also the meetups this member hosts or goes to without being anonymous (their profile). */
  publicMemberId?: string;
  /** Only the meetups that overlap these days (a trip's). */
  overlaps?: { from: Date; until: Date };
}

/** Someone to tell about something, with how they can be reached. */
const recipientSelect = {
  id: true,
  email: true,
  locale: true,
  cruisingProfile: {
    select: { emailAlerts: true, suspendedAt: true, suspendedUntil: true, termsVersion: true },
  },
  ...pushStateSelect,
} as const;

/**
 * Cruising: meetups, trips and safety
 * alerts. Only this repository touches their tables.
 */
@Injectable()
export class CruisingCommunityRepository {
  constructor(private readonly prisma: PrismaService) {}

  // ---- Meetups -----------------------------------------------------------------------------------

  findMeetup(id: string): Promise<MeetupRow | null> {
    return this.prisma.cruisingMeetup.findUnique({ where: { id }, include: meetupInclude });
  }

  /**
   * LIVE meetups that haven't ended at LIVE spots in `scope` (any of its parts), soonest first,
   * without those hosted by people hidden from the viewer or by suspended members.
   */
  upcomingMeetups(
    scope: MeetupScope,
    now: Date,
    hiddenIds: string[],
    take: number,
    after?: { at: Date; id: string },
  ): Promise<MeetupRow[]> {
    const places: Prisma.CruisingSpotWhereInput[] = [];
    if (scope.spotIds?.length) places.push({ id: { in: scope.spotIds } });
    if (scope.favoriteOf) places.push({ favorites: { some: { userId: scope.favoriteOf } } });
    if (scope.countryCode) {
      places.push({
        countryCode: scope.countryCode,
        ...(scope.citySlug ? { citySlug: scope.citySlug } : {}),
      });
    }
    if (scope.countries?.length) places.push({ countryCode: { in: scope.countries } });
    const any: Prisma.CruisingMeetupWhereInput[] = [];
    if (places.length > 0) any.push({ spot: { OR: places } });
    if (scope.memberId) {
      any.push({ hostId: scope.memberId }, { attendees: { some: { userId: scope.memberId } } });
    }
    if (scope.publicMemberId) {
      any.push(
        { hostId: scope.publicMemberId },
        { attendees: { some: { userId: scope.publicMemberId, anonymous: false } } },
      );
    }
    if (any.length === 0) return Promise.resolve([]);
    return this.prisma.cruisingMeetup.findMany({
      where: {
        status: 'LIVE',
        endsAt: { gt: now },
        ...(hiddenIds.length ? { hostId: { notIn: hiddenIds } } : {}),
        host: { cruisingProfile: { is: notSuspended(now) } },
        spot: { status: 'LIVE' },
        AND: [
          { OR: any },
          // Apart from "not over yet" above, which the days of a trip under way must not replace.
          ...(scope.overlaps
            ? [{ startsAt: { lt: scope.overlaps.until }, endsAt: { gt: scope.overlaps.from } }]
            : []),
          // The order is (start, id): the next page starts right after the last one shown.
          ...(after
            ? [
                {
                  OR: [
                    { startsAt: { gt: after.at } },
                    { startsAt: after.at, id: { gt: after.id } },
                  ],
                },
              ]
            : []),
        ],
      },
      orderBy: [{ startsAt: 'asc' }, { id: 'asc' }],
      take,
      include: meetupInclude,
    });
  }

  /**
   * For each of `meetupIds`, how many people going the viewer does not see and the viewer's own
   * place, read from every attendee (not the embedded ones), in two queries for all the meetups.
   */
  async attendanceFacts(
    meetupIds: string[],
    viewerId: string,
    hiddenIds: string[],
    now: Date,
  ): Promise<Map<string, AttendanceFacts>> {
    const facts = new Map<string, AttendanceFacts>();
    if (meetupIds.length === 0) return facts;
    const [hidden, mine] = await Promise.all([
      this.prisma.cruisingMeetupAttendee.groupBy({
        by: ['meetupId'],
        where: {
          meetupId: { in: meetupIds },
          userId: { not: viewerId },
          OR: [
            ...(hiddenIds.length ? [{ userId: { in: hiddenIds } }] : []),
            { user: { cruisingProfile: { is: suspendedNow(now) } } },
          ],
        },
        _count: { _all: true },
        orderBy: { meetupId: 'asc' },
      }),
      this.prisma.cruisingMeetupAttendee.findMany({
        where: { meetupId: { in: meetupIds }, userId: viewerId },
        select: { meetupId: true, anonymous: true },
      }),
    ]);
    for (const id of meetupIds) facts.set(id, { hidden: 0, mine: null });
    for (const row of hidden) {
      const fact = facts.get(row.meetupId);
      if (fact) fact.hidden = row._count._all;
    }
    for (const row of mine) {
      const fact = facts.get(row.meetupId);
      if (fact) fact.mine = { anonymous: row.anonymous };
    }
    return facts;
  }

  /**
   * A page of the people going who a list may name (not anonymous, not blocked either way, not
   * suspended), in the order they joined, after the cursor `after`.
   */
  namedAttendees(
    meetupId: string,
    hiddenIds: string[],
    now: Date,
    take: number,
    after?: { at: Date; id: string },
  ) {
    return this.prisma.cruisingMeetupAttendee.findMany({
      where: {
        meetupId,
        anonymous: false,
        ...(hiddenIds.length ? { userId: { notIn: hiddenIds } } : {}),
        user: { cruisingProfile: { is: { nickname: { not: null }, ...notSuspended(now) } } },
        ...(after
          ? {
              AND: [
                {
                  OR: [
                    { createdAt: { gt: after.at } },
                    { createdAt: after.at, userId: { gt: after.id } },
                  ],
                },
              ],
            }
          : {}),
      },
      orderBy: [{ createdAt: 'asc' }, { userId: 'asc' }],
      take,
      select: {
        userId: true,
        createdAt: true,
        user: { select: { cruisingProfile: { select: memberSelect } } },
      },
    });
  }

  createMeetup(data: Prisma.CruisingMeetupUncheckedCreateInput): Promise<MeetupRow> {
    return this.prisma.cruisingMeetup.create({ data, include: meetupInclude });
  }

  /**
   * Says "I'm going" (or changes the anonymous flag): `full` when the meetup has no room left,
   * `blocked` when the host and the person blocked each other, one of them no longer exists, or
   * the meetup is gone or no longer LIVE (all answer 404).
   * Joining ties the person to the host (the host's list names them, the host is the one who may
   * cancel), so it runs under the pair's lock of the person and the host, taken first, with the
   * block read again inside it; then the meetup's row. Other attendees are not a stored tie: the
   * lists leave out whoever is blocked either way when they are read. The count and the write
   * happen under the meetup's lock, so two people can't take the last place.
   */
  async attend(
    meetupId: string,
    hostId: string,
    userId: string,
    anonymous: boolean,
    capacity: number | null,
    now: Date,
  ): Promise<'ok' | 'full' | 'blocked'> {
    return this.prisma.$transaction(async (tx) => {
      await lockPair(tx, userId, hostId);
      if (!(await lockAccounts(tx, userId, hostId))) return 'blocked' as const;
      if (await blockedBetween(tx, userId, hostId)) return 'blocked' as const;
      // The meetup's row is locked: joins of the same meetup wait for each other.
      const meetups = await tx.$queryRaw<
        { status: string }[]
      >`SELECT status::text AS status FROM cruising_meetups WHERE id = ${meetupId}::uuid FOR UPDATE`;
      // Cancelled or deleted since the caller read it: nothing is stored, and it answers as gone.
      if (meetups[0]?.status !== 'LIVE') return 'blocked' as const;
      const already = await tx.cruisingMeetupAttendee.findUnique({
        where: { meetupId_userId: { meetupId, userId } },
        select: { userId: true },
      });
      if (!already && capacity !== null) {
        const going = await tx.cruisingMeetupAttendee.count({ where: { meetupId } });
        if (going >= capacity) return 'full' as const;
      }
      await tx.cruisingMeetupAttendee.upsert({
        where: { meetupId_userId: { meetupId, userId } },
        create: { meetupId, userId, anonymous, createdAt: now },
        update: { anonymous },
      });
      return 'ok' as const;
    });
  }

  async leave(meetupId: string, userId: string): Promise<void> {
    await this.prisma.cruisingMeetupAttendee.deleteMany({ where: { meetupId, userId } });
  }

  async setMeetupStatus(id: string, status: CruisingMeetupStatus): Promise<void> {
    await this.prisma.cruisingMeetup.update({ where: { id }, data: { status } });
  }

  /**
   * A page of the attendees of a meetup, by member, with how to reach them (their account's
   * language, devices): `take` of them after the member `after`.
   */
  async attendeeRecipients(meetupId: string, take: number, after?: string) {
    const rows = await this.prisma.cruisingMeetupAttendee.findMany({
      where: { meetupId, ...(after ? { userId: { gt: after } } : {}) },
      orderBy: { userId: 'asc' },
      take,
      select: { user: { select: recipientSelect } },
    });
    return rows.map((row) => row.user);
  }

  /** Deletes the meetups that ended before `before`; how many. */
  async deleteMeetupsEndedBefore(before: Date): Promise<number> {
    const { count } = await this.prisma.cruisingMeetup.deleteMany({
      where: { endsAt: { lt: before } },
    });
    return count;
  }

  // ---- Trips -------------------------------------------------------------------------------------

  /** The name of a city with LIVE spots (the spelling of its best-rated spot), or null. */
  async liveCity(countryCode: string, citySlug: string): Promise<string | null> {
    const spot = await this.prisma.cruisingSpot.findFirst({
      where: { status: 'LIVE', countryCode, citySlug },
      orderBy: [{ ratingCount: 'desc' }, { id: 'asc' }],
      select: { city: true },
    });
    return spot?.city ?? null;
  }

  createTrip(data: Prisma.CruisingTripUncheckedCreateInput) {
    return this.prisma.cruisingTrip.create({ data });
  }

  /** A page of my trips that haven't ended, soonest first, after the cursor `after`. */
  myTrips(userId: string, today: Date, take: number, after?: { at: Date; id: string }) {
    return this.prisma.cruisingTrip.findMany({
      where: {
        userId,
        endsOn: { gte: today },
        ...(after
          ? {
              OR: [{ startsOn: { gt: after.at } }, { startsOn: after.at, id: { gt: after.id } }],
            }
          : {}),
      },
      orderBy: [{ startsOn: 'asc' }, { id: 'asc' }],
      take,
    });
  }

  /** The countries of my upcoming trips, each once (grouped in the database). */
  async tripCountries(userId: string, today: Date): Promise<string[]> {
    const rows = await this.prisma.cruisingTrip.groupBy({
      by: ['countryCode'],
      where: { userId, endsOn: { gte: today } },
      orderBy: { countryCode: 'asc' },
    });
    return rows.map((row) => row.countryCode);
  }

  /** Deletes my trip; false when it isn't mine. */
  async deleteTrip(id: string, userId: string): Promise<boolean> {
    const { count } = await this.prisma.cruisingTrip.deleteMany({ where: { id, userId } });
    return count > 0;
  }

  /**
   * "Visiting soon", one row per person: the next listed trip of each member to a city overlapping
   * `[from, until]` (the one that starts first), by members with a nickname, entered with
   * `termsVersion`, not suspended, not in `excludeIds`; soonest first, then by member, a page of
   * `take` after the cursor `after` (the last row of the previous page).
   */
  async visitors(
    countryCode: string,
    citySlug: string,
    from: Date,
    until: Date,
    excludeIds: string[],
    termsVersion: string,
    now: Date,
    take: number,
    after?: { at: Date; id: string },
  ) {
    const cursor = after
      ? Prisma.sql`WHERE (next.starts_on, next.user_id) > (${after.at}::date, ${after.id}::uuid)`
      : Prisma.empty;
    const rows = await this.prisma.$queryRaw<{ userId: string; startsOn: Date; endsOn: Date }[]>`
      SELECT next.user_id AS "userId", next.starts_on AS "startsOn", next.ends_on AS "endsOn"
      FROM (
        SELECT DISTINCT ON (trip.user_id) trip.user_id, trip.starts_on, trip.ends_on
        FROM cruising_trips AS trip
        JOIN cruising_profiles AS profile ON profile.user_id = trip.user_id
        WHERE trip.country_code = ${countryCode} AND trip.city_slug = ${citySlug}
          AND trip.listed AND trip.ends_on >= ${from}::date AND trip.starts_on <= ${until}::date
          AND NOT (trip.user_id = ANY(${excludeIds}::uuid[]))
          AND profile.nickname IS NOT NULL AND profile.terms_version = ${termsVersion}
          AND (profile.suspended_at IS NULL
            OR (profile.suspended_until IS NOT NULL AND profile.suspended_until <= ${now}))
        ORDER BY trip.user_id, trip.starts_on ASC, trip.id ASC
      ) AS next
      ${cursor}
      ORDER BY next.starts_on ASC, next.user_id ASC
      LIMIT ${take}`;
    const profiles = await this.prisma.cruisingProfile.findMany({
      where: { userId: { in: rows.map((row) => row.userId) } },
      select: { userId: true, ...memberSelect },
    });
    const byUser = new Map(profiles.map((profile) => [profile.userId, profile]));
    return rows.map((row) => ({ ...row, profile: byUser.get(row.userId) ?? null }));
  }

  /** Deletes the trips whose last day is before `day`; how many. */
  async deleteTripsEndedBefore(day: Date): Promise<number> {
    const { count } = await this.prisma.cruisingTrip.deleteMany({
      where: { endsOn: { lt: day } },
    });
    return count;
  }

  // ---- Safety alerts -----------------------------------------------------------------------------

  countSafetyAlertsSince(posterId: string, since: Date): Promise<number> {
    return this.prisma.cruisingSafetyAlert.count({
      where: { posterId, createdAt: { gte: since } },
    });
  }

  createSafetyAlert(data: {
    spotId: string;
    posterId: string;
    kind: CruisingSafetyKind;
    note: string | null;
    expiresAt: Date;
    createdAt: Date;
  }) {
    return this.prisma.cruisingSafetyAlert.create({ data });
  }

  findSafetyAlert(id: string) {
    return this.prisma.cruisingSafetyAlert.findUnique({
      where: { id },
      include: { spot: { select: { id: true, status: true } } },
    });
  }

  /** A spot's active alerts, newest first, with their confirmations and the viewer's vote. */
  activeSafetyAlerts(spotId: string, viewerId: string, now: Date) {
    return this.prisma.cruisingSafetyAlert.findMany({
      where: { spotId, hidden: false, expiresAt: { gt: now } },
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      take: 50,
      select: {
        id: true,
        kind: true,
        note: true,
        posterId: true,
        createdAt: true,
        expiresAt: true,
        _count: { select: { votes: { where: { kind: 'CONFIRM' } } } },
        votes: { where: { userId: viewerId }, select: { kind: true } },
      },
    });
  }

  /** Records a member's vote; false when they had voted on this alert already. */
  async vote(
    alertId: string,
    userId: string,
    kind: CruisingSafetyVoteKind,
    now: Date,
  ): Promise<boolean> {
    const { count } = await this.prisma.cruisingSafetyVote.createMany({
      data: [{ alertId, userId, kind, createdAt: now }],
      skipDuplicates: true,
    });
    return count > 0;
  }

  countVotes(alertId: string, kind: CruisingSafetyVoteKind): Promise<number> {
    return this.prisma.cruisingSafetyVote.count({ where: { alertId, kind } });
  }

  async setSafetyExpiry(id: string, expiresAt: Date): Promise<void> {
    await this.prisma.cruisingSafetyAlert.update({ where: { id }, data: { expiresAt } });
  }

  /** LIVE spots in the box with active alerts, and how many each. */
  async safetyInBox(box: Bbox, now: Date, take: number) {
    const rows = await this.prisma.cruisingSafetyAlert.groupBy({
      by: ['spotId'],
      where: {
        hidden: false,
        expiresAt: { gt: now },
        spot: {
          status: 'LIVE',
          lng: { gte: box.minLng, lte: box.maxLng },
          lat: { gte: box.minLat, lte: box.maxLat },
        },
      },
      _count: { _all: true },
      orderBy: { spotId: 'asc' },
      take,
    });
    return rows.map((row) => ({ spotId: row.spotId, alerts: row._count._all }));
  }

  /** Deletes the alerts that expired before `before`; how many. */
  async deleteSafetyAlertsExpiredBefore(before: Date): Promise<number> {
    const { count } = await this.prisma.cruisingSafetyAlert.deleteMany({
      where: { expiresAt: { lt: before } },
    });
    return count;
  }

  /** City room messages are kept 7 days. */
  async deleteRoomMessagesBefore(before: Date): Promise<number> {
    const { count } = await this.prisma.cruisingRoomMessage.deleteMany({
      where: { createdAt: { lt: before } },
    });
    return count;
  }
}

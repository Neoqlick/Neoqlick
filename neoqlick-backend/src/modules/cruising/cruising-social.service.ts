import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { toAccountLocale, type AccountLocale } from '../../common/schemas/common.schemas.js';
import { AppConfigService } from '../../config/app-config.service.js';
import type { CruisingProfile } from '../../generated/prisma/client.js';
import { MailService } from '../mail/mail.service.js';
import { AdultEvents } from '../adult/adult-events.js';
import { AdultLinkService } from '../adult/adult-link.service.js';
import type { AlsoOn } from '../adult/adult-links.rules.js';
import { AdultSafetyService } from '../adult/adult-safety.service.js';
import { sharesContact } from '../swipe/swipe-chat-guard.js';
import { cruisingNoticeEmail } from './cruising-emails.js';
import type { NotificationKind } from './cruising-notifications.rules.js';
import { NotificationCentreService } from '../notifications/notification-centre.service.js';
import { CruisingNotificationsService } from './cruising-notifications.service.js';
import { CruisingPushService } from './cruising-push.service.js';
import { cruisingKindPush, hasCruisingPush } from './cruising-push-state.js';
import { CruisingWinksService } from './cruising-winks.service.js';
import { visibleHealth } from './cruising-safety.rules.js';
import {
  ageFromBirthYear,
  ALERT_DAY_MS,
  alertAllowed,
  ALERT_KEEP_MS,
  alertChannel,
  checkInEnd,
  contactStillBlocked,
  isSuspended,
  isUniqueViolation,
  memberPageOpen,
  FAVORITES_PAGE,
  pageCursor,
  parsePageCursor,
  type AlertChannel,
  type Bbox,
  type FavoriteAlertKind,
  type RecentAlert,
} from './cruising.rules.js';
import {
  checkInHourSlots,
  contributorBadges,
  HOURS_DECAY,
  HOURS_DECAY_EVERY_MS,
  spotTimeZone,
  type ContributorBadge,
  type ContributorCounters,
} from './cruising-insights.rules.js';
import { CruisingMediaRepository, type MemberBadge } from './cruising-media.repository.js';
import { CruisingRepository } from './cruising.repository.js';
import { badgeFor, countersOf } from './cruising.service.js';
import {
  MAX_ACTIVE_IN_BOX,
  SAFE_CHAT_MESSAGES,
  type CheckInInput,
  type LookingFor,
  type PushSubscriptionInput,
} from './cruising.schemas.js';
import { spotSummary, type CruisingSpotSummary } from './cruising.service.js';

const DAY_MS = 24 * 60 * 60 * 1000;
/** Unread messages are emailed once they have waited this long… */
const UNREAD_AFTER_MS = 15 * 60 * 1000;
/** …checked this often, for conversations active in the last week. */
const UNREAD_EVERY_MS = 10 * 60 * 1000;
const UNREAD_LOOKBACK_MS = 7 * DAY_MS;
/** The unread scan reads candidates in pages of this size, up to this many pages a run. */
const UNREAD_PAGE = 500;
const UNREAD_MAX_PAGES = 200;
/** Check-ins are deleted once they expired this long ago, checked every hour. */
const CHECK_IN_KEEP_MS = DAY_MS;
const CLEANUP_EVERY_MS = 60 * 60 * 1000;
/** What the notification centre calls each favourite alert. */
const CENTRE_KIND: Record<FavoriteAlertKind, NotificationKind> = {
  favorite: 'FAVORITE_ACTIVITY',
  meetup: 'MEETUP_PLANNED',
  safety: 'SAFETY_ALERT',
};

export interface CruisingCheckInView {
  spot: { id: string; slug: string; name: string };
  anonymous: boolean;
  expiresAt: string;
}

export interface CruisingPresence {
  /** Everyone checked in now, anonymous ones and me included. */
  count: number;
  /** Only the non-anonymous ones. */
  members: ({ nickname: string; since: string } & MemberBadge)[];
}

export interface CruisingMember {
  nickname: string;
  bio: string;
  country: string | null;
  lookingFor: LookingFor[];
  /** Null unless the member shows it. */
  age: number | null;
  memberSince: string;
  /** The "Verified" badge and the cover photo. */
  verified: boolean;
  coverId: string | null;
  /** Only when the member turned sexual health on and chose to show it. */
  health: { prepStatus: 'ON_PREP' | 'NOT_ON_PREP' | null; lastTestedMonth: string | null } | null;
  /** The contributor badges and the counters they come from. */
  badges: ContributorBadge[];
  contributions: ContributorCounters;
  /** I winked at them in the last day. */
  winked: boolean;
  /** The opt-in row of Linked profiles: their profile in the other app, when shown. */
  alsoOn: AlsoOn[];
}

/** What a member gave the directory, shown on their profile (profile pages). */
export interface CruisingMemberActivity {
  /** Their LIVE reviews of LIVE spots, newest first. */
  reviews: {
    id: string;
    rating: number;
    text: string | null;
    createdAt: string;
    helpful: number;
    spot: { slug: string; name: string; city: string; countryCode: string };
  }[];
  /** The spots they proposed that are LIVE, newest first. */
  spots: (CruisingSpotSummary & { city: string; countryCode: string })[];
}

/** How many reviews and spots a profile lists. */
const ACTIVITY_TAKE = 20;

export interface CruisingConversationView {
  id: string;
  partner: { nickname: string } & MemberBadge;
  lastMessage: { text: string; mine: boolean; at: string } | null;
  unread: number;
  /** Both people have written here, so a video call may start from it (the caller's side only). */
  canCall: boolean;
  createdAt: string;
}

export interface CruisingFavoriteView {
  spot: CruisingSpotSummary;
  /** How many are there now, counted like the spot's presence. */
  here: number;
  savedAt: string;
}

export interface CruisingMessageView {
  id: string;
  mine: boolean;
  text: string;
  createdAt: string;
}

/**
 * Cruising's members' network: profiles, check-ins and who is here,
 * conversations and messages, blocks. Its emails never carry a nickname, a spot or a message.
 */
@Injectable()
export class CruisingSocialService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(CruisingSocialService.name);
  private timers: NodeJS.Timeout[] = [];
  /** Alerts and pushes still being sent after their request answered. */
  private readonly pending = new Set<Promise<unknown>>();

  constructor(
    private readonly repository: CruisingRepository,
    private readonly mediaRepository: CruisingMediaRepository,
    private readonly mail: MailService,
    private readonly config: AppConfigService,
    private readonly push: CruisingPushService,
    private readonly notifications: CruisingNotificationsService,
    private readonly centre: NotificationCentreService,
    private readonly winks: CruisingWinksService,
    private readonly safety: AdultSafetyService,
    private readonly links: AdultLinkService,
    private readonly adultEvents: AdultEvents,
  ) {}

  onApplicationBootstrap(): void {
    if (this.config.isTest) return;
    this.timers.push(
      setInterval(() => void this.emailUnread(), UNREAD_EVERY_MS).unref(),
      setInterval(() => void this.cleanupCheckIns(), CLEANUP_EVERY_MS).unref(),
    );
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

  /** Waits for the alerts and pushes still being sent (for tests). */
  async idle(): Promise<void> {
    while (this.pending.size > 0) await Promise.all(this.pending);
  }

  // ---- Background --------------------------------------------------------------------------------

  /** Emails each member whose conversation's messages have waited unread (once until they read). */
  async emailUnread(now = new Date()): Promise<number> {
    let sent = 0;
    try {
      // Page through every candidate: with many conversations, none may be left out.
      const conversations = [];
      for (let cursor: string | undefined, page = 0; page < UNREAD_MAX_PAGES; page += 1) {
        const batch = await this.repository.recentlyActiveConversations(
          new Date(now.getTime() - UNREAD_LOOKBACK_MS),
          new Date(now.getTime() - UNREAD_AFTER_MS),
          cursor,
          UNREAD_PAGE,
        );
        conversations.push(...batch);
        if (batch.length < UNREAD_PAGE) break;
        cursor = batch.at(-1)?.id;
      }
      for (const conversation of conversations) {
        const sender = conversation.messages[0]?.senderId;
        if (!sender || !conversation.lastMessageAt) continue;
        const reader =
          sender === conversation.userAId ? conversation.userBId : conversation.userAId;
        const isA = reader === conversation.userAId;
        const readAt = isA ? conversation.readAAt : conversation.readBAt;
        const notifiedAt = isA ? conversation.notifiedAAt : conversation.notifiedBAt;
        if (readAt && readAt >= conversation.lastMessageAt) continue;
        // Told already, and they haven't read since.
        if (notifiedAt && (!readAt || notifiedAt > readAt)) continue;
        // Blocked either way: nothing to tell (and not marked, so nothing is owed later).
        if (await this.repository.isBlockedBetween(conversation.userAId, conversation.userBId)) {
          continue;
        }
        await this.repository.markNotified(conversation, reader, now);
        if (await this.notifyUnread(reader, now)) sent += 1;
      }
    } catch (error) {
      this.logger.error(`Cruising unread emails failed: ${String(error)}`);
    }
    return sent;
  }

  /** The email says nothing but "you have an unread message": no nickname, spot or text. */
  private async notifyUnread(userId: string, now: Date): Promise<boolean> {
    try {
      const user = await this.repository.recipient(userId);
      if (!user || isSuspended(user.cruisingProfile, now)) return false;
      if (user.cruisingProfile?.emailAlerts === false) return false;
      this.mail
        .send(
          cruisingNoticeEmail(
            user.email,
            toAccountLocale(user.locale),
            'unread',
            null,
            this.config.webappUrl('cruising'),
            this.config.siteUrl,
          ),
        )
        .catch((error: unknown) => {
          this.logger.error(`Cruising email not sent: ${String(error)}`);
        });
      return true;
    } catch (error) {
      this.logger.error(`Cruising notice not sent: ${String(error)}`);
      return false;
    }
  }

  /** Deletes the check-ins that expired more than 24 hours ago. */
  async cleanupCheckIns(now = new Date()): Promise<number> {
    try {
      // Nothing counts conversation starts any more; the running version of a deploy still writes
      // them, so the old rows go until a later migration drops the table.
      await this.repository.deleteConversationStartsBefore(new Date(now.getTime() - DAY_MS));
      // Nicknames left more than 14 days ago are free again and no longer count.
      await this.repository.deleteNicknameChangesBefore(new Date(now.getTime() - 14 * DAY_MS));
      // Alerts only count for a day; they are kept two.
      await this.repository.deleteAlertsBefore(new Date(now.getTime() - ALERT_KEEP_MS));
      // Notifications, winks and visits after 30 days; 200 notifications a member.
      await this.notifications.cleanup(now);
      // The busiest hours fade: each spot's weights × 0.98 once a day.
      await this.repository.decaySpotHours(
        new Date(now.getTime() - HOURS_DECAY_EVERY_MS),
        HOURS_DECAY,
      );
      return await this.repository.deleteCheckInsExpiredBefore(
        new Date(now.getTime() - CHECK_IN_KEEP_MS),
      );
    } catch (error) {
      this.logger.error(`Cruising check-in cleanup failed: ${String(error)}`);
      return 0;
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

  /** A member who may check in and write now. */
  private async allowed(userId: string, now: Date): Promise<CruisingProfile> {
    const profile = await this.entered(userId);
    if (isSuspended(profile, now)) throw new ForbiddenException('Your account is suspended');
    return profile;
  }

  /** Check-ins and messages need a nickname. */
  private needNickname(profile: CruisingProfile): void {
    if (!profile.nickname) throw new ConflictException('Choose a nickname first');
  }

  /** A member by nickname, unless unknown, suspended or hidden by a block either way. */
  private async visible(userId: string, nickname: string, now: Date): Promise<CruisingProfile> {
    const target = await this.repository.findProfileByNickname(nickname);
    if (!target) throw new NotFoundException('Member not found');
    // The one rule of the page, shared with `profileOpenableBy` of the linked profiles.
    if (!memberPageOpen(target, userId, await this.repository.hiddenIds(userId), now)) {
      throw new NotFoundException('Member not found');
    }
    return target;
  }

  // ---- Profiles ----------------------------------------------------------------------------------

  async member(userId: string, nickname: string, now = new Date()): Promise<CruisingMember> {
    const me = await this.entered(userId);
    this.needNickname(me);
    const target = await this.visible(userId, nickname, now);
    const badges = await this.mediaRepository.badges([target.userId], now);
    // A visit, when both turned visits on.
    await this.winks.recordVisit(me, target, now);
    return {
      ...badgeFor(badges, target.userId, true),
      nickname: target.nickname as string,
      bio: target.bio,
      country: target.country,
      lookingFor: target.lookingFor,
      age: target.showAge ? ageFromBirthYear(target.birthYear, now) : null,
      memberSince: target.createdAt.toISOString(),
      health: visibleHealth(target),
      badges: contributorBadges(countersOf(target)),
      contributions: countersOf(target),
      winked:
        target.userId !== userId && (await this.winks.winkedToday(userId, target.userId, now)),
      // After the page's own access check; on my own page a preview of what others see.
      alsoOn: await this.links.alsoOn(userId, target.userId, 'CRUISING', now),
    };
  }

  /**
   * A member's reviews and LIVE spots for their profile: seen by whoever may see the profile (an
   * entered member with a nickname; `404` for an unknown, suspended or blocked member).
   */
  async activity(
    userId: string,
    nickname: string,
    now = new Date(),
  ): Promise<CruisingMemberActivity> {
    const me = await this.entered(userId);
    this.needNickname(me);
    const target = await this.visible(userId, nickname, now);
    const [reviews, spots] = await Promise.all([
      this.repository.liveReviewsBy(target.userId, ACTIVITY_TAKE),
      this.repository.liveSpotsBy(target.userId, ACTIVITY_TAKE),
    ]);
    return {
      reviews: reviews.map((review) => ({
        id: review.id,
        rating: review.rating,
        text: review.text,
        createdAt: review.createdAt.toISOString(),
        helpful: review._count.votes,
        spot: review.spot,
      })),
      spots: spots.map((spot) => ({
        ...spotSummary(spot),
        city: spot.city,
        countryCode: spot.countryCode,
      })),
    };
  }

  // ---- Check-ins ---------------------------------------------------------------------------------

  private checkInView(checkIn: {
    spot: { id: string; slug: string; name: string };
    anonymous: boolean;
    expiresAt: Date;
  }): CruisingCheckInView {
    return {
      spot: { id: checkIn.spot.id, slug: checkIn.spot.slug, name: checkIn.spot.name },
      anonymous: checkIn.anonymous,
      expiresAt: checkIn.expiresAt.toISOString(),
    };
  }

  /** My active check-in, or null. */
  async myCheckIn(userId: string, now = new Date()): Promise<CruisingCheckInView | null> {
    await this.entered(userId);
    const checkIn = await this.repository.activeCheckIn(userId, now);
    return checkIn ? this.checkInView(checkIn) : null;
  }

  /** "I'm here" at a LIVE spot for 1 to 3 hours: ends my previous check-in. */
  async checkIn(
    userId: string,
    input: CheckInInput,
    now = new Date(),
  ): Promise<CruisingCheckInView> {
    const me = await this.allowed(userId, now);
    this.needNickname(me);
    const spot = await this.repository.findSpot(input.spotId);
    if (!spot || spot.status !== 'LIVE') throw new NotFoundException('Spot not found');
    const expiresAt = checkInEnd(input.hours, now);
    // The busiest hours count it in the spot's local time: only counters.
    const timeZone = spot.timeZone ?? spotTimeZone(Number(spot.lat), Number(spot.lng));
    const checkIn = await this.repository.createCheckIn(
      userId,
      spot.id,
      input.anonymous,
      expiresAt,
      now,
      { slots: checkInHourSlots(now, expiresAt, timeZone), timeZone },
    );
    // The members who saved the spot hear about it after the answer (an anonymous one too).
    this.later(() => this.alertFavorites(spot.id, userId, now), 'favourite alerts');
    return this.checkInView(checkIn);
  }

  /**
   * Tells the members who saved `spotId` that someone is there, never who: not the
   * person checking in, nobody blocked either way, no suspended member; at most once per member
   * and spot every 3 hours and 10 times a day, by push or, without a device, the daily email.
   *  tells them the same way about a meetup planned (`meetup`) or a safety
   * alert (`safety`) there; `checkerId` is then the host or the poster.
   * Returns how many were alerted.
   */
  async alertFavorites(
    spotId: string,
    checkerId: string,
    now = new Date(),
    kind: FavoriteAlertKind = 'favorite',
  ): Promise<number> {
    const hidden = await this.repository.hiddenIds(checkerId);
    const candidates = await this.repository.favoriteAlertCandidates(
      spotId,
      [checkerId, ...hidden],
      this.config.cruisingTermsVersion,
      now,
    );
    if (candidates.length === 0) return 0;
    const recent = new Map<string, RecentAlert[]>();
    const since = new Date(now.getTime() - ALERT_DAY_MS);
    for (const alert of await this.repository.recentAlerts(
      candidates.map((row) => row.userId),
      since,
    )) {
      recent.set(alert.userId, [...(recent.get(alert.userId) ?? []), alert]);
    }
    const pushEnabled = this.push.enabled;
    const alerts: { userId: string; spotId: string; channel: AlertChannel; createdAt: Date }[] = [];
    // The notification centre hears of it within the same caps, whatever the channel.
    const centre: string[] = [];
    const pushTo = new Set<string>();
    const emailTo: { email: string; locale: AccountLocale }[] = [];
    for (const row of candidates) {
      const profile = row.user.cruisingProfile;
      if (!profile) continue;
      if (alertAllowed(spotId, recent.get(row.userId) ?? [], now)) centre.push(row.userId);
      const channel = alertChannel(
        {
          favoriteAlerts: cruisingKindPush(row.user, CENTRE_KIND[kind]),
          favoriteEmails: profile.favoriteEmails,
          emailAlerts: profile.emailAlerts,
          hasPush: pushEnabled && hasCruisingPush(row.user),
        },
        spotId,
        recent.get(row.userId) ?? [],
        now,
      );
      if (!channel) continue;
      const locale = toAccountLocale(row.user.locale);
      alerts.push({ userId: row.userId, spotId, channel, createdAt: now });
      if (channel === 'PUSH') pushTo.add(row.userId);
      else emailTo.push({ email: row.user.email, locale });
    }
    await this.repository.createAlerts(alerts);
    await this.notifications.notifyMany(centre, CENTRE_KIND[kind], { spotId }, now, { pushTo });
    for (const to of emailTo) {
      this.mail
        .send(
          cruisingNoticeEmail(
            to.email,
            to.locale,
            'favorites',
            null,
            this.config.webappUrl('cruising'),
            this.config.siteUrl,
          ),
        )
        .catch((error: unknown) => {
          this.logger.error(`Cruising email not sent: ${String(error)}`);
        });
    }
    return alerts.length;
  }

  /** Ends my check-in (nothing to end is fine). */
  async endCheckIn(userId: string, now = new Date()): Promise<void> {
    await this.entered(userId);
    await this.repository.endCheckIns(userId, now);
  }

  /** Who is at a LIVE spot now: the count, and the nicknames of the non-anonymous. */
  async presence(userId: string, spotId: string, now = new Date()): Promise<CruisingPresence> {
    const me = await this.entered(userId);
    const spot = await this.repository.findSpot(spotId);
    if (!spot || spot.status !== 'LIVE') throw new NotFoundException('Spot not found');
    const hidden = await this.repository.hiddenIds(userId);
    const rows = await this.repository.presence(spot.id, now, hidden);
    const named = rows.filter((row) => !row.anonymous && row.user.cruisingProfile?.nickname);
    const badges = await this.mediaRepository.badges(
      named.map((row) => row.user.id),
      now,
    );
    return {
      count: rows.length,
      members: named.map((row) => ({
        nickname: row.user.cruisingProfile?.nickname as string,
        since: row.createdAt.toISOString(),
        ...badgeFor(badges, row.user.id, !!me.nickname),
      })),
    };
  }

  /**
   * The LIVE spots of a box of the map with someone there now, counted like
   * a spot's presence. Only for entered members: presence never leaves the members' area.
   */
  async active(
    userId: string,
    box: Bbox,
    now = new Date(),
  ): Promise<{ items: { spotId: string; here: number }[] }> {
    await this.entered(userId);
    const hidden = await this.repository.hiddenIds(userId);
    return { items: await this.repository.activeInBox(box, now, hidden, MAX_ACTIVE_IN_BOX) };
  }

  // ---- Conversations -----------------------------------------------------------------------------

  /**
   * A conversation I am in, and who the other person is; 404 otherwise, and for a block either way
   * (if one survived, it is as if it did not exist) unless `allowBlocked`: leaving it and blocking
   * again stay possible, so nobody is stuck with it.
   */
  private async mine(userId: string, conversationId: string, allowBlocked = false) {
    const conversation = await this.repository.findConversation(conversationId);
    if (!conversation || (conversation.userAId !== userId && conversation.userBId !== userId)) {
      throw new NotFoundException('Conversation not found');
    }
    const partnerId = conversation.userAId === userId ? conversation.userBId : conversation.userAId;
    if (!allowBlocked && (await this.repository.isBlockedBetween(userId, partnerId))) {
      throw new NotFoundException('Conversation not found');
    }
    return { conversation, partnerId };
  }

  /** My conversations, latest first. */
  async conversations(userId: string): Promise<CruisingConversationView[]> {
    const me = await this.entered(userId);
    const hidden = new Set(await this.repository.hiddenIds(userId));
    const rows = (await this.repository.conversationsOf(userId)).filter(
      (row) => !hidden.has(row.userAId === userId ? row.userBId : row.userAId),
    );
    const badges = await this.mediaRepository.badges(
      rows.map((row) => (row.userAId === userId ? row.userBId : row.userAId)),
    );
    const written = await this.repository.bothWrote(rows.map((row) => row.id));
    return Promise.all(
      rows.map(async (row): Promise<CruisingConversationView> => {
        const isA = row.userAId === userId;
        const partner = isA ? row.userB : row.userA;
        const partnerId = isA ? row.userBId : row.userAId;
        const last = row.messages[0];
        return {
          id: row.id,
          partner: {
            nickname: partner.cruisingProfile?.nickname ?? '—',
            ...badgeFor(badges, partnerId, !!me.nickname),
          },
          lastMessage: last
            ? { text: last.text, mine: last.senderId === userId, at: last.createdAt.toISOString() }
            : null,
          unread: await this.repository.countMessagesFrom(
            row.id,
            partnerId,
            isA ? row.readAAt : row.readBAt,
          ),
          canCall: written.has(row.id),
          createdAt: row.createdAt.toISOString(),
        };
      }),
    );
  }

  /** Opens the conversation with a member, or returns the one that exists. */
  async openConversation(
    userId: string,
    nickname: string,
    now = new Date(),
  ): Promise<{ id: string; created: boolean }> {
    const me = await this.allowed(userId, now);
    this.needNickname(me);
    const target = await this.visible(userId, nickname, now);
    if (target.userId === userId) throw new BadRequestException('You cannot message yourself');
    const existing = await this.repository.findConversationBetween(userId, target.userId);
    if (existing) return { id: existing.id, created: false };
    try {
      const created = await this.repository.createConversation(userId, target.userId);
      if (!created) throw new NotFoundException('Member not found');
      return { id: created.id, created: true };
    } catch (error) {
      // Both opened it at the same moment: the other request created it.
      if (!isUniqueViolation(error)) throw error;
      const other = await this.repository.findConversationBetween(userId, target.userId);
      if (!other) throw error;
      return { id: other.id, created: false };
    }
  }

  /** The conversation's messages (after `after`, or the last 100); marks them read. */
  async messages(
    userId: string,
    conversationId: string,
    after: string | undefined,
    now = new Date(),
  ): Promise<CruisingMessageView[]> {
    await this.entered(userId);
    const { conversation } = await this.mine(userId, conversationId);
    const items = await this.repository.messages(
      conversation.id,
      after ? new Date(after) : undefined,
    );
    await this.repository.markRead(conversation, userId, now);
    await this.notifications.readConversation(userId, conversation.id, now);
    return items.map((message) => ({
      id: message.id,
      mine: message.senderId === userId,
      text: message.text,
      createdAt: message.createdAt.toISOString(),
    }));
  }

  /**
   * Sends a message. Until each of the two has sent 5, one that shares a phone number, an email, a
   * link or an outside app or handle is refused (scams and spam).
   */
  async sendMessage(
    userId: string,
    conversationId: string,
    text: string,
    now = new Date(),
  ): Promise<CruisingMessageView> {
    const me = await this.allowed(userId, now);
    this.needNickname(me);
    const { conversation, partnerId } = await this.mine(userId, conversationId);
    if (sharesContact(text)) {
      const counts = await this.repository.messageCounts(conversation.id);
      if (
        contactStillBlocked(counts.get(userId) ?? 0, counts.get(partnerId) ?? 0, SAFE_CHAT_MESSAGES)
      ) {
        throw new BadRequestException(
          `For your safety, phone numbers, emails, links and other apps can only be shared once you have both sent ${SAFE_CHAT_MESSAGES} messages`,
        );
      }
    }
    const message = await this.repository.addMessage(conversation, userId, text, now);
    if (!message) throw new NotFoundException('Conversation not found');
    // The other person's devices hear about it at once; the unread email still follows later.
    this.later(() => this.tellMessage(partnerId, userId, conversation.id, now), 'message push');
    return {
      id: message.id,
      mine: true,
      text: message.text,
      createdAt: message.createdAt.toISOString(),
    };
  }

  /**
   * "New message" in the recipient's notification centre (one per conversation until read) and on
   * their devices, unless suspended or blocked either way.
   */
  private async tellMessage(
    recipientId: string,
    senderId: string,
    conversationId: string,
    now: Date,
  ): Promise<void> {
    // The entry is written whatever the recipient's standing (only the push is gated by it).
    const user = await this.repository.recipient(recipientId);
    if (!user) return;
    if ((await this.repository.hiddenIds(senderId)).includes(recipientId)) return;
    await this.notifications.notify(recipientId, 'MESSAGE', { conversationId }, now, {
      actorId: senderId,
    });
  }

  /** Leaving a conversation deletes it for both. */
  async deleteConversation(userId: string, conversationId: string): Promise<void> {
    await this.entered(userId);
    const { conversation } = await this.mine(userId, conversationId, true);
    await this.repository.deleteConversation(conversation.id);
    // A call exists only on a living conversation: one that is open on it ends.
    this.adultEvents.tieEnded.next({ app: 'CRUISING', tieId: conversation.id, by: userId });
  }

  // ---- Blocks ------------------------------------------------------------------------------------

  /**
   * My blocks, newest first, by nickname: the ones made in any of the 18+ apps of people with a
   * Cruising nickname (`GET /adult/blocks` lists them all).
   */
  async blocks(userId: string): Promise<{ items: { nickname: string; createdAt: string }[] }> {
    await this.entered(userId);
    const { items } = await this.safety.blocks(userId, 'CRUISING');
    return {
      items: items.flatMap((row) =>
        row.name ? [{ nickname: row.name, createdAt: row.createdAt }] : [],
      ),
    };
  }

  /** Blocks a member both ways, in the three 18+ apps. */
  async block(userId: string, nickname: string): Promise<void> {
    await this.entered(userId);
    const target = await this.repository.findProfileByNickname(nickname);
    if (!target) throw new NotFoundException('Member not found');
    if (target.userId === userId) throw new BadRequestException('You cannot block yourself');
    // The name they were looking at is the one the list keeps, whatever the person is called next.
    await this.safety.block(userId, target.userId, 'CRUISING', target.nickname);
  }

  /** Blocks the other person of a conversation: it is deleted and neither sees the other again. */
  async blockConversation(userId: string, conversationId: string): Promise<void> {
    await this.entered(userId);
    const { partnerId } = await this.mine(userId, conversationId, true);
    // The name the conversation showed is the one the list keeps.
    const partner = await this.repository.findProfile(partnerId);
    await this.safety.block(userId, partnerId, 'CRUISING', partner?.nickname ?? null);
  }

  /**
   * Lifts my block, in the three 18+ apps, of the person I blocked under this name: the name the
   * block kept (two with the same one: the latest). The name they have now lifts only a block from
   * before that kept none and was made in Cruising (or has no source app): anything else is the
   * same 404, so a name cannot be tried against a block that hides it.
   */
  async unblock(userId: string, nickname: string): Promise<void> {
    await this.entered(userId);
    const kept = await this.repository.blockedByKeptName(userId, nickname);
    if (kept) {
      if (await this.safety.unblock(userId, kept)) return;
      throw new NotFoundException('No such block');
    }
    const current = await this.repository.findProfileByNickname(nickname);
    if (!current || !(await this.safety.unblockByCurrentName(userId, current.userId, 'CRUISING'))) {
      throw new NotFoundException('No such block');
    }
  }

  // ---- Favourites ---------------------------------------------------------

  /**
   * My favourites whose spot is LIVE, newest first, with how many are there now: a page of
   * `FAVORITES_PAGE`, and `nextCursor` (to send back as `after`) while there are more.
   */
  async favorites(
    userId: string,
    after?: string,
    now = new Date(),
  ): Promise<{ items: CruisingFavoriteView[]; nextCursor: string | null }> {
    await this.entered(userId);
    const start = after ? parsePageCursor(after) : undefined;
    if (start === null) throw new BadRequestException('Invalid page');
    const found = await this.repository.favorites(userId, FAVORITES_PAGE + 1, start);
    const rows = found.slice(0, FAVORITES_PAGE);
    const last = rows.at(-1);
    const nextCursor =
      found.length > FAVORITES_PAGE && last ? pageCursor(last.createdAt, last.spot.id) : null;
    const hidden = await this.repository.hiddenIds(userId);
    const here = await this.repository.hereAt(
      rows.map((row) => row.spot.id),
      now,
      hidden,
    );
    return {
      items: rows.map((row) => ({
        spot: spotSummary(row.spot),
        here: here.get(row.spot.id) ?? 0,
        savedAt: row.createdAt.toISOString(),
      })),
      nextCursor,
    };
  }

  /** Whether `spotId` is one of my favourites: one indexed read, whatever the length of the list. */
  async isFavorite(userId: string, spotId: string): Promise<{ saved: boolean }> {
    await this.entered(userId);
    return { saved: await this.repository.isFavorite(userId, spotId) };
  }

  /** Saves a LIVE spot ; saving one already saved changes nothing. */
  async saveFavorite(userId: string, spotId: string, now = new Date()): Promise<void> {
    await this.entered(userId);
    const spot = await this.repository.findSpot(spotId);
    if (!spot || spot.status !== 'LIVE') throw new NotFoundException('Spot not found');
    if (await this.repository.isFavorite(userId, spot.id)) return;
    await this.repository.addFavorite(userId, spot.id, now);
  }

  /** Removes a favourite (one that isn't saved is fine). */
  async removeFavorite(userId: string, spotId: string): Promise<void> {
    await this.entered(userId);
    await this.repository.removeFavorite(userId, spotId);
  }

  // ---- Notifications on this device ---------------------------------------

  /** Stores this device's push subscription (up to 5 a member; the oldest goes). */
  async subscribePush(
    userId: string,
    input: PushSubscriptionInput,
    now = new Date(),
  ): Promise<void> {
    if (!this.push.enabled) throw new ConflictException('Notifications are not available');
    await this.entered(userId);
    const user = await this.repository.recipient(userId);
    await this.centre.subscribe(
      userId,
      'CRUISING',
      {
        endpoint: input.endpoint,
        keys: input.keys,
        locale: toAccountLocale(user?.locale ?? 'EN'),
      },
      now,
    );
  }

  /** Forgets this device's subscription (an unknown one is fine). */
  async unsubscribePush(userId: string, endpoint: string): Promise<void> {
    await this.centre.unsubscribe(userId, endpoint);
  }
}

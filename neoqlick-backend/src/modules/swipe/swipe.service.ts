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
  UnauthorizedException,
} from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import type { ReadStream } from 'node:fs';
import type { Prisma, SwipePhoto, SwipeProfile } from '../../generated/prisma/client.js';
import { AppConfigService } from '../../config/app-config.service.js';
import { readDiskSpace } from '../../common/disk-space.js';
import { toApiLocale, toDbLocale } from '../../common/schemas/common.schemas.js';
import type { AuthUser } from '../../common/types/auth-user.js';
import { AccountProfileService } from '../auth/account-profile.service.js';
import { ActivityService } from '../activity/activity.service.js';
import { MailService } from '../mail/mail.service.js';
import { AdultAdminService, type AlsoReported } from '../adult/adult-admin.service.js';
import { AdultEvents } from '../adult/adult-events.js';
import { AdultLinkService } from '../adult/adult-link.service.js';
import type { AlsoOn } from '../adult/adult-links.rules.js';
import { AdultSafetyService } from '../adult/adult-safety.service.js';
import { AdultVerificationService } from '../adult/adult-verification.service.js';
import { isSeriousCategory, type SuspensionCategory } from '../adult/adult.rules.js';
import { assertAllowedProfile, isSuspended } from './swipe-allowed.js';
import type { PersonCard } from './swipe-vote.rules.js';
import { REF_ALPHABET } from './swipe-ref.js';
import { SwipeNowService } from './swipe-now.service.js';
import { SwipeFlashModRepository } from './swipe-flash-mod.repository.js';
import { isFlashRef } from './swipe-flash-mod.rules.js';
import { SwipeFlashViewRepository } from './swipe-flash-view.repository.js';
import { SwipeArchiveRepository } from './swipe-archive.repository.js';
import { SwipeHighlightRepository } from './swipe-highlight.repository.js';
import { circleViewerOf } from './swipe-flash.viewable.js';
import { SwipeLiveService, type ShareCardView } from './swipe-live.service.js';
import { SwipeNoticesService } from './swipe-notices.service.js';
import { SwipeSocialMetricsService } from './swipe-social-metrics.service.js';
import {
  canVoteOn,
  lovesYouOn,
  missesToday,
  personShown,
  showsAgeAndCountry,
  type PersonFacts,
  type PersonShown,
} from './swipe-people.rules.js';
import { sharesContact } from './swipe-chat-guard.js';
import {
  isLiveAlertReason,
  swipeAlertEmail,
  swipeLiveAlertEmail,
  swipeLiveCommentAlertEmail,
  type LiveAfterReport,
  type LiveAlertReason,
  swipeNoticeEmail,
  takedownEmail,
  type SwipeAlertKind,
  type SwipeNotice,
} from './swipe-emails.js';
import { processPhoto, type CropFraction } from './swipe-image.js';
import { hidesCopies, KEPT_PHOTO_MS, REFUSED_PENDING_REASON } from './swipe-photo.rules.js';
import {
  SwipePhotoRepository,
  type CaseOutcome,
  type UploadResult,
} from './swipe-photo.repository.js';
import { SwipePushService } from './swipe-push.service.js';
import { birthYearsFor, planProfilePatch } from './swipe-profile.rules.js';
import { SwipeRepository, type DeckFilter } from './swipe.repository.js';
import {
  PROFILE_MISSES_PER_DAY,
  type BlockPersonInput,
  SAFE_CHAT_MESSAGES,
  SUPER_LIKES_PER_DAY,
  UNDO_WINDOW_MS,
  DECK_SIZE,
  HIDE_AT_ONCE,
  INTERESTS,
  normalizeRef,
  REPORTS_PER_DAY,
  suspensionEnd,
  SWIPE_TERMS_VERSION,
  TRANSCRIPT_LINES,
  type Country,
  type Gender,
  type Interest,
  type OnboardingInput,
  type ReportActionInput,
  type ReportInput,
  type ReportReason,
  type SuspendUserInput,
  type SwipeProfilePatch,
  type SwipeProfileInput,
  type TakedownDecision,
  type TakedownInput,
} from './swipe.schemas.js';
import { FlashStorage, SwipeStorage } from './swipe.storage.js';

const DAY_MS = 24 * 60 * 60 * 1000;
/** A 409 of the photo actions with the stable `code` the panel acts on. */
function photoConflict(
  code: 'PHOTO_DELETED' | 'PHOTO_CASE_OPEN' | 'PHOTO_CHANGED',
  detail: string,
): ConflictException {
  return new ConflictException({ detail, code });
}

/** The one 409 of a reply to a Flash that cannot be sent, whatever the cause. */
function flashUnavailable(): ConflictException {
  return new ConflictException({
    message: 'That Flash is not available any more',
    code: 'FLASH_UNAVAILABLE',
  });
}

/** The orphan cleanup: first run a minute after start, then every 6 hours. */
const CLEANUP_FIRST_MS = 60_000;
const CLEANUP_EVERY_MS = 6 * 60 * 60 * 1000;
/** A file nothing points to is deleted once it is this old (an upload may still be saving it). */
const ORPHAN_AGE_MS = 60 * 60 * 1000;
/** The old PENDING photos are settled and the upload counters cleared this often, and at start. */
const PHOTO_JOBS_EVERY_MS = 60 * 60 * 1000;
/** Unread messages are emailed once they have waited this long… */
const UNREAD_AFTER_MS = 15 * 60 * 1000;
/** …checked this often, for chats active in the last week. */
const UNREAD_EVERY_MS = 10 * 60 * 1000;
const UNREAD_LOOKBACK_MS = 7 * DAY_MS;
/** A chat's partner gets at most one push about new messages in this time. */
const MESSAGE_PUSH_GAP_MS = 2 * 60 * 1000;
/** The one answer to an upload that cannot go on, whatever the cause (it never says which). */
const CANNOT_ADD_PHOTOS = 'You cannot add photos right now';
/** Which alert the team gets for a photo reported for a reason that hides it at once. */
const REPORT_ALERTS: Partial<Record<ReportReason, SwipeAlertKind>> = {
  MINOR: 'minor-report',
  NON_CONSENSUAL: 'non-consensual-report',
  STOLEN: 'stolen-report',
};

/** Age from a birth year (the year only: at most one year off). */
export function ageFromYear(birthYear: number | null | undefined, now: Date): number | null {
  return birthYear ? now.getUTCFullYear() - birthYear : null;
}

export { isSuspended };

/** 8 characters without look-alikes (no I, O, 0, 1), e.g. K7QM2XPA. */
export function newRef(): string {
  const bytes = randomBytes(8);
  return Array.from(bytes, (byte) => REF_ALPHABET[byte % REF_ALPHABET.length]).join('');
}

/** What a username can be, old ones with a dot included; anything else is no name. */
const USERNAME = /^[a-z0-9_.]{1,100}$/;
/** A name nobody has (not a valid one: usernames are 3 to 20 characters). */
const NO_USERNAME = '!';
/** An account id nobody has: what the Destacados of a name nobody has are read with. */
const NO_OWNER = '00000000-0000-0000-0000-000000000000';

/** Over the day's lookups of names that found nobody: the same answer for any name. */
function tooManyMisses(): HttpException {
  return new HttpException(
    'Too many names today: try again tomorrow',
    HttpStatus.TOO_MANY_REQUESTS,
  );
}

function knownInterests(stored: string[] | undefined): Interest[] {
  return (stored ?? []).filter((value): value is Interest =>
    (INTERESTS as readonly string[]).includes(value),
  );
}

export interface SwipeProfileView {
  nickname: string | null;
  gender: Gender | null;
  seeking: Gender[];
  interests: Interest[];
  bio: string | null;
  birthYear: number | null;
  country: Country | null;
  ageMin: number;
  ageMax: number;
  sameCountry: boolean;
  emailAlerts: boolean;
  blurPhotos: boolean;
  /** Whether the people I talk to may call me (video calls). */
  callsOn: boolean;
  /** Save my ended Flashes to a private archive. */
  keepArchive: boolean;
}

export interface SwipeStatus {
  onboarded: boolean;
  termsVersion: string;
  acceptedTermsVersion: string | null;
  suspended: boolean;
  suspension: { reason: string | null; until: string | null } | null;
  /** May see and vote on photos: onboarded and not suspended. */
  allowed: boolean;
  profile: SwipeProfileView | null;
  verification: {
    status: 'NONE' | 'PENDING' | 'APPROVED' | 'REJECTED';
    note: string | null;
    hasPhoto: boolean;
  };
  /** May upload photos: entered, not suspended, with a nickname. Never the verification. */
  canUpload: boolean;
  /** "Love" left today. */
  superLikesLeft: number;
}

export interface MyPhotoView {
  id: string;
  ref: string;
  status: 'PENDING' | 'LIVE' | 'REJECTED' | 'HIDDEN';
  rejectReason: string | null;
  likes: number;
  width: number;
  height: number;
  /** In the private album: only matches see it. */
  inAlbum: boolean;
  /** Pinned as a highlight (Destacada) on the profile page. */
  highlight: boolean;
  /** The stored file still carries the old burnt-in mark: the owner may replace it. */
  watermarked: boolean;
  createdAt: string;
}

/** A photo of a match's private album. */
export interface AlbumPhotoView {
  id: string;
  ref: string;
  width: number;
  height: number;
}

/** A photo on a card. */
export interface CardPhoto {
  id: string;
  ref: string;
  width: number;
  height: number;
}

/**
 * A card is a person with all their live public photos, newest first (at most 10). `id`, `ref`,
 * `width` and `height` are the first photo's, as before, for pages that do not know `photos`; a
 * card never carries the person's id.
 */
export interface CardView {
  id: string;
  ref: string;
  width: number;
  height: number;
  photos: CardPhoto[];
  nickname: string;
  gender: Gender | null;
  interests: Interest[];
  bio: string | null;
  /** Their verification photo was approved by the team. */
  verified: boolean;
  /** They gave me a "love". */
  lovesYou: boolean;
  /** Their age from the birth year (at most a year off); null without a year. */
  age: number | null;
  /** Their country (ISO code). */
  country: Country | null;
  /** The Live they have on air that I may see (the Lives list's rule), or null: the ring on the card. */
  liveId: string | null;
}

/**
 * A person's page: what the card says plus the match to talk in. Never their id, what they
 * look for, when they were last seen, a position or anything of the other apps. `mine` only on the
 * member's own page.
 */
export interface PersonView {
  nickname: string;
  verified: boolean;
  age: number | null;
  gender: Gender | null;
  country: Country | null;
  interests: Interest[];
  bio: string | null;
  lovesYou: boolean;
  /** The Live they have on air that I may see (the Lives list's rule), or null. */
  liveId: string | null;
  /** A vote from the page would count: there is a live photo to vote on and no match. */
  canVote: boolean;
  matchId: string | null;
  photos: CardPhoto[];
  /** Highlighted album photos (Destacadas) shown on the profile page. */
  highlights: CardPhoto[];
  /**
   * The person's Destacados of Flashes the viewer may see: a named circle each, with the
   * count of the Flashes the viewer may see in it. Its own field: `highlights` above is the pinned
   * photos ("Pinned photo") and keeps its name for the website that reads it.
   */
  flashHighlights?: { id: string; title: string; count: number }[];
  /** The opt-in row of Linked profiles: the person's profile in the other app, when shown. */
  alsoOn: AlsoOn[];
  mine?: true;
}

/** One week of what happened to a person. */
export interface SwipeWeek {
  /** People who voted on them (either way). */
  views: number;
  likes: number;
  loves: number;
  matches: number;
}

/** The person's own figures: the last 7 days and the 7 before, to compare. */
export interface SwipeStats {
  week: SwipeWeek;
  previousWeek: SwipeWeek;
}

export interface MatchView {
  id: string;
  partner: {
    nickname: string;
    gender: Gender | null;
    interests: Interest[];
    bio: string | null;
    verified: boolean;
    photoId: string | null;
    /** Live photos in their private album. */
    albumPhotos: number;
    /** The Live they have on air that I may see (the Lives list's rule), or null: the ring. */
    liveId: string | null;
  };
  /** `liveShare`: the last message shared a Live (its `text` is empty). */
  lastMessage: { text: string; mine: boolean; at: string; liveShare: boolean } | null;
  unread: number;
  /** Present while the 48-hour safety advice banner applies (matches created from Now). */
  safetyUntil: string | null;
  createdAt: string;
}

export interface MessageView {
  id: string;
  mine: boolean;
  text: string;
  createdAt: string;
  /** The message answered a Flash (the Flash itself is never named, and may be long gone). */
  flashReply: boolean;
  /** The message shares a Live: its `text` is empty and its card is in `cards` of the page. */
  liveShare: boolean;
}

/** The card of one shared Live, for the reader, as of this read. */
export type MessageCard = { messageId: string } & ShareCardView;

export interface MessagesPage {
  items: MessageView[];
  /** One for every share among the last 100 messages of the match, read again at every call. */
  cards: MessageCard[];
}

export interface PhotoFile {
  stream: ReadStream;
  size: number;
}

@Injectable()
export class SwipeService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(SwipeService.name);
  private timers: NodeJS.Timeout[] = [];
  private readonly messagePushedAt = new Map<string, number>();

  constructor(
    private readonly repository: SwipeRepository,
    private readonly storage: SwipeStorage,
    private readonly activity: ActivityService,
    private readonly mail: MailService,
    private readonly push: SwipePushService,
    private readonly config: AppConfigService,
    private readonly accounts: AccountProfileService,
    private readonly safety: AdultSafetyService,
    private readonly verification: AdultVerificationService,
    private readonly adultAdmin: AdultAdminService,
    private readonly nowService: SwipeNowService,
    private readonly liveService: SwipeLiveService,
    private readonly photoStore: SwipePhotoRepository,
    private readonly flashViews: SwipeFlashViewRepository,
    private readonly flashMod: SwipeFlashModRepository,
    private readonly flashStorage: FlashStorage,
    private readonly notices: SwipeNoticesService,
    private readonly metrics: SwipeSocialMetricsService,
    private readonly adultEvents: AdultEvents,
    private readonly highlights: SwipeHighlightRepository,
    private readonly archiveUsage: SwipeArchiveRepository,
    private readonly links: AdultLinkService,
  ) {}

  onApplicationBootstrap(): void {
    if (this.config.isTest) return;
    const photoJobs = () => void this.settlePendingPhotos().then(() => this.clearUploadCounters());
    photoJobs();
    this.timers.push(setInterval(photoJobs, PHOTO_JOBS_EVERY_MS).unref());
    const first = setTimeout(() => {
      void this.purgeKeptPhotos().then(() => this.cleanupFiles());
      this.timers.push(
        setInterval(() => {
          void this.purgeKeptPhotos().then(() => this.cleanupFiles());
        }, CLEANUP_EVERY_MS).unref(),
      );
    }, CLEANUP_FIRST_MS).unref();
    this.timers.push(
      first,
      // The team's digest is the one of the three 18+ apps (AdultAdminService).
      setInterval(() => void this.emailUnread(), UNREAD_EVERY_MS).unref(),
    );
  }

  onApplicationShutdown(): void {
    for (const timer of this.timers) clearTimeout(timer);
  }

  private get swipeUrl(): string {
    return this.config.webappUrl('swipe');
  }

  /**
   * Tells a person about something: an email (decisions always; matches, messages and "love"
   * unless they turned them off) and, for those, a push to their browsers.
   */
  private async notifyUser(
    userId: string,
    notice: SwipeNotice,
    note: string | null = null,
    now = new Date(),
    centre?: { actorId: string; data?: Record<string, string> },
  ): Promise<void> {
    try {
      const user = await this.repository.recipient(userId);
      if (!user) return;
      // The centre hears of it whatever the person's standing; only the push is gated by it.
      if (centre && user.swipeProfile && (notice === 'match' || notice === 'loved')) {
        await this.push.notify(
          userId,
          centre.actorId,
          notice === 'match' ? 'MATCH' : 'LOVED',
          centre.data ?? {},
          { now },
        );
      }
      if (isSuspended(user.swipeProfile, now)) return;
      const optional = notice === 'match' || notice === 'loved' || notice === 'unread';
      if (optional && user.swipeProfile?.emailAlerts === false) return;
      this.sendMail(
        swipeNoticeEmail(
          user.email,
          toApiLocale(user.locale),
          notice,
          note,
          this.swipeUrl,
          this.config.siteUrl,
        ),
      );
    } catch (error) {
      this.logger.error(`Swipe notice not sent: ${String(error)}`);
    }
  }

  /** Emails each person whose match's messages have waited unread (once until they read). */
  async emailUnread(now = new Date()): Promise<number> {
    let sent = 0;
    try {
      const matches = await this.repository.recentlyActiveMatches(
        new Date(now.getTime() - UNREAD_LOOKBACK_MS),
        new Date(now.getTime() - UNREAD_AFTER_MS),
      );
      for (const match of matches) {
        const sender = match.messages[0]?.senderId;
        if (!sender || !match.lastMessageAt) continue;
        const reader = sender === match.userAId ? match.userBId : match.userAId;
        const isA = reader === match.userAId;
        const readAt = isA ? match.readAAt : match.readBAt;
        const notifiedAt = isA ? match.notifiedAAt : match.notifiedBAt;
        if (readAt && readAt >= match.lastMessageAt) continue;
        // Told already, and they haven't read since.
        if (notifiedAt && (!readAt || notifiedAt > readAt)) continue;
        if (await this.repository.isBlockedEitherWay(match.userAId, match.userBId)) continue;
        await this.repository.markNotified(match, reader, now);
        await this.notifyUser(reader, 'unread', null, now);
        sent += 1;
      }
    } catch (error) {
      this.logger.error(`Swipe unread emails failed: ${String(error)}`);
    }
    return sent;
  }

  /** Deletes files no photo or profile points to (deleted accounts, failed saves). */
  async cleanupFiles(now = new Date()): Promise<number> {
    try {
      const [files, used] = await Promise.all([this.storage.list(), this.repository.storageKeys()]);
      const orphans = files.filter(
        (file) => !used.has(file.key) && now.getTime() - file.modifiedAt.getTime() > ORPHAN_AGE_MS,
      );
      for (const file of orphans) await this.storage.remove(file.key);
      return orphans.length;
    } catch (error) {
      this.logger.error(`Swipe file cleanup failed: ${String(error)}`);
      return 0;
    }
  }

  /**
   * The kept photos whose 30 days are over: their files go and the rows become REJECTED, kept with
   * their hash. Each under its own locks.
   */
  async purgeKeptPhotos(now = new Date()): Promise<number> {
    try {
      const keys = await this.photoStore.purgeKept(new Date(now.getTime() - KEPT_PHOTO_MS), now);
      await this.dropFiles(keys);
      return keys.length;
    } catch (error) {
      this.logger.error(`Swipe kept photos not purged: ${String(error)}`);
      return 0;
    }
  }

  /**
   * The photos still PENDING (from before photos were published at once, inserted by the previous
   * API during a deploy, or by a rolled-back one) settle: LIVE, HIDDEN by a case, or REJECTED for a
   * refused image (file removed, owner told). Run at start and every hour.
   */
  async settlePendingPhotos(now = new Date()): Promise<number> {
    try {
      // In batches until none is left (or a whole batch could not be settled: the next hour's).
      let settled = 0;
      for (;;) {
        const done = await this.photoStore.settlePending(now);
        await this.dropFiles(done.storageKeys);
        for (const ownerId of done.rejectedOwners) {
          this.tellRejected(ownerId, true, REFUSED_PENDING_REASON, now);
        }
        const batch = done.live + done.hidden + done.rejectedOwners.length;
        settled += batch;
        if (batch === 0) return settled;
      }
    } catch (error) {
      this.logger.error(`Swipe pending photos not settled: ${String(error)}`);
      return 0;
    }
  }

  /** Clears the upload counters that are over 24 hours old (a counter, not a history). */
  async clearUploadCounters(now = new Date()): Promise<number> {
    try {
      const before = new Date(now.getTime() - DAY_MS);
      // The profile lookups that found nobody are a counter of the same kind.
      return (
        (await this.photoStore.clearOldUploadCounters(before)) +
        (await this.repository.clearOldMisses(before))
      );
    } catch (error) {
      this.logger.error(`Swipe upload counters not cleared: ${String(error)}`);
      return 0;
    }
  }

  /** Deletes files after the commit that no longer needs them; one that stays is an orphan the cleanup sweeps. */
  private async dropFiles(keys: string[]): Promise<void> {
    for (const key of keys) {
      try {
        await this.storage.remove(key);
      } catch (error) {
        this.logger.error(`Swipe file not removed: ${String(error)}`);
      }
    }
  }

  // ---- Status and profile ------------------------------------------------------------------------

  async status(userId: string, now = new Date()): Promise<SwipeStatus> {
    let profile = await this.repository.findProfile(userId);
    // A profile from before names were shared shows the account's username.
    if (profile && !profile.nickname) {
      const { username } = await this.accounts.profile(userId);
      if (username) profile = await this.repository.updateProfile(userId, { nickname: username });
    }
    return this.statusOf(userId, profile, now);
  }

  private async superLikesLeft(userId: string, now: Date): Promise<number> {
    const used = await this.repository.countSuperLikesSince(
      userId,
      new Date(now.getTime() - DAY_MS),
    );
    return Math.max(0, SUPER_LIKES_PER_DAY - used);
  }

  private async statusOf(
    userId: string,
    profile: SwipeProfile | null,
    now: Date,
  ): Promise<SwipeStatus> {
    const onboarded = !!profile && profile.termsVersion === SWIPE_TERMS_VERSION;
    // A shared suspension counts even before the person entered Swipe.
    const shared = isSuspended(profile, now) ? null : await this.safety.sharedState(userId, now);
    const suspended = isSuspended(profile, now) || !!shared;
    // The account's one verification for the three 18+ apps.
    const verification = await this.verification.view(userId);
    return {
      onboarded,
      termsVersion: SWIPE_TERMS_VERSION,
      acceptedTermsVersion: profile?.termsVersion ?? null,
      suspended,
      suspension: shared
        ? { reason: shared.reason, until: shared.until?.toISOString() ?? null }
        : suspended
          ? {
              reason: profile?.suspensionReason ?? null,
              until: profile?.suspendedUntil?.toISOString() ?? null,
            }
          : null,
      allowed: onboarded && !suspended,
      profile: profile
        ? {
            nickname: profile.nickname,
            gender: profile.gender,
            seeking: profile.seeking,
            interests: knownInterests(profile.interests),
            bio: profile.bio,
            birthYear: profile.birthYear,
            country: (profile.country as Country | null) ?? null,
            ageMin: profile.ageMin,
            ageMax: profile.ageMax,
            sameCountry: profile.sameCountry,
            emailAlerts: profile.emailAlerts,
            blurPhotos: profile.blurPhotos,
            callsOn: profile.callsOn,
            keepArchive: profile.keepArchive,
          }
        : null,
      verification: {
        status: verification.status,
        note: verification.note,
        hasPhoto: verification.hasPhoto,
      },
      canUpload: onboarded && !suspended && !!profile?.nickname,
      superLikesLeft: profile ? await this.superLikesLeft(profile.userId, now) : 0,
    };
  }

  /** Records the accepted rules; the age and the name come from the account. */
  async onboard(userId: string, input: OnboardingInput, now = new Date()): Promise<SwipeStatus> {
    if (input.termsVersion !== SWIPE_TERMS_VERSION) {
      throw new ConflictException('The rules changed: read them again');
    }
    // The age and the name come from the account.
    const entry = await this.accounts.forEntry(userId);
    const user = await this.repository.findUser(userId);
    // An email kept after a serious suspension can't enter.
    if (user) await this.safety.checkEntry(user.email, now);
    await this.repository.saveOnboarding(userId, SWIPE_TERMS_VERSION, entry, now);
    // A shared suspension in force applies here too, from the first visit.
    await this.safety.reapply(userId, now, ['SWIPE']);
    return this.status(userId, now);
  }

  /**
   * A person who entered Swipe, whatever version of the rules they accepted (HTTP 409 otherwise), and is
   * not suspended (HTTP 403): all that reporting asks, so a new version never keeps anyone from reporting.
   */
  private async enteredProfile(userId: string, now: Date): Promise<SwipeProfile> {
    const profile = await this.repository.findProfile(userId);
    if (!profile)
      throw new ConflictException({
        message: 'Confirm your age and accept the rules first',
        code: 'TERMS_NOT_ACCEPTED',
      });
    if (isSuspended(profile, now)) {
      throw new ForbiddenException({
        message: 'Your account is suspended',
        code: 'ACCOUNT_SUSPENDED',
      });
    }
    return profile;
  }

  /** A person who may use Swipe now, or the reason they can't. */
  private async allowedProfile(userId: string, now: Date): Promise<SwipeProfile> {
    return assertAllowedProfile(await this.repository.findProfile(userId), now);
  }

  async saveProfile(
    userId: string,
    input: SwipeProfileInput,
    now = new Date(),
  ): Promise<SwipeStatus> {
    const current = await this.allowedProfile(userId, now);
    const [ageMin, ageMax] =
      input.ageMin <= input.ageMax ? [input.ageMin, input.ageMax] : [input.ageMax, input.ageMin];
    // Gender and country belong to the account: they go to it and to every app profile.
    await this.accounts.saveShared(userId, { gender: input.gender, country: input.country });
    // Under the lock of Now's filters: 409 `NOW_ACTIVE` while a change is refused.
    const profile = await this.nowService.updateProfileGuarded(userId, {
      seeking: input.seeking,
      interests: input.interests,
      bio: input.bio,
      ageMin,
      ageMax,
      // Without a country it would never match.
      sameCountry:
        input.sameCountry &&
        (input.country === undefined ? current.country : input.country) !== null,
      emailAlerts: input.emailAlerts,
      blurPhotos: input.blurPhotos,
    });
    return this.statusOf(userId, profile, now);
  }

  /**
   * `PATCH /swipe/profile`: one section, additive. The gate, the rules between fields and
   * Now's lock (with the values the person ends with, also while Now is off) all run on the row
   * read under its lock, in the transaction that writes only what changes.
   */
  async patchProfile(
    userId: string,
    input: SwipeProfilePatch,
    now = new Date(),
  ): Promise<SwipeStatus> {
    const saved = await this.repository.patchProfile(userId, async (row, tx) => {
      const current = assertAllowedProfile(row, now);
      const plan = planProfilePatch(current, input);
      if ('problem' in plan) throw new BadRequestException({ errors: [plan.problem] });
      // 409 `NOW_ACTIVE` before anything is written; with Now off it does nothing.
      await this.nowService.assertUnlocked(tx, userId, plan.filters);
      return plan.data;
    });
    if ('gone' in saved) throw new UnauthorizedException('Account not available');
    return this.statusOf(userId, saved.profile, now);
  }

  /** `GET /swipe/me/card`: my own page as others see it, without that route's limits or misses. */
  async myCard(userId: string, now = new Date()): Promise<PersonView> {
    const viewer = await this.allowedProfile(userId, now);
    const facts = await this.repository.personFacts(userId, { id: userId }, now);
    if (personShown(facts, userId, now) !== 'mine')
      throw new NotFoundException('Profile not found');
    const lives = await this.liveService.liveIdsFor(userId, [userId], now);
    return {
      ...this.personView(facts, 'mine', now, lives.get(userId) ?? null),
      flashHighlights: await this.flashHighlightsOf(viewer, facts, now),
      // A preview of what others see.
      alsoOn: await this.links.alsoOn(userId, userId, 'SWIPE', now),
    };
  }

  // ---- Uploads -----------------------------------------------------------------------------------

  /** Re-encodes and crops (3:4) an upload, refusing anything that isn't a usable image. */
  private async processUpload(data: Buffer | undefined, crop?: CropFraction) {
    if (!data || data.length === 0) {
      throw new BadRequestException({
        message: 'Send the image in a multipart field called "file"',
        code: 'FILE_REQUIRED',
      });
    }
    const image = await processPhoto(data, crop);
    if (image === 'too-small') {
      throw new BadRequestException({
        message: 'The chosen area is too small: at least 300 by 400 pixels',
        code: 'CROP_TOO_SMALL',
      });
    }
    if (!image) {
      throw new BadRequestException({
        message: 'Only PNG, JPEG and WebP photos are accepted',
        code: 'IMAGE_INVALID',
      });
    }
    return image;
  }

  private async diskFull(): Promise<boolean> {
    try {
      return (await readDiskSpace(this.config.swipeUploadsDir, this.config.disk)).state === 'full';
    } catch {
      return false;
    }
  }

  private roomError(inAlbum: boolean, limit: number): ConflictException {
    return new ConflictException(
      inAlbum
        ? `Your private album holds up to ${limit} photos: delete or move one first`
        : `You can have up to ${limit} photos: delete one first`,
    );
  }

  /** The answer to an upload the transaction refused. */
  private uploadRefusal(
    result: Exclude<UploadResult, { kind: 'done' }>,
    inAlbum: boolean,
    now: Date,
  ): HttpException {
    switch (result.kind) {
      case 'not-allowed':
        assertAllowedProfile(result.profile, now);
        return new ForbiddenException(CANNOT_ADD_PHOTOS);
      case 'blocked':
        return new ForbiddenException(CANNOT_ADD_PHOTOS);
      case 'full':
        return this.roomError(result.inAlbum, result.limit);
      case 'limit':
        return new HttpException(
          'Too many uploads today: try again tomorrow',
          HttpStatus.TOO_MANY_REQUESTS,
        );
      case 'image':
        return new BadRequestException({
          message: 'This image was removed from Swipe and cannot be uploaded',
          code: 'IMAGE_REFUSED',
        });
      case 'gone':
        return new NotFoundException('Photo not found');
      case 'changed':
        return photoConflict('PHOTO_CHANGED', 'The photo to replace changed meanwhile');
    }
  }

  /**
   * An upload. The early checks only save work; what decides is the transaction of `createPhoto`,
   * which reads everything again under the owner's locks. The file is written before it, so a
   * refusal or a failure at any step removes it: nothing stays on disk without a row.
   */
  async uploadPhoto(
    userId: string,
    data: Buffer | undefined,
    now = new Date(),
    inAlbum = false,
    crop?: CropFraction,
    replaces?: string,
  ): Promise<MyPhotoView> {
    const profile = await this.allowedProfile(userId, now);
    if (!profile.nickname) throw new ForbiddenException(CANNOT_ADD_PHOTOS);
    // What can refuse it is read first, cheaply: nothing is processed for an upload that cannot go on.
    const [full, early] = await Promise.all([
      this.diskFull(),
      this.photoStore.refusalBefore(userId, inAlbum, now, replaces),
    ]);
    if (full) throw new ForbiddenException(CANNOT_ADD_PHOTOS);
    if (early) throw this.uploadRefusal(early, inAlbum, now);
    const image = await this.processUpload(data, crop);
    const ref = newRef();
    // No mark is burned in; the hash is of the whole upload.
    const storageKey = await this.storage.write(image.data);
    try {
      const result = await this.photoStore.createPhoto(
        {
          ownerId: userId,
          hash: image.hash,
          inAlbum,
          replaces,
          data: {
            ref,
            storageKey,
            width: image.width,
            height: image.height,
            hash: image.hash,
            watermarked: false,
            inAlbum,
            createdAt: now,
          },
        },
        now,
      );
      if (result.kind !== 'done') throw this.uploadRefusal(result, inAlbum, now);
      // The replaced photo's row went in the transaction: its file goes now.
      if (result.removedKey) await this.dropFiles([result.removedKey]);
      return this.myPhotoView(result.photo);
    } catch (error) {
      // A refused upload answers its own error: a file that cannot be removed is logged (the orphan
      // sweep takes it) and never turns that answer into a 500.
      await this.storage.remove(storageKey).catch((removeError: unknown) => {
        this.logger.error(`Could not remove ${storageKey}: ${String(removeError)}`);
      });
      throw error;
    }
  }

  private myPhotoView(photo: SwipePhoto): MyPhotoView {
    return {
      id: photo.id,
      ref: photo.ref,
      status: photo.status,
      rejectReason: photo.rejectReason,
      // Likes are about people now: the field stays, as 0, for pages that still read it.
      likes: 0,
      width: photo.width,
      height: photo.height,
      inAlbum: photo.inAlbum,
      highlight: photo.highlight,
      watermarked: photo.watermarked,
      createdAt: photo.createdAt.toISOString(),
    };
  }

  /** Moves one of my photos into/out of the private album and/or toggles its highlight flag. */
  async movePhoto(
    userId: string,
    photoId: string,
    input: { album?: boolean; highlight?: boolean },
    now = new Date(),
  ): Promise<MyPhotoView> {
    await this.allowedProfile(userId, now);
    const result = await this.photoStore.movePhoto(userId, photoId, input);
    if (result.kind === 'gone') throw new NotFoundException('Photo not found');
    if (result.kind === 'full') throw this.roomError(result.inAlbum, result.limit);
    if (result.kind === 'highlight-not-allowed') {
      throw new ConflictException('Only live album photos can be highlighted');
    }
    return this.myPhotoView(result.photo);
  }

  /** The private album of the person I matched with: their live album photos. */
  async album(userId: string, matchId: string, now = new Date()): Promise<AlbumPhotoView[]> {
    await this.allowedProfile(userId, now);
    const { partnerId } = await this.myMatch(userId, matchId);
    const partner = await this.repository.findProfile(partnerId);
    if (isSuspended(partner, now)) return [];
    return (await this.repository.albumOf(partnerId)).map((photo) => ({
      id: photo.id,
      ref: photo.ref,
      width: photo.width,
      height: photo.height,
    }));
  }

  async myPhotos(userId: string): Promise<MyPhotoView[]> {
    return (await this.repository.photosOf(userId)).map((photo) => this.myPhotoView(photo));
  }

  /**
   * Deletes one of my photos. One with nothing against it goes at once with its file; a hidden or
   * rejected one, or one with an open case, is kept for the team (never shown again), until the case
   * is decided and at most 30 days.
   */
  async deletePhoto(userId: string, photoId: string, now = new Date()): Promise<void> {
    const result = await this.photoStore.deletePhoto(userId, photoId, now);
    if (result.kind === 'gone') throw new NotFoundException('Photo not found');
    if (result.kind === 'deleted') await this.dropFiles([result.key]);
  }

  /** A photo's file, for its owner, the team, or someone allowed to see it on a card. */
  async photoFile(viewer: AuthUser, photoId: string, now = new Date()): Promise<PhotoFile> {
    const photo = await this.repository.findPhoto(photoId);
    // One its owner deleted is kept for the team: nobody else sees it, not even the owner.
    if (!photo || (photo.deletedAt && viewer.role !== 'ADMIN')) {
      throw new NotFoundException('Photo not found');
    }
    const isOwner = photo.ownerId === viewer.id;
    if (!isOwner && viewer.role !== 'ADMIN') {
      const profile = await this.repository.findProfile(viewer.id);
      const visible =
        photo.status === 'LIVE' &&
        !!profile &&
        profile.termsVersion === SWIPE_TERMS_VERSION &&
        !isSuspended(profile, now) &&
        !isSuspended(photo.owner.swipeProfile, now) &&
        !(await this.repository.isBlockedEitherWay(viewer.id, photo.ownerId)) &&
        // Someone who reported the viewer is as gone for their photos as for their card.
        !(await this.repository.isHiddenByReport(photo.ownerId, viewer.id)) &&
        // Album photos: matches, or highlighted (Destacada) LIVE album photos on the profile.
        (!photo.inAlbum ||
          photo.highlight ||
          (await this.repository.hasMatch(viewer.id, photo.ownerId)));
      if (!visible) throw new NotFoundException('Photo not found');
    }
    return this.openFile(photo.storageKey);
  }

  private async openFile(key: string): Promise<PhotoFile> {
    const size = await this.storage.size(key);
    if (size === undefined) throw new NotFoundException('Photo not found');
    return { stream: this.storage.read(key), size };
  }

  // ---- Deck, votes and matches -------------------------------------------------------------------

  async deck(userId: string, now = new Date()): Promise<CardView[]> {
    const profile = await this.allowedProfile(userId, now);
    const filter: DeckFilter = {
      seeking: profile.seeking,
      birthYears: birthYearsFor(profile.ageMin, profile.ageMax, now),
      country: profile.sameCountry && profile.country ? profile.country : undefined,
    };
    // Whoever gave me a love comes first.
    const loved = await this.repository.deckPeople(userId, filter, now, DECK_SIZE, true);
    const rest =
      loved.length < DECK_SIZE
        ? await this.repository.deckPeople(userId, filter, now, DECK_SIZE + loved.length, false)
        : [];
    const lovedIds = new Set(loved);
    const people = [...loved, ...rest.filter((id) => !lovedIds.has(id))].slice(0, DECK_SIZE);
    const cards = await this.repository.cardsOf(people);
    const lives = await this.liveService.liveIdsFor(
      userId,
      cards.map((person) => person.id),
      now,
    );
    return cards.map((person) =>
      this.cardView(person, lovedIds.has(person.id), now, lives.get(person.id) ?? null),
    );
  }

  private cardView(
    person: PersonCard,
    lovesYou: boolean,
    now: Date,
    liveId: string | null,
  ): CardView {
    const first = person.photos[0]!;
    return {
      id: first.id,
      ref: first.ref,
      width: first.width,
      height: first.height,
      photos: person.photos.map(({ id, ref, width, height }) => ({ id, ref, width, height })),
      nickname: person.swipeProfile?.nickname ?? '—',
      gender: person.swipeProfile?.gender ?? null,
      interests: knownInterests(person.swipeProfile?.interests),
      bio: person.swipeProfile?.bio ?? null,
      verified: person.adultVerification?.status === 'APPROVED',
      lovesYou,
      // Only for a person who accepted the rules that say it is shown.
      age: showsAgeAndCountry(person.swipeProfile?.termsVersion)
        ? ageFromYear(person.swipeProfile?.birthYear, now)
        : null,
      country: showsAgeAndCountry(person.swipeProfile?.termsVersion)
        ? ((person.swipeProfile?.country as Country | null | undefined) ?? null)
        : null,
      liveId,
    };
  }

  /**
   * A person's page by their name. The viewer's gate comes first and the name is not looked
   * up before it. Every no (no such name, an old or held one, deleted, inactive, suspended, blocked
   * either way, never entered, nothing live to show and no match, reported either way) is one 404
   * with one body, after the same reads; each one is counted against the member's 20 a day, and
   * once they are spent every name is a 429, so neither answer says whether a name exists. Nothing
   * is written about the name or the page that was opened.
   */
  async person(userId: string, username: string, now = new Date()): Promise<PersonView> {
    const viewer = await this.allowedProfile(userId, now);
    // A name that cannot be a username is an unknown name: the same reads, with one nobody has.
    const facts = await this.repository.personFacts(
      userId,
      { username: USERNAME.test(username.toLowerCase()) ? username.toLowerCase() : NO_USERNAME },
      now,
    );
    const shown = personShown(facts, userId, now);
    // The person's Destacados are read whatever the answer (and dropped unless there is a page): a
    // page that is shown and one that is not cost the same reads, as the rule of this route says.
    const flashHighlights = await this.flashHighlightsOf(viewer, facts, now);
    // The Linked profiles row is read the same way: whatever the answer, so that a page that is
    // shown and one that is not cost the same reads (a name nobody has reads with an id nobody has).
    const alsoOn = await this.links.alsoOn(userId, facts.owner?.id ?? NO_OWNER, 'SWIPE', now);
    // And the Live, by the Lives list's rule: the same reads too, live or not (used only for a page
    // that is shown).
    const liveId = await this.liveService.liveIdOf(userId, facts.owner?.id ?? NO_OWNER, now);
    // My own page and a living match's are not a search: they are neither counted nor cut.
    if (shown === 'mine' || shown === 'match') {
      return { ...this.personView(facts, shown, now, liveId), flashHighlights, alsoOn };
    }
    const spent = missesToday(viewer.profileMisses, viewer.profileMissesSince, now);
    if (spent.count >= PROFILE_MISSES_PER_DAY) throw tooManyMisses();
    if (!shown) {
      if (!(await this.repository.countMiss(userId, now, PROFILE_MISSES_PER_DAY))) {
        throw tooManyMisses();
      }
      throw new NotFoundException('Profile not found');
    }
    return { ...this.personView(facts, shown, now, liveId), flashHighlights, alsoOn };
  }

  /**
   * The person's Destacados the viewer may see, as `flashHighlights`: a circle with no
   * Flash the viewer may see is not listed. The page itself is checked by `personShown`. (`highlights`
   * on the page is the pinned photos of the album shelf, "Pinned photo": a different thing.) A name
   * nobody has reads the same with an id nobody has.
   */
  private flashHighlightsOf(viewer: SwipeProfile, facts: PersonFacts, now: Date) {
    return this.highlights.circlesOf(
      circleViewerOf(viewer.userId, viewer, now),
      facts.owner?.id ?? NO_OWNER,
      now,
    );
  }

  private personView(
    facts: PersonFacts,
    shown: PersonShown,
    now: Date,
    liveId: string | null,
  ): Omit<PersonView, 'alsoOn' | 'flashHighlights'> {
    const profile = facts.owner!.profile!;
    const view: Omit<PersonView, 'alsoOn' | 'flashHighlights'> = {
      nickname: profile.nickname!,
      verified: facts.owner!.verified,
      age: showsAgeAndCountry(profile.termsVersion) ? ageFromYear(profile.birthYear, now) : null,
      gender: profile.gender,
      country: showsAgeAndCountry(profile.termsVersion)
        ? ((profile.country as Country | null) ?? null)
        : null,
      interests: knownInterests(profile.interests),
      bio: profile.bio,
      lovesYou: lovesYouOn(facts, shown),
      liveId,
      canVote: canVoteOn(facts, shown, now),
      matchId: shown === 'match' ? facts.matchId : null,
      photos: facts.photos.map(({ id, ref, width, height }) => ({ id, ref, width, height })),
      highlights: (facts.highlights ?? []).map(({ id, ref, width, height }) => ({
        id,
        ref,
        width,
        height,
      })),
    };
    return shown === 'mine' ? { ...view, mine: true } : view;
  }

  /**
   * Blocks a person from their page or card, by the photo on screen or by a match (no account id
   * is ever sent or told). The block itself is the one of the three apps (`AdultSafetyService`:
   * the pair's lock, then the rows), so a vote or a match in flight is ordered by it. 404 for what
   * the caller cannot see, the same as the page; a person the caller already blocked: 204 (a match
   * is gone after the first block, so only a photo can repeat it).
   */
  async blockPerson(userId: string, input: BlockPersonInput, now = new Date()): Promise<void> {
    await this.enteredProfile(userId, now);
    if (input.matchId) {
      // One 404 for both ways in, whatever the match was.
      const { partnerId } = await this.myMatch(userId, input.matchId, true).catch(
        (error: unknown) => {
          throw error instanceof NotFoundException
            ? new NotFoundException('Person not found')
            : error;
        },
      );
      await this.blockOrGone(userId, partnerId);
      return;
    }
    if (input.flashId) {
      await this.blockFromFlash(userId, input.flashId, input.viewerRef);
      return;
    }
    if (input.highlightId) {
      // A Destacado lists nobody and no file is spent, so the block needs no served view: it tells
      // nothing the viewer could not already see (they can see the circle and its author's page).
      const profile = await this.enteredProfile(userId, now);
      const author = await this.highlights.visibleAuthor(
        circleViewerOf(userId, profile, now),
        input.highlightId,
        now,
      );
      if (!author) {
        // Repeating a block is 204 (the block itself hides the Destacado); anything else the caller
        // cannot see is the page's own 404.
        const ownerId = await this.highlights.ownerOf(input.highlightId);
        if (ownerId && ownerId !== userId && (await this.repository.hasBlocked(userId, ownerId))) {
          return;
        }
        throw new NotFoundException('Person not found');
      }
      await this.blockOrGone(userId, author.ownerId, author.nickname);
      return;
    }
    const photo = await this.repository.photoOwner(input.photoId as string);
    if (!photo || photo.ownerId === userId) throw new NotFoundException('Person not found');
    const facts = await this.repository.personFacts(userId, { id: photo.ownerId }, now);
    if (!photo.publicLive || !personShown(facts, userId, now, true)) {
      // Read after the page's facts, so a block that made them say "not visible" is seen here:
      // repeating a block, also at the same moment, is 204.
      if (await this.repository.hasBlocked(userId, photo.ownerId)) return;
      throw new NotFoundException('Person not found');
    }
    await this.blockOrGone(userId, photo.ownerId);
  }

  /**
   * The block from a Flash (it is a safety route and ends what a block ends, whether
   * or not Flash is on): its author, when the file was served to me; or, with `viewerRef`, a person
   * of my own Flash's list, found among every row served (the ones already taken off the list too,
   * so repeating it is 204). The name kept is the one I saw there: the name the person opened it
   * with when they are the viewer, and, when they are the author, the name I saw on them when the
   * file was last served to me (kept in the view row). One 404 for everything else.
   */
  private async blockFromFlash(userId: string, flashId: string, viewerRef?: string): Promise<void> {
    if (viewerRef) {
      const viewer = await this.repository.flashViewerByRef(userId, flashId, viewerRef);
      if (!viewer) throw new NotFoundException('Person not found');
      await this.blockOrGone(userId, viewer.viewerId, viewer.name);
      return;
    }
    const author = await this.repository.flashAuthorServedTo(userId, flashId);
    if (!author) throw new NotFoundException('Person not found');
    // The name the person saw on the author when the file was last served, not the one they have
    // now; a row served before that was kept (null) falls back to the current one.
    await this.blockOrGone(userId, author.authorId, author.name ?? undefined);
  }

  /** The shared block; an account that went meanwhile is the page's own 404, never "Member". */
  private async blockOrGone(
    userId: string,
    otherId: string,
    shownName?: string | null,
  ): Promise<void> {
    try {
      await this.safety.block(userId, otherId, 'SWIPE', shownName);
    } catch (error) {
      throw error instanceof NotFoundException ? new NotFoundException('Person not found') : error;
    }
  }

  /**
   * A like or a pass about the person whose photo is on screen (any of their live public photos
   * addresses them). Liking someone who already liked me makes a match, returned once. A vote that
   * already counted changes nothing (`recorded: false`, no love spent).
   */
  async vote(
    userId: string,
    photoId: string,
    like: boolean,
    superLike = false,
    now = new Date(),
  ): Promise<{ match: { id: string; nickname: string } | null; recorded: boolean }> {
    await this.allowedProfile(userId, now);
    const result = await this.repository.castVote({
      voterId: userId,
      photoId,
      like,
      love: like && superLike,
      now,
      lovesPerDay: SUPER_LIKES_PER_DAY,
    });
    if (result.kind === 'not-allowed') {
      assertAllowedProfile(result.profile, now);
      throw new NotFoundException('Photo not found');
    }
    if (result.kind === 'gone') throw new NotFoundException('Photo not found');
    if (result.kind === 'limit') {
      throw new HttpException(
        `You can give ${SUPER_LIKES_PER_DAY} loves a day: try again tomorrow`,
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    // After the commit: the mail and the push never decide anything.
    if (result.match) {
      void this.notifyUser(result.ownerId, 'match', null, now, {
        actorId: userId,
        data: { matchId: result.match.id },
      });
      return {
        match: { id: result.match.id, nickname: result.ownerNickname ?? '—' },
        recorded: true,
      };
    }
    if (result.tellOwner && !(await this.repository.isBlockedEitherWay(userId, result.ownerId))) {
      void this.notifyUser(result.ownerId, 'loved', null, now, { actorId: userId });
    }
    return { match: null, recorded: result.recorded };
  }

  /** Undoes my last real vote when it is under 10 minutes old and made no match. */
  async undoVote(userId: string, now = new Date()): Promise<{ card: CardView }> {
    await this.allowedProfile(userId, now);
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const vote = await this.repository.lastRealVote(userId);
      if (!vote || now.getTime() - vote.createdAt.getTime() > UNDO_WINDOW_MS) {
        throw new NotFoundException('There is no recent swipe to undo');
      }
      const result = await this.repository.undoVote(userId, vote, now, UNDO_WINDOW_MS);
      if (result.kind === 'changed') continue;
      if (result.kind === 'matched') {
        throw new ConflictException('That swipe made a match: end the match from the chat instead');
      }
      if (result.kind === 'gone') throw new NotFoundException('There is no recent swipe to undo');
      const [card] = await this.repository.cardsOf([vote.ownerId]);
      if (!card) throw new NotFoundException('That person is gone');
      const lives = await this.liveService.liveIdsFor(userId, [vote.ownerId], now);
      return {
        card: this.cardView(
          card,
          await this.repository.lovesPerson(vote.ownerId, userId),
          now,
          lives.get(vote.ownerId) ?? null,
        ),
      };
    }
    throw new NotFoundException('There is no recent swipe to undo');
  }

  /** The person's own figures for the last 7 days and the 7 before. */
  async stats(userId: string, now = new Date()): Promise<SwipeStats> {
    await this.allowedProfile(userId, now);
    const weekAgo = new Date(now.getTime() - 7 * DAY_MS);
    const twoWeeksAgo = new Date(now.getTime() - 14 * DAY_MS);
    const [week, previousWeek] = await Promise.all([
      this.repository.activityBetween(userId, weekAgo, now),
      this.repository.activityBetween(userId, twoWeeksAgo, weekAgo),
    ]);
    return { week, previousWeek };
  }

  async matches(userId: string, now = new Date()): Promise<MatchView[]> {
    await this.allowedProfile(userId, now);
    const blocked = await this.repository.blockedPeople(userId);
    const matches = (await this.repository.matchesOf(userId)).filter(
      (match) => !blocked.has(match.userAId === userId ? match.userBId : match.userAId),
    );
    const partners = matches.map((match) => (match.userAId === userId ? match.userB : match.userA));
    const partnerIds = partners.map((partner) => partner.id);
    const [photos, albums, lives] = await Promise.all([
      this.repository.firstLivePhotos(partnerIds),
      this.repository.albumCounts(partnerIds),
      this.liveService.liveIdsFor(userId, partnerIds, now),
    ]);
    return Promise.all(
      matches.map(async (match, index): Promise<MatchView> => {
        const partner = partners[index]!;
        const readAt = match.userAId === userId ? match.readAAt : match.readBAt;
        const last = match.messages[0];
        return {
          id: match.id,
          partner: {
            nickname: partner.swipeProfile?.nickname ?? '—',
            gender: partner.swipeProfile?.gender ?? null,
            interests: knownInterests(partner.swipeProfile?.interests),
            bio: partner.swipeProfile?.bio ?? null,
            verified: partner.adultVerification?.status === 'APPROVED',
            photoId: photos.get(partner.id) ?? null,
            albumPhotos: albums.get(partner.id) ?? 0,
            liveId: lives.get(partner.id) ?? null,
          },
          lastMessage: last
            ? {
                text: last.text,
                mine: last.senderId === userId,
                at: last.createdAt.toISOString(),
                liveShare: last.liveShare,
              }
            : null,
          unread: await this.repository.countMessagesFrom(match.id, partner.id, readAt),
          safetyUntil:
            match.safetyUntil && match.safetyUntil > now ? match.safetyUntil.toISOString() : null,
          createdAt: match.createdAt.toISOString(),
        };
      }),
    );
  }

  /**
   * A match I am in. A block either way makes it 404 (if one survived, it is as if it did not
   * exist), except where `allowBlocked`: leaving it, blocking again and reporting it, so a person
   * can still end it and hand over what the other wrote.
   */
  private async myMatch(userId: string, matchId: string, allowBlocked = false) {
    const match = await this.repository.findMatch(matchId);
    if (!match || (match.userAId !== userId && match.userBId !== userId)) {
      throw new NotFoundException('Match not found');
    }
    const partnerId = match.userAId === userId ? match.userBId : match.userAId;
    // A block either way ends the match: if one survived, it is as if it did not exist.
    if (!allowBlocked && (await this.repository.isBlockedEitherWay(userId, partnerId))) {
      throw new NotFoundException('Match not found');
    }
    return { match, partnerId };
  }

  /** The chat's messages (after `after`, or the last 100); marks them read. */
  async messages(
    userId: string,
    matchId: string,
    after: string | undefined,
    now = new Date(),
  ): Promise<MessagesPage> {
    const { match } = await this.myMatch(userId, matchId);
    const items = await this.repository.messages(match.id, after ? new Date(after) : undefined);
    await this.repository.markRead(match, userId, now);
    await this.push.readMatch(userId, match.id, now);
    // The cards of the last 100 messages, every time: a page that only asks for what is new still
    // learns that a Live it shows has ended. Without `after` the page is those 100 already.
    const shares = after
      ? await this.repository.recentShares(match.id)
      : items.filter((message) => message.liveShare);
    const cards = await this.cardsOf(userId, shares, now);
    return {
      items: items.map((message) => this.messageView(message, userId)),
      cards,
    };
  }

  private messageView(
    message: {
      id: string;
      senderId: string;
      text: string;
      createdAt: Date;
      flashReply: boolean;
      liveShare: boolean;
    },
    userId: string,
  ): MessageView {
    return {
      id: message.id,
      mine: message.senderId === userId,
      text: message.text,
      createdAt: message.createdAt.toISOString(),
      flashReply: message.flashReply,
      liveShare: message.liveShare,
    };
  }

  /** The cards of these shares for the reader: a share whose Live's row is gone has no read to make. */
  private async cardsOf(
    userId: string,
    shares: readonly { id: string; liveId: string | null }[],
    now: Date,
  ): Promise<MessageCard[]> {
    const liveIds = shares.flatMap((share) => (share.liveId ? [share.liveId] : []));
    const cards = await this.liveService.shareCards(userId, liveIds, now);
    return shares.map((share) => ({
      messageId: share.id,
      ...((share.liveId ? cards.get(share.liveId) : undefined) ?? {
        state: 'unavailable' as const,
      }),
    }));
  }

  /**
   * Sends a message. With `reply` it answers the partner's Flash: the same
   * checks as any message first (the gate, the match and the block: 404 as today, the chat's safety
   * rule: 400), then one 409 `FLASH_UNAVAILABLE` for every other way the Flash can fail the person
   * (it is closed to them, it is not the partner's, it ended, is hidden, held, removed or reported by
   * them, or they never opened it), and then nothing is saved.
   */
  async sendMessage(
    userId: string,
    matchId: string,
    text: string,
    now = new Date(),
    reply?: { flashId: string },
    share?: { liveId: string },
  ): Promise<MessageView> {
    await this.allowedProfile(userId, now);
    const { match, partnerId } = await this.myMatch(userId, matchId);
    // A Live the sender cannot see, was removed from, or that is not on air: one 404, no cause.
    if (share && !(await this.liveService.mayShare(userId, share.liveId, now))) {
      throw new NotFoundException('Live stream not found');
    }
    if (sharesContact(text)) {
      const counts = await this.repository.messageCounts(match.id);
      if (
        (counts.get(userId) ?? 0) < SAFE_CHAT_MESSAGES ||
        (counts.get(partnerId) ?? 0) < SAFE_CHAT_MESSAGES
      ) {
        throw new BadRequestException(
          `For your safety, phone numbers, emails, links and other apps can only be shared once you have both sent ${SAFE_CHAT_MESSAGES} messages`,
        );
      }
    }
    const message = await this.repository.addMessage(
      match,
      userId,
      text,
      now,
      reply && {
        flashId: reply.flashId,
        check: (tx) => this.flashViews.replyVerdict(tx, userId, partnerId, reply.flashId),
      },
      share?.liveId,
    );
    // Gone or blocked since it was opened.
    if (!message) throw new NotFoundException('Match not found');
    if (message === 'LIVE_GONE') throw new NotFoundException('Live stream not found');
    if (message === 'FLASH_UNAVAILABLE') throw flashUnavailable();
    const key = `${match.id}:${partnerId}`;
    // The entry folds per match whatever happens; the push keeps its gap.
    const pushIt = now.getTime() - (this.messagePushedAt.get(key) ?? 0) > MESSAGE_PUSH_GAP_MS;
    if (pushIt) {
      this.messagePushedAt.set(key, now.getTime());
      if (this.messagePushedAt.size > 5000) this.messagePushedAt.clear();
    }
    void this.push.notify(
      partnerId,
      userId,
      'MESSAGE',
      { matchId: match.id },
      { now, push: pushIt },
    );
    return this.messageView(message, userId);
  }

  /** Ends a match: the chat is deleted for both. */
  async unmatch(userId: string, matchId: string): Promise<void> {
    const { match } = await this.myMatch(userId, matchId, true);
    await this.repository.deleteMatch(match);
    // A call exists only on a living match: one that is open on it ends.
    this.adultEvents.tieEnded.next({ app: 'SWIPE', tieId: matchId, by: userId });
  }

  /** Blocks the other person of a match: the match ends and neither sees the other again. */
  async blockMatch(userId: string, matchId: string): Promise<void> {
    const { partnerId } = await this.myMatch(userId, matchId, true);
    // Shared in the three 18+ apps.
    await this.safety.block(userId, partnerId, 'SWIPE');
  }

  // ---- Reports and removal requests --------------------------------------------------------------

  async report(userId: string, input: ReportInput, now = new Date()): Promise<void> {
    await this.enteredProfile(userId, now);
    if (
      (await this.repository.countReportsSince(userId, new Date(now.getTime() - DAY_MS))) >=
      REPORTS_PER_DAY
    ) {
      throw new HttpException('Too many reports today', HttpStatus.TOO_MANY_REQUESTS);
    }

    if (input.flashId) {
      const result = await this.flashMod.reportFlash(
        {
          reporterId: userId,
          flashId: input.flashId,
          reason: input.reason,
          details: input.details || null,
        },
        now,
      );
      if (!result) throw new NotFoundException('Flash not found');
      void this.metrics.record(`flash.reported.${input.reason.toLowerCase()}`, now);
      if (result.hid) {
        // Automatic hide: NO reason given before human review.
        await this.notices.recordNotice(
          {
            userId: result.ownerId,
            kind: 'FLASH_HIDDEN',
            flashRef: result.flashRef,
            reason: null,
            ruleText: 'Swipe rules on Flash content',
            automatic: true,
            facts: `Flash ${result.flashRef} was reported for a possible breach of the rules and hidden until a person reviews it.`,
          },
          { now },
        );
      }
      if (input.block) {
        try {
          await this.safety.block(userId, result.ownerId, 'SWIPE', result.authorName ?? undefined);
        } catch (error) {
          if (!(error instanceof NotFoundException)) throw error;
        }
      }
      const alert = REPORT_ALERTS[input.reason];
      if (alert) this.alert(alert, result.report.id, 'photo');
      return;
    }

    if (input.availabilityId) {
      const result = await this.nowService.reportCard(
        userId,
        {
          availabilityId: input.availabilityId,
          reason: input.reason,
          details: input.details || null,
        },
        now,
      );
      if (!result) throw new NotFoundException('Availability not found');
      if (input.block) {
        try {
          await this.safety.block(userId, result.reportedId, 'SWIPE', result.nickname);
        } catch (error) {
          if (!(error instanceof NotFoundException)) throw error;
        }
      }
      const alert = REPORT_ALERTS[input.reason];
      if (alert) this.alert(alert, result.report.id, 'photo');
      return;
    }

    if (input.liveId) {
      const result = await this.liveService.reportStream(
        userId,
        {
          liveId: input.liveId,
          reason: input.reason,
          details: input.details || null,
          ...(input.commentId ? { commentId: input.commentId } : {}),
        },
        now,
      );
      if (!result) throw new NotFoundException('Live stream not found');
      if (input.block) {
        try {
          await this.safety.block(userId, result.reportedId, 'SWIPE', result.nickname);
        } catch (error) {
          if (!(error instanceof NotFoundException)) throw error;
        }
      }
      if (isLiveAlertReason(input.reason))
        this.alertLive(input.reason, result.reportId, input.commentId ? 'comment' : result.live);
      return;
    }

    let reportedId: string;
    let photoId: string | null = null;
    let hide = false;
    let transcript: {
      from: 'reporter' | 'reported';
      text: string;
      at: string;
      liveShare?: true;
    }[] = [];

    if (input.photoId) {
      const photo = await this.repository.findPhoto(input.photoId);
      if (!photo || photo.ownerId === userId || photo.status === 'REJECTED' || photo.deletedAt) {
        throw new NotFoundException('Photo not found');
      }
      reportedId = photo.ownerId;
      photoId = photo.id;
      hide = HIDE_AT_ONCE.includes(input.reason);
    } else {
      const { match, partnerId } = await this.myMatch(userId, input.matchId as string, true);
      reportedId = partnerId;
      transcript = (await this.repository.lastMessages(match.id, TRANSCRIPT_LINES)).map(
        (message) => ({
          from: message.senderId === userId ? 'reporter' : 'reported',
          text: message.text,
          at: message.createdAt.toISOString(),
          // A shared Live is marked, not left as an empty line.
          ...(message.liveShare ? { liveShare: true as const } : {}),
        }),
      );
      await this.safety.block(userId, partnerId, 'SWIPE');
    }

    const data = {
      reporterId: userId,
      reportedId,
      photoId,
      reason: input.reason,
      details: input.details || null,
      transcript,
      createdAt: now,
    };
    // A card's report also marks the person as reported, and hides the photo when its reason does,
    // all in one transaction under the owner's locks: they never come up again and nothing else of
    // the pair's row moves.
    const report = photoId
      ? await this.photoStore.reportPhoto({ ...data, photoId }, hide)
      : await this.repository.createReport(data);
    if (!report) throw new NotFoundException('Photo not found');
    // After the case exists: the alert never decides anything.
    const alert = REPORT_ALERTS[input.reason];
    if (alert) this.alert(alert, report.id, photoId ? 'photo' : 'chat');
  }

  /** 429 when the person has already made as many reports today as they may. */
  async assertCanReport(userId: string, now = new Date()): Promise<void> {
    if (
      (await this.repository.countReportsSince(userId, new Date(now.getTime() - DAY_MS))) >=
      REPORTS_PER_DAY
    ) {
      throw new HttpException('Too many reports today', HttpStatus.TOO_MANY_REQUESTS);
    }
  }

  /**
   * The report of an answer to a question of the reporter's own Flash: a report about the person who
   * answered, with the snapshot of the question and the answer in `details`. It names no Flash, so
   * the Flash is not hidden by it. With `block` the person is blocked in the three apps, which also
   * clears their answers.
   */
  async reportFromAnswer(
    input: {
      reporterId: string;
      reportedId: string;
      reason: ReportReason;
      details: string;
      block: boolean;
    },
    now = new Date(),
  ): Promise<void> {
    const report = await this.repository.createReport({
      reporterId: input.reporterId,
      reportedId: input.reportedId,
      reason: input.reason,
      details: input.details,
      transcript: [],
      createdAt: now,
    });
    if (input.block) {
      try {
        await this.safety.block(input.reporterId, input.reportedId, 'SWIPE');
      } catch (error) {
        if (!(error instanceof NotFoundException)) throw error;
      }
    }
    const alert = REPORT_ALERTS[input.reason];
    if (alert) this.alert(alert, report.id, 'answer');
  }

  /**
   * The report of a video call (`POST /calls/:id/report`): the match chat's own report, against the
   * other person, with the call's id and facts, and the match's last messages when it still exists.
   * Unlike a chat report it does not block: the person asks for that. The caller only has to be a
   * party of the call.
   */
  async reportFromCall(
    input: {
      reporterId: string;
      reportedId: string;
      matchId: string;
      reason: ReportReason;
      details?: string | undefined;
      callId: string;
      callInfo: Prisma.InputJsonObject;
    },
    now = new Date(),
  ): Promise<void> {
    if (
      (await this.repository.countReportsSince(
        input.reporterId,
        new Date(now.getTime() - DAY_MS),
      )) >= REPORTS_PER_DAY
    ) {
      throw new HttpException('Too many reports today', HttpStatus.TOO_MANY_REQUESTS);
    }
    const match = await this.repository.findMatch(input.matchId);
    const stillTied =
      !!match &&
      [match.userAId, match.userBId].includes(input.reporterId) &&
      [match.userAId, match.userBId].includes(input.reportedId);
    const transcript = stillTied
      ? (await this.repository.lastMessages(input.matchId, TRANSCRIPT_LINES)).map((message) => ({
          from:
            message.senderId === input.reporterId ? ('reporter' as const) : ('reported' as const),
          text: message.text,
          at: message.createdAt.toISOString(),
          ...(message.liveShare ? { liveShare: true as const } : {}),
        }))
      : [];
    const report = await this.repository.createReport({
      reporterId: input.reporterId,
      reportedId: input.reportedId,
      reason: input.reason,
      details: input.details || null,
      transcript,
      callId: input.callId,
      callInfo: input.callInfo,
      createdAt: now,
    });
    const alert = REPORT_ALERTS[input.reason];
    if (alert) this.alert(alert, report.id, 'chat');
  }

  /** A removal request from anyone. A photo or Flash it names by reference is hidden at once. */
  async takedown(input: TakedownInput, now = new Date()): Promise<{ id: string }> {
    // The honeypot: pretend it worked.
    if (input.website) return { id: '00000000-0000-0000-0000-000000000000' };
    const ref = input.photoRef ? normalizeRef(input.photoRef) : '';
    const baseData = {
      email: input.email,
      photoRef: input.photoRef || null,
      reason: input.reason,
      details: input.details,
      locale: toDbLocale(input.locale),
      createdAt: now,
    };

    if (isFlashRef(ref)) {
      const { takedown, flash, hid } = await this.flashMod.createFlashTakedown(baseData, ref, now);
      if (hid && flash) {
        await this.notices.recordNotice(
          {
            userId: flash.ownerId,
            kind: 'FLASH_HIDDEN',
            flashRef: flash.ref,
            reason: null,
            ruleText: 'Swipe rules on Flash content',
            automatic: true,
            facts: `Flash ${flash.ref} was reported via a removal request and hidden until a person reviews it.`,
          },
          { now },
        );
      }
      this.alert('takedown', takedown.id);
      this.sendMail(
        takedownEmail(
          input.email,
          input.locale,
          'received',
          takedown.id,
          null,
          this.config.siteUrl,
        ),
      );
      return { id: takedown.id };
    }

    const photo = ref.length >= 6 ? await this.repository.findPhotoByRef(ref) : null;
    // The request and the hide of its photo (and its copies, for MINOR and NON_CONSENSUAL) are one
    // transaction: closing another request at this moment either sees it or comes first.
    const request = await this.photoStore.createTakedown(baseData, photo);
    this.alert('takedown', request.id);
    this.sendMail(
      takedownEmail(input.email, input.locale, 'received', request.id, null, this.config.siteUrl),
    );
    return { id: request.id };
  }

  /**
   * A report about an ENDED Flash the reporter saw in a Destacado: the caller (the
   * Destacado's service) has already checked that they may see it now. It needs no served view, hides
   * a MINOR or NON_CONSENSUAL one at once, holds its file for any other reason, and may also block its
   * author. 404 when the Flash is no longer kept or no longer reportable.
   */
  async reportEndedFlash(
    userId: string,
    input: { flashId: string; reason: ReportInput['reason']; details?: string; block?: boolean },
    now = new Date(),
  ): Promise<void> {
    if (
      (await this.repository.countReportsSince(userId, new Date(now.getTime() - DAY_MS))) >=
      REPORTS_PER_DAY
    ) {
      throw new HttpException('Too many reports today', HttpStatus.TOO_MANY_REQUESTS);
    }
    const result = await this.flashMod.reportFlash(
      {
        reporterId: userId,
        flashId: input.flashId,
        reason: input.reason,
        details: input.details || null,
      },
      now,
      true,
    );
    if (!result) throw new NotFoundException('Flash not found');
    void this.metrics.record(`flash.reported.${input.reason.toLowerCase()}`, now);
    if (result.hid) {
      await this.notices.recordNotice(
        {
          userId: result.ownerId,
          kind: 'FLASH_HIDDEN',
          flashRef: result.flashRef,
          reason: null,
          ruleText: 'Swipe rules on Flash content',
          automatic: true,
          facts: `Flash ${result.flashRef} was reported for a possible breach of the rules and hidden until a person reviews it.`,
        },
        { now },
      );
    }
    if (input.block) {
      try {
        await this.safety.block(userId, result.ownerId, 'SWIPE');
      } catch (error) {
        if (!(error instanceof NotFoundException)) throw error;
      }
    }
    const alert = REPORT_ALERTS[input.reason];
    if (alert) this.alert(alert, result.report.id, 'photo');
  }

  private alert(
    kind: SwipeAlertKind,
    id: string,
    about: 'photo' | 'chat' | 'answer' = 'photo',
  ): void {
    if (!this.config.teamNotifyTo) return;
    this.sendMail(swipeAlertEmail(this.config.teamNotifyTo, kind, id, this.config, about));
  }

  /** A Live has its own alert: it is no photo, and it may still be on air. */
  private alertLive(reason: LiveAlertReason, id: string, about: LiveAfterReport | 'comment'): void {
    const to = this.config.teamNotifyTo;
    if (!to) return;
    const urls = { site: this.config.siteUrl, admin: this.config.adminUrl };
    // A comment has its own words: the team must not end the Live of somebody nobody reported.
    this.sendMail(
      about === 'comment'
        ? swipeLiveCommentAlertEmail(to, reason, id, urls)
        : swipeLiveAlertEmail(to, reason, id, urls, about),
    );
  }

  private sendMail(message: Parameters<MailService['send']>[0]): void {
    this.mail.send(message).catch((error: unknown) => {
      this.logger.error(`Swipe email not sent: ${String(error)}`);
    });
  }

  // ---- Admin -------------------------------------------------------------------------------------

  async overview(now = new Date()) {
    const overview = await this.repository.overview(now);
    // What the archive and the Destacados of Flashes keep, and whether saving is paused.
    const used = await this.archiveUsage.usedBytes();
    const paused = used >= this.archiveUsage.maxBytes;
    return {
      ...overview,
      archive: { usedBytes: used, maxBytes: this.archiveUsage.maxBytes, paused },
    };
  }

  async photos(status: 'PENDING' | 'LIVE' | 'REJECTED' | 'HIDDEN' = 'LIVE') {
    const photos = await this.repository.photosByStatus(status);
    const counts = await this.repository.reportCounts([...new Set(photos.map((p) => p.ownerId))]);
    return photos.map((photo) => ({
      id: photo.id,
      ref: photo.ref,
      status: photo.status,
      rejectReason: photo.rejectReason,
      width: photo.width,
      height: photo.height,
      inAlbum: photo.inAlbum,
      createdAt: photo.createdAt.toISOString(),
      reviewedAt: photo.reviewedAt?.toISOString() ?? null,
      reviewedBy: photo.reviewedBy,
      // Its owner deleted it and the team keeps it (only the team sees it), and the team's own hide.
      deletedAt: photo.deletedAt?.toISOString() ?? null,
      hiddenByTeam: photo.hiddenByTeam,
      owner: {
        id: photo.owner.id,
        name: photo.owner.name,
        email: photo.owner.email,
        memberSince: photo.owner.createdAt.toISOString(),
        nickname: photo.owner.swipeProfile?.nickname ?? null,
        // The account's verification and its kept photo, to compare uploads with.
        verifiedAt:
          photo.owner.adultVerification?.status === 'APPROVED'
            ? (photo.owner.adultVerification.decidedAt?.toISOString() ?? null)
            : null,
        hasVerificationPhoto: !!photo.owner.adultVerification?.photoKey,
        reports: counts.get(photo.owner.id) ?? 0,
      },
    }));
  }

  private async reviewablePhoto(photoId: string) {
    const photo = await this.repository.findPhoto(photoId);
    if (!photo) throw new NotFoundException('Photo not found');
    return photo;
  }

  async approvePhoto(actor: AuthUser, photoId: string, now = new Date()): Promise<void> {
    const photo = await this.reviewablePhoto(photoId);
    if (photo.deletedAt) throw photoConflict('PHOTO_DELETED', 'Its owner deleted this photo');
    if (photo.status !== 'HIDDEN') {
      throw photoConflict('PHOTO_CHANGED', 'Only hidden photos can be published');
    }
    const result = await this.photoStore.publishPhoto(photo, actor.id, now);
    if (result === 'gone') throw new NotFoundException('Photo not found');
    if (result === 'deleted') throw photoConflict('PHOTO_DELETED', 'Its owner deleted this photo');
    if (result === 'case') {
      throw photoConflict(
        'PHOTO_CASE_OPEN',
        'Decide the reports and removal requests about it first',
      );
    }
    if (result === 'changed') {
      throw photoConflict('PHOTO_CHANGED', 'The photo changed meanwhile: look at it again');
    }
    await this.activity.record(actor, {
      action: 'swipe.photo_approved',
      targetId: photo.id,
      targetLabel: photo.ref,
    });
  }

  /** Rejects or removes a photo for good: its file is deleted, and with `block` its image too. */
  async rejectPhoto(
    actor: AuthUser,
    photoId: string,
    reason: string,
    block: boolean,
    blockReason: ReportReason = 'OTHER',
    now = new Date(),
  ): Promise<void> {
    const photo = await this.reviewablePhoto(photoId);
    const done = await this.photoStore.rejectPhoto(
      photo.id,
      reason,
      block ? blockReason : null,
      actor.id,
      now,
    );
    if (!done) throw new NotFoundException('Photo not found');
    await this.dropFiles(done.storageKeys);
    await this.tellRejected(photo.ownerId, done.rejected, reason, now, done.blockedHash);
    await this.activity.record(actor, {
      action: 'swipe.photo_rejected',
      targetId: photo.id,
      targetLabel: photo.ref,
      details: { reason, blocked: done.blockedHash !== null },
    });
  }

  /** The owner is told why (EU Digital Services Act, statement of reasons), once: when it was this decision that rejected it. */
  private async tellRejected(
    ownerId: string,
    was: boolean,
    reason: string,
    now: Date,
    blockedHash: string | null = null,
  ): Promise<void> {
    if (!was) return;
    try {
      await this.notices.recordNotice(
        {
          userId: ownerId,
          kind: 'PHOTO_REMOVED',
          blockedHash,
          reason,
          ruleText: 'Swipe photo rules',
          automatic: false,
          facts: 'A profile or album photo was removed after human review.',
        },
        { now },
      );
    } catch (error) {
      this.logger.error(`Could not notify owner of photo removal: ${String(error)}`);
    }
  }

  /** Takes a live photo down for now: only the team brings it back (it can be published again). */
  async hidePhoto(actor: AuthUser, photoId: string, now = new Date()): Promise<void> {
    const photo = await this.reviewablePhoto(photoId);
    if (photo.deletedAt) throw photoConflict('PHOTO_DELETED', 'Its owner deleted this photo');
    if (photo.status !== 'LIVE') {
      throw photoConflict('PHOTO_CHANGED', 'Only live photos can be hidden');
    }
    if (!(await this.photoStore.hidePhoto(photo.id, { byId: actor.id, at: now }))) {
      throw photoConflict('PHOTO_CHANGED', 'Only live photos can be hidden');
    }
    await this.activity.record(actor, {
      action: 'swipe.photo_hidden',
      targetId: photo.id,
      targetLabel: photo.ref,
    });
  }

  async reports(status: 'OPEN' | 'DISMISSED' | 'ACTIONED' | 'EXPIRED') {
    const reports = await this.repository.reports(status);
    const people = [...new Set(reports.map((r) => r.reportedId))];
    const reporterIds = [
      ...new Set(reports.map((r) => r.reporterId).filter((id): id is string => id !== null)),
    ];
    const [counts, elsewhere, copies, records] = await Promise.all([
      this.repository.reportCounts(people),
      this.adultAdmin.alsoReported('SWIPE', people),
      this.copiesInCases(
        status === 'OPEN'
          ? reports.filter((r) => hidesCopies(r.reason)).map((r) => r.photo?.id)
          : [],
      ),
      this.flashMod.reporterRecords(reporterIds),
    ]);
    return reports.map((report) => {
      const record = report.reporterId ? records.get(report.reporterId) : undefined;
      return {
        id: report.id,
        about: report.about,
        reason: report.reason,
        details: report.details,
        transcript: report.transcript,
        callId: report.callId,
        callInfo: report.callInfo,
        nowSnapshot: report.nowSnapshot ?? null,
        liveSnapshot: report.liveSnapshot ?? null,
        status: report.status,
        confirmedAt: report.confirmedAt?.toISOString() ?? null,
        authorityNotifiedAt: report.authorityNotifiedAt?.toISOString() ?? null,
        createdAt: report.createdAt.toISOString(),
        reviewedAt: report.reviewedAt?.toISOString() ?? null,
        reviewedBy: report.reviewedBy,
        photo: report.photo,
        flash: report.flash
          ? {
              id: report.flash.id,
              ref: report.flash.ref,
              status: report.flash.status,
              hiddenCause: report.flash.hiddenCause,
              hasFile: report.flash.storageKey !== null,
              expiresAt: report.flash.expiresAt.toISOString(),
              archived: report.flash.archivedAt !== null,
              highlights: report.flash.highlightItems.map((item) => item.highlight),
            }
          : null,
        // Other people's photos of the same image: for the team to look at (MINOR, NON_CONSENSUAL).
        copies: report.photo ? (copies.get(report.photo.id) ?? []) : [],
        reporter: report.reporter
          ? {
              id: report.reporter.id,
              name: report.reporter.name,
              email: report.reporter.email,
              nickname: report.reporter.swipeProfile?.nickname ?? null,
              dismissed: record?.dismissed ?? 0,
              decided: record?.decided ?? 0,
            }
          : null,
        reported: {
          id: report.reported.id,
          name: report.reported.name,
          email: report.reported.email,
          nickname: report.reported.swipeProfile?.nickname ?? null,
          suspended: isSuspended(report.reported.swipeProfile),
          // The kept verification photo, to compare with the reported one (GET .../verifications/:userId/file).
          hasVerificationPhoto: !!report.reported.adultVerification?.photoKey,
          reports: counts.get(report.reported.id) ?? 0,
          alsoReported: elsewhere.get(report.reported.id) ?? (null as AlsoReported | null),
        },
      };
    });
  }

  /** Other people's photos of the same image as these photos, by photo. */
  private copiesInCases(photoIds: (string | undefined)[]) {
    return this.photoStore.copiesByOthers(photoIds.filter((id): id is string => !!id));
  }

  private async openReport(reportId: string) {
    const report = await this.repository.findReport(reportId);
    if (!report || report.status !== 'OPEN') throw new NotFoundException('No open report');
    return report;
  }

  private async dropFlashFile(key: string | null): Promise<void> {
    if (!key) return;
    await this.flashStorage.remove(key).catch((error: unknown) => {
      this.logger.error(`Could not remove Flash file ${key}: ${String(error)}`);
    });
  }

  /** Nothing wrong: a photo or Flash it hid goes back up, unless something else still holds it. */
  async dismissReport(actor: AuthUser, reportId: string, now = new Date()): Promise<void> {
    const report = await this.openReport(reportId);
    if (report.flashId) {
      const done = await this.flashMod.decideFlashReport(
        {
          id: report.id,
          reporterId: report.reporterId,
          reportedId: report.reportedId,
          flashId: report.flashId,
          reason: report.reason,
        },
        { kind: 'dismiss' },
        actor.id,
        now,
      );
      if (!done) throw new NotFoundException('No open report');
      await this.dropFlashFile(done.removeKey);
      if (done.restored && done.ownerId && done.flashRef) {
        await this.notices.recordNotice(
          {
            userId: done.ownerId,
            kind: 'FLASH_RESTORED',
            flashRef: done.flashRef,
            reason: null,
            ruleText: 'Swipe moderation review',
            automatic: false,
            facts: `Flash ${done.flashRef} was restored after human review.`,
          },
          { now },
        );
      }
      if (report.reporterId) {
        await this.notices.notifyDecision(report.reporterId, 'report-decided', {
          reason: 'No action taken after review.',
        });
      }
    } else {
      await this.settle(
        await this.photoStore.decideReport(
          report,
          'DISMISSED',
          {
            kind: 'restore',
            hiding: HIDE_AT_ONCE.includes(report.reason),
            group: hidesCopies(report.reason),
          },
          actor.id,
          now,
        ),
        'No open report',
      );
      if ((report.about === 'NOW' || report.about === 'LIVE') && report.reporterId) {
        await this.notices.notifyDecision(report.reporterId, 'report-decided', {
          reason: 'No action taken after review.',
        });
      }
      // The last open serious report of a Live gone: its recording is no longer held.
      if (report.about === 'LIVE') await this.liveService.afterReportDismissed(report.liveSnapshot);
    }
    const reported = await this.repository.findUser(report.reportedId);
    await this.activity.record(actor, {
      action: 'swipe.report_dismissed',
      targetId: report.reportedId,
      targetLabel: reported?.email ?? report.reportedId,
    });
  }

  /** What a decision left to do after its commit: the files, and the owner's notice. */
  private async settle(
    done: { storageKeys: string[]; rejected: boolean; blockedHash: string | null } | null,
    missing: string,
    notice?: { ownerId: string; reason: string; now: Date },
  ): Promise<void> {
    if (!done) throw new NotFoundException(missing);
    await this.dropFiles(done.storageKeys);
    if (notice) {
      await this.tellRejected(
        notice.ownerId,
        done.rejected,
        notice.reason,
        notice.now,
        done.blockedHash,
      );
    }
  }

  async actOnReport(
    actor: AuthUser,
    reportId: string,
    input: ReportActionInput,
    now = new Date(),
  ): Promise<void> {
    const report = await this.openReport(reportId);
    const reason = `Report: ${report.reason}`;
    // A MINOR or NON_CONSENSUAL photo or Flash is never removed without blocking its image.
    const block = input.blockImage || hidesCopies(report.reason);
    if (report.flashId) {
      const removeFlash = Boolean(input.removeFlash || input.removePhoto);
      const done = await this.flashMod.decideFlashReport(
        {
          id: report.id,
          reporterId: report.reporterId,
          reportedId: report.reportedId,
          flashId: report.flashId,
          reason: report.reason,
        },
        { kind: 'action', removeFlash, blockImage: block },
        actor.id,
        now,
      );
      if (!done) throw new NotFoundException('No open report');
      await this.dropFlashFile(done.removeKey);
      if (done.removed && done.flashRef) {
        void this.metrics.record('flash.removed', now);
        await this.activity.record(actor, {
          action: 'swipe.flash_removed',
          targetId: report.flashId,
          targetLabel: done.flashRef,
          details: { reason, blocked: block },
        });
        if (done.ownerId) {
          await this.notices.recordNotice(
            {
              userId: done.ownerId,
              kind: 'FLASH_REMOVED',
              flashRef: done.flashRef,
              blockedHash: done.blockedHash,
              reason,
              ruleText: 'Swipe rules on prohibited content',
              automatic: false,
              facts: `Flash ${done.flashRef} was removed following a report review.`,
            },
            { now },
          );
        }
      }
      if (report.reporterId) {
        await this.notices.notifyDecision(report.reporterId, 'report-decided', {
          reason: done.removed ? 'Content removed after review.' : 'Action taken after review.',
        });
      }
    } else {
      // Without a removal the photo stays as it is, and a hidden one stays hidden for good (only the
      // team brings it back): a closing never restores it.
      const outcome: CaseOutcome =
        input.removePhoto && report.photo
          ? { kind: 'remove', reason, blockReason: block ? report.reason : null }
          : { kind: 'keep' };
      // The case is closed first: whoever lost a race for it suspends nobody.
      await this.settle(
        await this.photoStore.decideReport(report, 'ACTIONED', outcome, actor.id, now),
        'No open report',
        { ownerId: report.reportedId, reason, now },
      );
      if (outcome.kind === 'remove' && report.photo) {
        await this.activity.record(actor, {
          action: 'swipe.photo_rejected',
          targetId: report.photo.id,
          targetLabel: report.photo.ref,
          details: { reason, blocked: block },
        });
      }
      if ((report.about === 'NOW' || report.about === 'LIVE') && report.reporterId) {
        await this.notices.notifyDecision(report.reporterId, 'report-decided', {
          reason: 'Action taken after review.',
        });
      }
    }
    if (input.suspend) {
      // The report's reason is the category (or the moderator's choice): MINOR, NON_CONSENSUAL
      // and ILLEGAL are shared in the three 18+ apps.
      await this.suspend(
        actor,
        report.reportedId,
        {
          duration: input.suspend,
          reason,
          category: input.category ?? report.reason,
        },
        now,
        report.id,
      );
    }
    const reported = await this.repository.findUser(report.reportedId);
    await this.activity.record(actor, {
      action: 'swipe.report_actioned',
      targetId: report.reportedId,
      targetLabel: reported?.email ?? report.reportedId,
      details: {
        removePhoto: input.removePhoto,
        removeFlash: input.removeFlash,
        suspend: input.suspend,
      },
    });
  }

  async takedowns(status: 'OPEN' | 'REMOVED' | 'CLOSED') {
    const requests = await this.repository.takedowns(status);
    const copies = await this.copiesInCases(
      status === 'OPEN'
        ? requests.filter((r) => hidesCopies(r.reason)).map((r) => r.photo?.id)
        : [],
    );
    return requests.map((request) => ({
      id: request.id,
      email: request.email,
      photoRef: request.photoRef,
      reason: request.reason,
      details: request.details,
      locale: toApiLocale(request.locale),
      status: request.status,
      response: request.response,
      createdAt: request.createdAt.toISOString(),
      reviewedAt: request.reviewedAt?.toISOString() ?? null,
      reviewedBy: request.reviewedBy,
      photo: request.photo
        ? {
            id: request.photo.id,
            ref: request.photo.ref,
            status: request.photo.status,
            owner: {
              id: request.photo.owner.id,
              name: request.photo.owner.name,
              email: request.photo.owner.email,
              nickname: request.photo.owner.swipeProfile?.nickname ?? null,
              hasVerificationPhoto: !!request.photo.owner.adultVerification?.photoKey,
            },
          }
        : null,
      flash: request.flash
        ? {
            id: request.flash.id,
            ref: request.flash.ref,
            status: request.flash.status,
            hiddenCause: request.flash.hiddenCause,
            hasFile: request.flash.storageKey !== null,
            expiresAt: request.flash.expiresAt.toISOString(),
            owner: {
              id: request.flash.owner.id,
              name: request.flash.owner.name,
              email: request.flash.owner.email,
              nickname: request.flash.owner.swipeProfile?.nickname ?? null,
              hasVerificationPhoto: !!request.flash.owner.adultVerification?.photoKey,
            },
          }
        : null,
      copies: request.photo ? (copies.get(request.photo.id) ?? []) : [],
    }));
  }

  async decideTakedown(
    actor: AuthUser,
    takedownId: string,
    input: TakedownDecision,
    now = new Date(),
  ): Promise<void> {
    const request = await this.repository.findTakedown(takedownId);
    if (!request || request.status !== 'OPEN')
      throw new NotFoundException('No open removal request');
    const reason = `Removal request: ${request.reason}`;
    if (request.flashId) {
      const done = await this.flashMod.decideFlashTakedown(
        { id: request.id, flashId: request.flashId, reason: request.reason },
        input.remove,
        input.response || null,
        actor.id,
        now,
      );
      if (!done) throw new NotFoundException('No open removal request');
      await this.dropFlashFile(done.removeKey);
      if (done.removed && done.flashRef) {
        void this.metrics.record('flash.removed', now);
        await this.activity.record(actor, {
          action: 'swipe.flash_removed',
          targetId: request.flashId,
          targetLabel: done.flashRef,
          details: { reason, blocked: true },
        });
        if (done.ownerId) {
          await this.notices.recordNotice(
            {
              userId: done.ownerId,
              kind: 'FLASH_REMOVED',
              flashRef: done.flashRef,
              blockedHash: done.blockedHash,
              reason,
              ruleText: 'Swipe rules on prohibited content',
              automatic: false,
              facts: `Flash ${done.flashRef} was removed following a removal request.`,
            },
            { now },
          );
        }
      } else if (done.restored && done.ownerId && done.flashRef) {
        await this.notices.recordNotice(
          {
            userId: done.ownerId,
            kind: 'FLASH_RESTORED',
            flashRef: done.flashRef,
            reason: null,
            ruleText: 'Swipe moderation review',
            automatic: false,
            facts: `Flash ${done.flashRef} was restored after human review.`,
          },
          { now },
        );
      }
    } else {
      const photo = request.photo;
      // A removal also blocks the image; a request closed with nothing to remove gives the photo back
      // (when nothing else holds it).
      const outcome: CaseOutcome =
        input.remove && photo
          ? { kind: 'remove', reason, blockReason: request.reason }
          : { kind: 'restore', hiding: true, group: hidesCopies(request.reason) };
      await this.settle(
        await this.photoStore.decideTakedown(
          request,
          input.remove ? 'REMOVED' : 'CLOSED',
          input.response || null,
          outcome,
          actor.id,
          now,
        ),
        'No open removal request',
        photo ? { ownerId: photo.ownerId, reason, now } : undefined,
      );
      if (outcome.kind === 'remove' && photo) {
        await this.activity.record(actor, {
          action: 'swipe.photo_rejected',
          targetId: photo.id,
          targetLabel: photo.ref,
          details: { reason, blocked: true },
        });
      }
    }
    await this.activity.record(actor, {
      action: input.remove ? 'swipe.takedown_removed' : 'swipe.takedown_closed',
      targetId: request.id,
      targetLabel: request.photoRef ?? request.id.slice(0, 8),
    });
    this.sendMail(
      takedownEmail(
        request.email,
        toApiLocale(request.locale),
        input.remove ? 'removed' : 'closed',
        request.id,
        input.response || null,
        this.config.siteUrl,
      ),
    );
  }

  /**
   * The team suspends someone, with a category: MINOR, NON_CONSENSUAL and ILLEGAL are shared in
   * the three 18+ apps with the same end; the others stay in Swipe.
   */
  async suspend(
    actor: AuthUser,
    userId: string,
    input: SuspendUserInput & { category: SuspensionCategory },
    now = new Date(),
    reportId: string | null = null,
  ): Promise<void> {
    const profile = await this.repository.findProfile(userId);
    if (!profile) throw new NotFoundException('Not a Swipe member');
    if (isSeriousCategory(input.category)) {
      await this.safety.suspend(
        actor,
        userId,
        {
          category: input.category,
          sourceApp: 'SWIPE',
          reason: input.reason,
          duration: input.duration,
          reportId,
        },
        now,
      );
      // record notice without a second email (adultNoticeEmail already sent).
      await this.notices.recordNotice(
        {
          userId,
          kind: 'SUSPENDED',
          reason: input.reason,
          ruleText: 'Neoqlick 18+ shared safety rules',
          automatic: false,
          facts: `Shared suspension (${input.category}, ${input.duration}).`,
        },
        { skipEmail: true, now },
      );
      return;
    }
    await this.repository.suspendProfile(
      userId,
      {
        suspendedAt: now,
        suspendedUntil: suspensionEnd(input.duration, now),
        suspensionReason: input.reason,
        suspensionCategory: input.category,
      },
      now,
    );
    // Only Swipe: whoever holds something of the person in Swipe's memory (a Live) lets go.
    this.adultEvents.standing.next({ userId, scope: 'SWIPE', cause: 'SUSPENDED' });
    await this.notices.recordNotice(
      {
        userId,
        kind: 'SUSPENDED',
        reason: input.reason,
        ruleText: 'Swipe community rules',
        automatic: false,
        facts: `Swipe suspension (${input.category}, ${input.duration}).`,
      },
      { now },
    );
    const user = await this.repository.findUser(userId);
    await this.activity.record(actor, {
      action: 'swipe.suspended',
      targetId: userId,
      targetLabel: user?.email ?? userId,
      details: { duration: input.duration, reason: input.reason, category: input.category },
    });
  }

  /** Asks, before anything changes, whether lifting the suspension needs a confirmation it lacks. */
  async assertUnsuspendAllowed(userId: string, now = new Date()): Promise<void> {
    const profile = await this.repository.findProfile(userId);
    if (!profile || !isSuspended(profile, now)) return;
    if (await this.safety.isSharedInProfile(userId, profile.suspendedAt, now)) {
      await this.safety.assertLiftAllowed(userId);
    }
  }

  /** Lifts Swipe's suspension; a shared one is lifted in the three apps (with a reason). */
  async unsuspend(
    actor: AuthUser,
    userId: string,
    now = new Date(),
    reason = 'Lifted from Swipe moderation',
  ): Promise<void> {
    const profile = await this.repository.findProfile(userId);
    if (!profile || !isSuspended(profile, now)) throw new NotFoundException('Not suspended');
    if (await this.safety.isSharedInProfile(userId, profile.suspendedAt, now)) {
      await this.safety.lift(actor, userId, reason, now);
      return;
    }
    await this.repository.updateProfile(userId, {
      suspendedAt: null,
      suspendedUntil: null,
      suspensionReason: null,
      suspensionCategory: null,
    });
    // A shared suspension still in force shows again.
    await this.safety.reapply(userId, now, ['SWIPE']);
    const user = await this.repository.findUser(userId);
    await this.activity.record(actor, {
      action: 'swipe.unsuspended',
      targetId: userId,
      targetLabel: user?.email ?? userId,
    });
  }

  async suspensions(now = new Date()) {
    return (await this.repository.suspendedProfiles(now)).map((profile) => ({
      user: profile.user,
      nickname: profile.nickname,
      suspendedAt: profile.suspendedAt?.toISOString() ?? null,
      until: profile.suspendedUntil?.toISOString() ?? null,
      reason: profile.suspensionReason,
    }));
  }
}

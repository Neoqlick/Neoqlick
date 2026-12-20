import { createHash, randomBytes } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { Subject } from 'rxjs';
import type { VideochatProfile } from '../../generated/prisma/client.js';
import { AppConfigService } from '../../config/app-config.service.js';
import { relayIceConfig, type IceConfig, type IceServer } from '../../common/websocket/turn.js';
import { toApiLocale } from '../../common/schemas/common.schemas.js';
import type { AuthUser } from '../../common/types/auth-user.js';
import { AccountProfileService } from '../auth/account-profile.service.js';
import { ActivityService, type ActivityActor } from '../activity/activity.service.js';
import { MailService } from '../mail/mail.service.js';
import { AdultAdminService, type AlsoReported } from '../adult/adult-admin.service.js';
import { AdultSafetyService } from '../adult/adult-safety.service.js';
import { AdultVerificationService } from '../adult/adult-verification.service.js';
import { isSeriousCategory, mostSerious, type SuspensionCategory } from '../adult/adult.rules.js';
import { WindowLimiter, type MatchPrefs } from './matchmaker.js';
import { addDays, madridDay } from './videochat-stats.service.js';
import { appealResolvedEmail, minorReportEmail } from './videochat-emails.js';
import { planSettingsPatch } from './videochat-profile.rules.js';
import { VideochatRepository, type ReportHistory } from './videochat.repository.js';
import {
  suspensionEnd,
  VIDEOCHAT_TERMS_VERSION,
  type OnboardingInput,
  type PublicProfile,
  INTERESTS,
  type Interest,
  type ReportReason,
  type SuspensionDuration,
  type VideochatSettings,
  type VideochatSettingsPatch,
  type VideochatSettingsView,
} from './videochat.schemas.js';
import { NotificationPreferencesRepository } from '../notifications/notification-preferences.repository.js';

/** A ticket opens one WebSocket, once, within this time. */
export const TICKET_TTL_MS = 30_000;
/** Reports from this many different people within a day suspend the account until reviewed. */
export const AUTO_SUSPEND_REPORTERS = 3;
const DAY_MS = 24 * 60 * 60 * 1000;
/** Automatic actions in the activity log. */
const SYSTEM: ActivityActor = { id: null, name: 'Neoqlick' };

/** Suspended right now: a timed suspension that ended no longer counts. */
export function isSuspended(
  profile: Pick<VideochatProfile, 'suspendedAt' | 'suspendedUntil'> | null | undefined,
  now: Date = new Date(),
): boolean {
  if (!profile?.suspendedAt) return false;
  return !profile.suspendedUntil || profile.suspendedUntil > now;
}

function settingsOf(profile: VideochatProfile): VideochatSettingsView {
  return {
    nickname: profile.nickname,
    gender: profile.gender,
    seeking: profile.seeking,
    country: profile.country,
    language: profile.language,
    sameCountryOnly: profile.sameCountryOnly,
    sameLanguageOnly: profile.sameLanguageOnly,
    interests: knownInterests(profile.interests),
  };
}

/** Stored interests still on the list (one removed from it later is dropped). */
function knownInterests(stored: string[] | undefined): Interest[] {
  return (stored ?? []).filter((value): value is Interest =>
    (INTERESTS as readonly string[]).includes(value),
  );
}

export interface VideochatStatus {
  /** 18+ confirmed and the current terms accepted. */
  onboarded: boolean;
  /** Always '': only a page that shows the rules knows their version. */
  termsVersion: string;
  acceptedTermsVersion: string | null;
  suspended: boolean;
  /** While suspended: why, until when (null: until lifted) and the appeal, if any. */
  suspension: {
    reason: string | null;
    until: string | null;
    appeal: {
      status: 'OPEN' | 'ACCEPTED' | 'REJECTED';
      response: string | null;
      createdAt: string;
    } | null;
  } | null;
  /** The platform asks for a verified age, not only a declared one. */
  ageVerificationRequired: boolean;
  /** This person's age was verified for real. */
  ageVerified: boolean;
  /** May use the video chat now: onboarded, not suspended, age verified when required. */
  allowed: boolean;
  /** Public profile and filters; null before onboarding. */
  profile: VideochatSettingsView | null;
  /** VAPID key for Web Push subscriptions; null while notifications are off. */
  pushPublicKey: string | null;
  /** Asked for peak time alerts. */
  peakAlerts: boolean;
  /** The optional photo verification behind the "verified" badge. */
  verification: {
    status: 'NONE' | 'PENDING' | 'APPROVED' | 'REJECTED';
    /** The team's note on the last decision. */
    note: string | null;
  };
}

/** One week of the person's own video chat. */
export interface VideochatWeek {
  chats: number;
  likes: number;
  contacts: number;
}

/** The last 7 days and the 7 before, to compare. */
export interface VideochatStats {
  week: VideochatWeek;
  previousWeek: VideochatWeek;
}

/** A mutual contact, as their contacts see them. */
export interface VideochatContact extends PublicProfile {
  contactId: string;
  /** In the video chat now… */
  online: boolean;
  /** …and in a call. */
  busy: boolean;
  since: string;
}

/** What the gateway needs about a person when their socket signs in. */
export interface Connection {
  allowed: boolean;
  prefs: MatchPrefs | undefined;
  publicProfile: PublicProfile;
}

export type { IceServer };

export interface VideochatTicket {
  ticket: string;
  expiresIn: number;
  iceServers: IceServer[];
  iceTransportPolicy: 'relay' | 'all';
  /** When the TURN credentials stop working (ms since the epoch), on the server's clock. */
  expiresAt: number;
  /** The server's clock (ms): `expiresAt - now` is the time left, whatever the client's clock. */
  now: number;
}

export interface TranscriptLine {
  from: 'reporter' | 'reported';
  text: string;
  at: string;
}

export interface ReportView {
  id: string;
  reason: ReportReason;
  details: string | null;
  transcript: TranscriptLine[];
  status: 'OPEN' | 'DISMISSED' | 'ACTIONED';
  createdAt: string;
  reviewedAt: string | null;
  reviewedBy: { id: string; name: string } | null;
  reporter: { id: string; name: string; email: string };
  reported: {
    id: string;
    name: string;
    email: string;
    /** Set while suspended now. */
    suspendedAt: string | null;
    /** Reports against them in the last 30 days. */
    recentReports: number;
    /** Their moderation history, shown beside the report. */
    history: {
      memberSince: string;
      reports: { open: number; actioned: number; dismissed: number; total: number };
      reporters: number;
      suspensions: number;
      lastSuspension: { reason: string | null; createdAt: string } | null;
    } | null;
  };
}

export interface SuspensionView {
  user: { id: string; name: string; email: string };
  suspendedAt: string;
  until: string | null;
  reason: string | null;
}

export interface AppealView {
  id: string;
  message: string;
  status: 'OPEN' | 'ACCEPTED' | 'REJECTED';
  response: string | null;
  createdAt: string;
  reviewedAt: string | null;
  user: { id: string; name: string; email: string };
  sanction: { reason: string | null; until: string | null; createdAt: string };
}

type Person = { id: string; name: string; email: string };

export interface UserDetailView {
  user: Person & { createdAt: string };
  profile: VideochatSettingsView;
  suspension: { since: string; until: string | null; reason: string | null } | null;
  ageVerified: boolean;
  /** The photo verification behind the "verified" badge. */
  photoVerification: 'NONE' | 'PENDING' | 'APPROVED' | 'REJECTED';
  onboardedAt: string;
  reportsReceived: Array<{
    id: string;
    reason: ReportReason;
    status: string;
    details: string | null;
    createdAt: string;
    reporter: Person;
  }>;
  reportsMade: Array<{
    id: string;
    reason: ReportReason;
    status: string;
    details: string | null;
    createdAt: string;
    reported: Person;
  }>;
  sanctions: Array<{
    id: string;
    kind: 'SUSPENDED' | 'LIFTED';
    reason: string | null;
    until: string | null;
    createdAt: string;
    by: Person | null;
  }>;
  appeals: Array<{
    id: string;
    message: string;
    status: 'OPEN' | 'ACCEPTED' | 'REJECTED';
    response: string | null;
    createdAt: string;
    reviewedAt: string | null;
  }>;
}

const person = (p: Person): Person => ({ id: p.id, name: p.name, email: p.email });

@Injectable()
export class VideochatService {
  private readonly logger = new Logger(VideochatService.name);
  /** SHA-256 of each unused ticket → its user and expiry. */
  private readonly tickets = new Map<string, { userId: string; expiresAt: number }>();
  /** Tickets per account: 10 a minute (stricter than the 30 of the HTTP throttle). */
  private readonly ticketLimits = new Map<string, WindowLimiter>();
  /** Users suspended right now: the gateway disconnects them. */
  readonly suspensions = new Subject<string>();

  constructor(
    private readonly repository: VideochatRepository,
    private readonly config: AppConfigService,
    private readonly mail: MailService,
    private readonly activity: ActivityService,
    private readonly accounts: AccountProfileService,
    private readonly safety: AdultSafetyService,
    private readonly verification: AdultVerificationService,
    private readonly adultAdmin: AdultAdminService,
    private readonly preferences: NotificationPreferencesRepository,
  ) {}

  async status(userId: string, now: Date = new Date()): Promise<VideochatStatus> {
    const profile = await this.repository.findProfile(userId);
    const onboarded = profile?.termsVersion === VIDEOCHAT_TERMS_VERSION;
    // A shared suspension counts even before the person entered.
    const shared = isSuspended(profile, now) ? null : await this.safety.sharedState(userId, now);
    const suspended = isSuspended(profile, now) || !!shared;
    // The account's one verification for the three 18+ apps.
    const verification = await this.verification.view(userId);
    const ageVerificationRequired = this.config.videochatAgeVerificationRequired;
    const ageVerified = Boolean(profile?.ageVerifiedAt);
    let suspension: VideochatStatus['suspension'] = shared
      ? { reason: shared.reason, until: shared.until?.toISOString() ?? null, appeal: null }
      : null;
    if (suspended && profile && !shared) {
      const sanction = await this.repository.latestSuspension(userId);
      suspension = {
        reason: profile.suspensionReason,
        until: profile.suspendedUntil?.toISOString() ?? null,
        appeal: sanction?.appeal
          ? {
              status: sanction.appeal.status,
              response: sanction.appeal.response,
              createdAt: sanction.appeal.createdAt.toISOString(),
            }
          : null,
      };
    }
    return {
      onboarded,
      // Not told: only a page that shows the rules knows their version, so one from before a change
      // (which copied it from here) cannot accept rules it did not show.
      termsVersion: '',
      acceptedTermsVersion: profile?.termsVersion ?? null,
      suspended,
      suspension,
      ageVerificationRequired,
      ageVerified,
      allowed: onboarded && !suspended && (ageVerified || !ageVerificationRequired),
      profile: profile ? settingsOf(profile) : null,
      pushPublicKey: this.config.vapid?.publicKey ?? null,
      peakAlerts: profile?.peakAlerts ?? false,
      verification: { status: verification.status, note: verification.note },
    };
  }

  /** The person's own figures: calls, likes received and new contacts, this week and the last. */
  async stats(userId: string, now: Date = new Date()): Promise<VideochatStats> {
    const today = madridDay(now);
    const weekAgo = new Date(now.getTime() - 7 * DAY_MS);
    const twoWeeksAgo = new Date(now.getTime() - 14 * DAY_MS);
    const [week, previousWeek] = await Promise.all([
      this.repository.activityBetween(userId, weekAgo, now, {
        from: addDays(today, -6),
        to: addDays(today, 1),
      }),
      this.repository.activityBetween(userId, twoWeeksAgo, weekAgo, {
        from: addDays(today, -13),
        to: addDays(today, -6),
      }),
    ]);
    return { week, previousWeek };
  }

  /** Saves the public profile and filters (from the next socket on). */
  async saveSettings(userId: string, input: VideochatSettings): Promise<VideochatSettingsView> {
    const profile = await this.repository.findProfile(userId);
    if (!profile) throw new ConflictException('Confirm your age and accept the rules first');
    // Gender and country belong to the account: they go to it and to every app profile.
    await this.accounts.saveShared(userId, { gender: input.gender, country: input.country });
    const country = input.country === undefined ? profile.country : input.country;
    // The name partners see is the account's username; null hides it.
    const nickname =
      input.nickname === undefined
        ? undefined
        : input.nickname === null
          ? null
          : (await this.accounts.profile(userId)).username;
    const saved = settingsOf(
      await this.repository.saveSettings(userId, {
        nickname,
        seeking: input.seeking,
        language: input.language,
        // Without a country it would never match.
        sameCountryOnly: input.sameCountryOnly && country !== null,
        sameLanguageOnly: input.sameLanguageOnly,
        interests: input.interests,
      }),
    );
    return saved;
  }

  /**
   * `PATCH /videochat/profile`: one section, additive. The rules between fields and the
   * username (for `showName`) are read in the transaction that writes only what changes. The gate
   * is the profile's existence, as `PUT`'s; no field here is a filter of Now.
   */
  async patchSettings(
    userId: string,
    input: VideochatSettingsPatch,
  ): Promise<VideochatSettingsView> {
    const saved = await this.repository.patchSettings(userId, async (row, username) => {
      if (!row) throw new ConflictException('Confirm your age and accept the rules first');
      const plan = planSettingsPatch(row, input, username);
      if ('problem' in plan) throw new BadRequestException({ errors: [plan.problem] });
      if ('noUsername' in plan) throw new ConflictException('Your account has no username yet');
      return plan.data;
    });
    if ('gone' in saved) throw new UnauthorizedException('Account not available');
    // The one old switch is the push choice of PEAK_TIME in the shared centre (the column is
    // written back for a revert).
    if (input.peakAlerts !== undefined) {
      await this.preferences.setPeakAlerts(userId, input.peakAlerts);
    }
    return settingsOf(saved.profile);
  }

  /** A suspended person asks the team to lift it; one appeal per suspension. */
  async appeal(userId: string, message: string, now: Date = new Date()): Promise<void> {
    const profile = await this.repository.findProfile(userId);
    if (!isSuspended(profile, now)) throw new ConflictException('Your access is not suspended');
    const sanction = await this.repository.latestSuspension(userId);
    if (!sanction || sanction.appeal) {
      throw new ConflictException('This suspension was already appealed');
    }
    await this.repository.createAppeal(userId, sanction.id, message);
  }

  async onboard(
    userId: string,
    input: OnboardingInput,
    now: Date = new Date(),
  ): Promise<VideochatStatus> {
    if (input.termsVersion !== VIDEOCHAT_TERMS_VERSION) {
      throw new ConflictException('The rules changed: read and accept the current version');
    }
    // The age and the name come from the account.
    const entry = await this.accounts.forEntry(userId);
    const user = await this.repository.findUser(userId);
    // An email kept after a serious suspension can't enter.
    if (user) await this.safety.checkEntry(user.email, now);
    await this.repository.saveOnboarding(userId, input.termsVersion, now, entry);
    // A shared suspension in force applies here too, from the first visit.
    await this.safety.reapply(userId, now, ['VIDEOCHAT']);
    return this.status(userId);
  }

  /** A single-use ticket for the WebSocket, with the ICE servers for the call. */
  async issueTicket(userId: string, now: number = Date.now()): Promise<VideochatTicket> {
    const status = await this.status(userId);
    if (status.suspended) throw new ForbiddenException('Your video chat access is suspended');
    if (!status.onboarded) throw new ConflictException('Confirm your age and accept the rules');
    if (!status.allowed) throw new ForbiddenException('Your age has to be verified first');
    // Before a ticket is spent: in production there is no video chat without TURN.
    const ice = this.iceConfig(userId, now);
    this.pruneTickets(now);
    let limiter = this.ticketLimits.get(userId);
    if (!limiter) {
      limiter = new WindowLimiter(10, 60_000);
      this.ticketLimits.set(userId, limiter);
    }
    if (!limiter.take(now))
      throw new HttpException('Too many tickets', HttpStatus.TOO_MANY_REQUESTS);
    const ticket = randomBytes(32).toString('base64url');
    this.tickets.set(hash(ticket), { userId, expiresAt: now + TICKET_TTL_MS });
    return {
      ticket,
      expiresIn: TICKET_TTL_MS / 1000,
      iceServers: ice.iceServers,
      iceTransportPolicy: ice.iceTransportPolicy,
      expiresAt: ice.expiresAt,
      now: ice.now,
    };
  }

  /** The ticket's user, once: a used, unknown or expired ticket gives undefined. */
  redeemTicket(ticket: string, now: number = Date.now()): string | undefined {
    const key = hash(ticket);
    const entry = this.tickets.get(key);
    if (!entry) return undefined;
    this.tickets.delete(key);
    return entry.expiresAt > now ? entry.userId : undefined;
  }

  /**
   * The ICE configuration of a call: TURN only, relay only (no STUN). 503 `VIDEOCHAT_UNAVAILABLE`
   * in production without TURN; development and tests without TURN get `'all'`.
   */
  iceConfig(userId: string, now: number = Date.now()): IceConfig {
    const config = relayIceConfig(this.config.turn, userId, this.config.isProduction, now);
    if (!config) {
      throw new ServiceUnavailableException({
        detail: 'Video chat is not available right now',
        code: 'VIDEOCHAT_UNAVAILABLE',
      });
    }
    return config;
  }

  /** Whether the user may connect now, with their filters and what partners see of them. */
  async connection(userId: string): Promise<Connection> {
    const status = await this.status(userId);
    const profile = status.profile;
    return {
      allowed: status.allowed,
      prefs: profile
        ? {
            gender: profile.gender,
            seeking: profile.seeking,
            country: profile.country,
            language: profile.language,
            sameCountryOnly: profile.sameCountryOnly,
            sameLanguageOnly: profile.sameLanguageOnly,
          }
        : undefined,
      publicProfile: {
        nickname: profile?.nickname ?? null,
        gender: profile?.gender ?? null,
        country: profile?.country ?? null,
        language: profile?.language ?? null,
        interests: profile ? knownInterests(profile.interests) : [],
        verified: status.verification.status === 'APPROVED',
      },
    };
  }

  /** Whether the user may connect now. */
  async canConnect(userId: string): Promise<boolean> {
    return (await this.status(userId)).allowed;
  }

  blockedUserIds(userId: string): Promise<string[]> {
    return this.repository.blockedUserIds(userId);
  }

  /** A block from a call: shared in the three 18+ apps. */
  block(blockerId: string, blockedId: string, shownName?: string | null): Promise<void> {
    return this.safety.block(blockerId, blockedId, 'VIDEOCHAT', shownName);
  }

  /** "I like them"; true when they had liked me too (we are contacts now). */
  like(userId: string, otherId: string): Promise<boolean> {
    return this.repository.like(userId, otherId);
  }

  /** Whether two people are contacts (liked each other). */
  areContacts(a: string, b: string): Promise<boolean> {
    return this.repository.isMutual(a, b);
  }

  /** My contacts, newest first, with where they are now (`presence`, from the gateway). */
  async contacts(
    userId: string,
    presence: (contactId: string) => { online: boolean; busy: boolean },
  ): Promise<{ items: VideochatContact[] }> {
    const rows = await this.repository.contacts(userId);
    return {
      items: rows.map((row) => {
        const profile = row.to.videochatProfile;
        return {
          contactId: row.toId,
          nickname: profile?.nickname ?? null,
          gender: profile?.gender ?? null,
          country: profile?.country ?? null,
          language: profile?.language ?? null,
          interests: knownInterests(profile?.interests),
          verified: row.to.adultVerification?.status === 'APPROVED',
          ...presence(row.toId),
          since: row.createdAt.toISOString(),
        };
      }),
    };
  }

  /** Stops being someone's contact (my like goes; theirs stays). */
  removeContact(userId: string, contactId: string): Promise<void> {
    return this.repository.unlike(userId, contactId);
  }

  /** Records a report from a call; suspends the reported account after several of them. */
  async report(input: {
    reporterId: string;
    reportedId: string;
    reason: ReportReason;
    details?: string;
    transcript: TranscriptLine[];
  }): Promise<void> {
    const report = await this.repository.createReport({
      reporterId: input.reporterId,
      reportedId: input.reportedId,
      reason: input.reason,
      details: input.details || null,
      transcript: input.transcript as unknown as object[],
    });
    const now = new Date();
    const reporters = await this.repository.distinctReporters(
      input.reportedId,
      new Date(now.getTime() - DAY_MS),
    );
    // Automatic suspensions last until the team reviews them, and don't replace a current one.
    const profile = await this.repository.findProfile(input.reportedId);
    if (profile && !isSuspended(profile, now)) {
      if (input.reason === 'MINOR') {
        // Explicit content is allowed, so a possible minor can't wait for the team: suspended at
        // once, and the team reviews it first (and lifts it if the report was wrong).
        await this.suspendUser(SYSTEM, {
          userId: input.reportedId,
          reason: 'Automatic: reported as possibly under 18',
          duration: 'permanent',
          reportId: report.id,
          now,
        });
      } else if (reporters >= AUTO_SUSPEND_REPORTERS) {
        await this.suspendUser(SYSTEM, {
          userId: input.reportedId,
          reason: `Automatic: reported by ${reporters} people within 24 hours`,
          duration: 'permanent',
          reportId: report.id,
          now,
        });
      }
    }
    if (input.reason === 'MINOR') {
      // The team looks at these first; the email has no personal data, only the link.
      this.mail
        .send(minorReportEmail(this.config.teamNotifyTo, report.id, this.config.siteUrl))
        .catch((error: unknown) => this.logger.error(`Report alert not sent: ${String(error)}`));
    }
  }

  // --- Admin ---------------------------------------------------------------------------------

  async listReports(status: 'OPEN' | 'DISMISSED' | 'ACTIONED'): Promise<ReportView[]> {
    const reports = await this.repository.listReports(status);
    const people = [...new Set(reports.map((report) => report.reportedId))];
    const [counts, histories, elsewhere] = await Promise.all([
      this.repository.reportCounts(people, new Date(Date.now() - 30 * DAY_MS)),
      this.repository.reportHistories(people),
      this.adultAdmin.alsoReported('VIDEOCHAT', people),
    ]);
    return reports.map((report) => ({
      id: report.id,
      reason: report.reason,
      details: report.details,
      transcript: Array.isArray(report.transcript)
        ? (report.transcript as unknown as TranscriptLine[])
        : [],
      status: report.status,
      createdAt: report.createdAt.toISOString(),
      reviewedAt: report.reviewedAt?.toISOString() ?? null,
      reviewedBy: report.reviewedBy
        ? { id: report.reviewedBy.id, name: report.reviewedBy.name }
        : null,
      reporter: report.reporter,
      reported: {
        id: report.reported.id,
        name: report.reported.name,
        email: report.reported.email,
        suspendedAt: isSuspended(report.reported.videochatProfile)
          ? (report.reported.videochatProfile?.suspendedAt?.toISOString() ?? null)
          : null,
        recentReports: counts.get(report.reportedId) ?? 0,
        history: historyView(histories.get(report.reportedId)),
        alsoReported: elsewhere.get(report.reportedId) ?? (null as AlsoReported | null),
      },
    }));
  }

  /**
   * Dismisses or suspends from several open reports at once. A person is suspended once and all
   * their selected reports close as ACTIONED; reports not found or no longer open are skipped.
   */
  async bulkReports(
    admin: AuthUser,
    ids: string[],
    action: 'dismiss' | 'suspend',
    duration: SuspensionDuration,
    category?: SuspensionCategory,
  ): Promise<{ done: number; skipped: number }> {
    const unique = [...new Set(ids)];
    const reports = (await this.repository.findReports(unique)).filter(
      (report) => report.status === 'OPEN',
    );
    const now = new Date();
    if (action === 'dismiss') {
      for (const report of reports) {
        await this.repository.reviewReport(report.id, 'DISMISSED', admin.id, now);
        await this.activity.record(admin, {
          action: 'videochat.report_dismissed',
          targetId: report.reportedId,
          targetLabel: await this.labelOf(report.reportedId),
          details: { reason: report.reason },
        });
      }
    } else {
      const byPerson = new Map<string, typeof reports>();
      for (const report of reports) {
        byPerson.set(report.reportedId, [...(byPerson.get(report.reportedId) ?? []), report]);
      }
      for (const [userId, theirs] of byPerson) {
        const first = theirs[0]!;
        const reasons = [...new Set(theirs.map((report) => report.reason))].join(', ');
        await this.suspendWithCategory(admin, {
          userId,
          reason: `Report: ${reasons}`,
          duration,
          reportId: first.id,
          category: category ?? mostSerious(theirs.map((report) => report.reason)) ?? first.reason,
          now,
        });
        for (const report of theirs) {
          await this.repository.reviewReport(report.id, 'ACTIONED', admin.id, now);
        }
      }
    }
    return { done: reports.length, skipped: unique.length - reports.length };
  }

  async dismissReport(admin: AuthUser, id: string): Promise<void> {
    const report = await this.findReport(id);
    await this.repository.reviewReport(id, 'DISMISSED', admin.id, new Date());
    await this.activity.record(admin, {
      action: 'videochat.report_dismissed',
      targetId: report.reportedId,
      targetLabel: await this.labelOf(report.reportedId),
      details: { reason: report.reason },
    });
  }

  /** Suspends the reported account and closes the report as acted on. */
  async suspendFromReport(
    admin: AuthUser,
    id: string,
    reason: string | undefined,
    duration: SuspensionDuration,
    category?: SuspensionCategory,
  ): Promise<void> {
    const report = await this.findReport(id);
    const now = new Date();
    // The report's reason is the category (or the moderator's): a serious one is what shares an
    // automatic suspension in the three 18+ apps once the team reviewed it.
    await this.suspendWithCategory(admin, {
      userId: report.reportedId,
      reason: reason ?? `Report: ${report.reason}`,
      duration,
      reportId: report.id,
      category: category ?? report.reason,
      now,
    });
    await this.repository.reviewReport(id, 'ACTIONED', admin.id, now);
  }

  /** The team suspends someone from their page. */
  async suspend(
    admin: AuthUser,
    userId: string,
    reason: string,
    duration: SuspensionDuration,
    category: SuspensionCategory,
  ): Promise<void> {
    if (!(await this.repository.findProfile(userId))) {
      throw new NotFoundException('That account has not joined the video chat');
    }
    await this.suspendWithCategory(admin, {
      userId,
      reason,
      duration,
      reportId: null,
      category,
      now: new Date(),
    });
  }

  /**
   * A suspension by the team: MINOR, NON_CONSENSUAL and ILLEGAL are shared in the three 18+ apps;
   * the other categories stay in the video chat.
   */
  private async suspendWithCategory(
    admin: AuthUser,
    input: {
      userId: string;
      reason: string;
      duration: SuspensionDuration;
      reportId: string | null;
      category: string;
      now: Date;
    },
  ): Promise<void> {
    if (isSeriousCategory(input.category)) {
      await this.safety.suspend(
        admin,
        input.userId,
        {
          category: input.category,
          sourceApp: 'VIDEOCHAT',
          reason: input.reason,
          duration: input.duration,
          reportId: input.reportId,
        },
        input.now,
      );
      return;
    }
    await this.suspendUser(admin, input);
  }

  /** Records that the team checked the person's age by hand (or clears it). */
  async setAgeVerified(admin: AuthUser, userId: string, verified: boolean): Promise<void> {
    if (!(await this.repository.setAgeVerified(userId, verified ? new Date() : null))) {
      throw new NotFoundException('That account has not joined the video chat');
    }
    await this.activity.record(admin, {
      action: verified ? 'videochat.age_verified' : 'videochat.age_unverified',
      targetId: userId,
      targetLabel: await this.labelOf(userId),
    });
  }

  async listSuspensions(): Promise<SuspensionView[]> {
    const profiles = await this.repository.listSuspended(new Date());
    return profiles.map((profile) => ({
      user: profile.user,
      suspendedAt: (profile.suspendedAt as Date).toISOString(),
      until: profile.suspendedUntil?.toISOString() ?? null,
      reason: profile.suspensionReason,
    }));
  }

  async liftSuspension(
    admin: AuthUser,
    userId: string,
    reason: string | null = null,
  ): Promise<void> {
    const profile = await this.repository.findProfile(userId);
    // The shared suspension is lifted in the three apps from here too.
    if (profile && (await this.safety.isSharedInProfile(userId, profile.suspendedAt))) {
      await this.safety.lift(admin, userId, reason ?? 'Lifted from video chat moderation');
      return;
    }
    if (!(await this.repository.unsuspend(userId, admin.id, reason))) {
      throw new NotFoundException('That account is not suspended');
    }
    await this.safety.reapply(userId, new Date(), ['VIDEOCHAT']);
    await this.activity.record(admin, {
      action: 'videochat.unsuspended',
      targetId: userId,
      targetLabel: await this.labelOf(userId),
    });
  }

  async listAppeals(status: 'OPEN' | 'ACCEPTED' | 'REJECTED'): Promise<AppealView[]> {
    const appeals = await this.repository.listAppeals(status);
    return appeals.map((appeal) => ({
      id: appeal.id,
      message: appeal.message,
      status: appeal.status,
      response: appeal.response,
      createdAt: appeal.createdAt.toISOString(),
      reviewedAt: appeal.reviewedAt?.toISOString() ?? null,
      user: appeal.user,
      sanction: {
        reason: appeal.sanction.reason,
        until: appeal.sanction.until?.toISOString() ?? null,
        createdAt: appeal.sanction.createdAt.toISOString(),
      },
    }));
  }

  /** Accepting lifts the suspension; either way the person gets an email. */
  async resolveAppeal(
    admin: AuthUser,
    id: string,
    accepted: boolean,
    response: string | undefined,
  ): Promise<void> {
    const appeal = await this.repository.findAppeal(id);
    if (!appeal) throw new NotFoundException('Appeal not found');
    const now = new Date();
    const status = accepted ? 'ACCEPTED' : 'REJECTED';
    // An appeal of a shared suspension is decided once, for the three apps.
    let shared = false;
    if (accepted) {
      const profile = await this.repository.findProfile(appeal.userId);
      shared =
        !!profile && (await this.safety.isSharedInProfile(appeal.userId, profile.suspendedAt));
      // A reported possible-minor case needs the confirmation this route cannot carry: refuse
      // before the appeal is marked, so it stays open and the lift is made from the Adult route.
      if (shared) await this.safety.assertLiftAllowed(appeal.userId);
    }
    if (!(await this.repository.resolveAppeal(id, status, response ?? null, admin.id, now))) {
      throw new ConflictException('This appeal was already resolved');
    }
    if (accepted) {
      if (shared) {
        await this.safety.lift(admin, appeal.userId, 'Appeal accepted');
      } else {
        await this.repository.unsuspend(appeal.userId, admin.id, 'Appeal accepted');
      }
    }
    await this.activity.record(admin, {
      action: accepted ? 'videochat.appeal_accepted' : 'videochat.appeal_rejected',
      targetId: appeal.userId,
      targetLabel: appeal.user.name || appeal.user.email,
    });
    const locale = toApiLocale(appeal.user.locale);
    this.mail
      .send(
        appealResolvedEmail(
          { to: appeal.user.email, name: appeal.user.name, locale },
          { accepted, response: response ?? null },
          this.config.webappUrl('videochat'),
          this.config.siteUrl,
        ),
      )
      .catch((error: unknown) => this.logger.error(`Appeal email not sent: ${String(error)}`));
  }

  async userDetail(userId: string): Promise<UserDetailView> {
    const user = await this.repository.userDetail(userId);
    const profile = user?.videochatProfile;
    if (!user || !profile)
      throw new NotFoundException('That account has not joined the video chat');
    const verification = await this.verification.view(userId);
    return {
      user: { ...person(user), createdAt: user.createdAt.toISOString() },
      profile: settingsOf(profile),
      suspension: isSuspended(profile)
        ? {
            since: (profile.suspendedAt as Date).toISOString(),
            until: profile.suspendedUntil?.toISOString() ?? null,
            reason: profile.suspensionReason,
          }
        : null,
      ageVerified: Boolean(profile.ageVerifiedAt),
      photoVerification: verification.status,
      onboardedAt: profile.adultConfirmedAt.toISOString(),
      reportsReceived: user.videochatReportsGot.map((report) => ({
        id: report.id,
        reason: report.reason,
        status: report.status,
        details: report.details,
        createdAt: report.createdAt.toISOString(),
        reporter: person(report.reporter),
      })),
      reportsMade: user.videochatReportsMade.map((report) => ({
        id: report.id,
        reason: report.reason,
        status: report.status,
        details: report.details,
        createdAt: report.createdAt.toISOString(),
        reported: person(report.reported),
      })),
      sanctions: user.videochatSanctions.map((sanction) => ({
        id: sanction.id,
        kind: sanction.kind,
        reason: sanction.reason,
        until: sanction.until?.toISOString() ?? null,
        createdAt: sanction.createdAt.toISOString(),
        by: sanction.by ? person(sanction.by) : null,
      })),
      appeals: user.videochatAppeals.map((appeal) => ({
        id: appeal.id,
        message: appeal.message,
        status: appeal.status,
        response: appeal.response,
        createdAt: appeal.createdAt.toISOString(),
        reviewedAt: appeal.reviewedAt?.toISOString() ?? null,
      })),
    };
  }

  private async suspendUser(
    actor: ActivityActor,
    input: {
      userId: string;
      reason: string;
      duration: SuspensionDuration;
      reportId: string | null;
      category?: string | null;
      now: Date;
    },
  ): Promise<void> {
    const until = suspensionEnd(input.duration, input.now);
    await this.repository.suspend({
      userId: input.userId,
      reason: input.reason,
      until,
      now: input.now,
      byId: actor.id,
      reportId: input.reportId,
      category: input.category ?? null,
    });
    this.suspensions.next(input.userId);
    await this.activity.record(actor, {
      action: 'videochat.suspended',
      targetId: input.userId,
      targetLabel: await this.labelOf(input.userId),
      details: { reason: input.reason, until: until?.toISOString() ?? null },
    });
  }

  private async labelOf(userId: string): Promise<string | null> {
    const user = await this.repository.findUser(userId);
    return user ? user.name || user.email : null;
  }

  private async findReport(id: string) {
    const report = await this.repository.findReport(id);
    if (!report) throw new NotFoundException('Report not found');
    return report;
  }

  private pruneTickets(now: number): void {
    for (const [key, entry] of this.tickets) {
      if (entry.expiresAt <= now) this.tickets.delete(key);
    }
    // Limiters of people who haven't asked for a while start again from zero anyway.
    if (this.ticketLimits.size > 10_000) this.ticketLimits.clear();
  }
}

function hash(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

/** The repository's history as the moderation page gets it. */
function historyView(history: ReportHistory | undefined): ReportView['reported']['history'] {
  if (!history) return null;
  const { OPEN: open, ACTIONED: actioned, DISMISSED: dismissed } = history.reports;
  return {
    memberSince: history.memberSince.toISOString(),
    reports: { open, actioned, dismissed, total: open + actioned + dismissed },
    reporters: history.reporters,
    suspensions: history.suspensions,
    lastSuspension: history.lastSuspension
      ? {
          reason: history.lastSuspension.reason,
          createdAt: history.lastSuspension.createdAt.toISOString(),
        }
      : null,
  };
}

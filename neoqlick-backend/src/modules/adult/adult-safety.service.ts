import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { toAccountLocale } from '../../common/schemas/common.schemas.js';
import type { AuthUser } from '../../common/types/auth-user.js';
import { AppConfigService } from '../../config/app-config.service.js';
import type {
  AdultApp,
  AdultSuspension,
  AdultSuspensionCategory,
} from '../../generated/prisma/client.js';
import { ActivityService, type ActivityActor } from '../activity/activity.service.js';
import { CruisingRepository } from '../cruising/cruising.repository.js';
import { MailService, type MailMessage } from '../mail/mail.service.js';
import { SwipeRepository } from '../swipe/swipe.repository.js';
import { VideochatRepository } from '../videochat/videochat.repository.js';
import { suspensionEnd, type SuspensionDuration } from '../videochat/videochat.schemas.js';
import type { AdultAppStore, Db } from './adult-app-store.js';
import { adultNoticeEmail } from './adult-emails.js';
import { AdultEvents } from './adult-events.js';
import { AdultRepository } from './adult.repository.js';
import {
  ADULT_APPS,
  banExpiry,
  blockRef,
  oldRowTellsName,
  emailHash,
  endsLater,
  isActiveSuspension,
  isSeriousCategory,
  keptName,
  nameAtBlock,
} from './adult.rules.js';
import { AdultQuarantineFiles, type DoomedPhoto } from './adult-quarantine.files.js';
import { AdultVerificationService } from './adult-verification.service.js';
import { lockAccounts, lockPair } from './pair-lock.js';
import { NotificationsRepository } from '../notifications/notifications.repository.js';

/** What a refused entry says: neutral, nothing about why. */
export const BANNED_ENTRY_MESSAGE =
  "This account can't use Neoqlick's 18+ apps; contact hello@neoqlick.com";

const HOUR_MS = 60 * 60 * 1000;
/** Automatic actions in the activity log. */
const SYSTEM: ActivityActor = { id: null, name: 'Neoqlick' };

export interface AdultBlockView {
  ref: string;
  /** The name the blocker saw; null: none ("Someone with no visible name"). */
  name: string | null;
  sourceApp: AdultApp | null;
  createdAt: string;
}

export interface SharedSuspensionInput {
  category: AdultSuspensionCategory;
  sourceApp: AdultApp;
  reason: string;
  duration: SuspensionDuration;
  reportId?: string | null;
}

/** A shared suspension as an app's status shows it to the person. */
export interface SharedSuspensionState {
  reason: string;
  until: Date | null;
  createdAt: Date;
}

/**
 * Shared safety of the three 18+ apps: blocks written into the three
 * block tables, MINOR, NON_CONSENSUAL and ILLEGAL suspensions applied in the three
 * with the same end, and no coming back with a new account. The apps' tables are
 * reached through their repositories, in one transaction.
 */
@Injectable()
export class AdultSafetyService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(AdultSafetyService.name);
  private timer: NodeJS.Timeout | undefined;
  readonly stores: Record<AdultApp, AdultAppStore>;

  constructor(
    private readonly repository: AdultRepository,
    private readonly verification: AdultVerificationService,
    private readonly quarantine: AdultQuarantineFiles,
    private readonly events: AdultEvents,
    private readonly activity: ActivityService,
    private readonly mail: MailService,
    private readonly config: AppConfigService,
    cruising: CruisingRepository,
    swipe: SwipeRepository,
    videochat: VideochatRepository,
    private readonly notifications: NotificationsRepository,
  ) {
    this.stores = { CRUISING: cruising, SWIPE: swipe, VIDEOCHAT: videochat };
  }

  onApplicationBootstrap(): void {
    if (this.config.isTest) return;
    this.timer = setInterval(() => void this.cleanup(), HOUR_MS);
    this.timer.unref();
  }

  onApplicationShutdown(): void {
    clearInterval(this.timer);
  }

  /** The hourly cleanup: banned email hashes past their end go. Never throws. */
  async cleanup(now = new Date()): Promise<number> {
    try {
      return await this.repository.deleteExpiredBans(now);
    } catch (error) {
      this.logger.error(`18+ apps cleanup failed: ${String(error)}`);
      return 0;
    }
  }

  // ---- Blocks ---------------------------------------------------------------------

  /**
   * Blocks `blockedId` for `blockerId` in the three apps at once, with each app's side effects, in
   * one transaction; then the video chat ends anything live between them. The block keeps the name
   * its maker saw, the same in the three rows: `shownName` when the caller gives it (null: they
   * saw none, a hidden name for one), otherwise the person's name in `sourceApp`, read under the
   * locks. Nothing is kept of the name in the other apps, so no list tells where else they are.
   */
  async block(
    blockerId: string,
    blockedId: string,
    sourceApp: AdultApp,
    shownName?: string | null,
  ): Promise<void> {
    if (blockerId === blockedId) throw new BadRequestException('You cannot block yourself');
    let gone = false;
    await this.repository.transaction(async (db) => {
      // Excludes whatever creates a tie between the two at this instant.
      await lockPair(db, blockerId, blockedId);
      // The accounts' rows: a username change or a deletion in flight is over before the name is
      // read, and none starts until the block is written (the one lock order).
      if (!(await lockAccounts(db, blockerId, blockedId))) {
        gone = true;
        return;
      }
      // What lives in memory stops making new contact now, not after the commit.
      this.events.blocking.next({ a: blockerId, b: blockedId });
      const seen = nameAtBlock(
        shownName === undefined ? await this.stores[sourceApp].nameIn(db, blockedId) : shownName,
      );
      // A block made again (or one the other person already made) takes nothing off twice.
      const tied = await this.notifications.blockedBetween(db, blockerId, blockedId);
      for (const app of ADULT_APPS) {
        await this.stores[app].applyBlock(db, blockerId, blockedId, sourceApp, seen);
      }
      // The pending notifications between the two go in every app (the counted ones lose what the
      // blocked person added); lifting the block restores nothing.
      await this.notifications.clearBetween(db, blockerId, blockedId, new Date(), !tied);
    });
    // Also when an account is gone: a call or a chat in progress between them still ends.
    this.events.blocked.next({ a: blockerId, b: blockedId, sourceApp });
    if (gone) throw new NotFoundException('Member not found');
  }

  /** Lifts my block of a person in the three apps (one transaction); false when there was none. */
  async unblock(blockerId: string, blockedId: string): Promise<boolean> {
    return this.repository.transaction(async (db) => {
      await lockPair(db, blockerId, blockedId);
      let lifted = false;
      for (const app of ADULT_APPS) {
        lifted = (await this.stores[app].removeBlock(db, blockerId, blockedId)) || lifted;
      }
      return lifted;
    });
  }

  /** The people I blocked, by the person; the earliest row and its app. */
  private async blocksMade(userId: string) {
    const byPerson = new Map<
      string,
      {
        sourceApp: AdultApp | null;
        createdAt: Date;
        /** The name each app's row kept: absent, no row there; null, an older row. */
        namesAtBlock: Map<AdultApp, string | null>;
      }
    >();
    for (const app of ADULT_APPS) {
      for (const row of await this.stores[app].blocksMadeBy(userId)) {
        let seen = byPerson.get(row.blockedId);
        if (!seen) {
          seen = { sourceApp: row.sourceApp, createdAt: row.createdAt, namesAtBlock: new Map() };
          byPerson.set(row.blockedId, seen);
        } else if (row.createdAt < seen.createdAt) {
          seen.sourceApp = row.sourceApp ?? seen.sourceApp;
          seen.createdAt = row.createdAt;
        } else if (!seen.sourceApp && row.sourceApp) {
          seen.sourceApp = row.sourceApp;
        }
        seen.namesAtBlock.set(app, row.nameAtBlock);
      }
    }
    return byPerson;
  }

  /**
   * My blocks in the three apps, newest first, each person named in the asking app by the name
   * its row kept (the one its maker saw; empty: nobody). A row from before shows the current name
   * only where `oldRowTellsName`.
   */
  async blocks(userId: string, app: AdultApp): Promise<{ items: AdultBlockView[] }> {
    const byPerson = await this.blocksMade(userId);
    const mayShow = (row: { sourceApp: AdultApp | null }) => oldRowTellsName(row.sourceApp, app);
    const unnamed = [...byPerson.entries()]
      .filter(([, row]) => (row.namesAtBlock.get(app) ?? null) === null && mayShow(row))
      .map(([blockedId]) => blockedId);
    const current = await this.stores[app].namesOf(unnamed);
    return {
      items: [...byPerson.entries()]
        .toSorted(([, a], [, b]) => b.createdAt.getTime() - a.createdAt.getTime())
        .map(([blockedId, row]) => ({
          ref: blockRef(userId, blockedId),
          name: keptName(row.namesAtBlock.get(app), current.get(blockedId), mayShow(row)),
          sourceApp: row.sourceApp,
          createdAt: row.createdAt.toISOString(),
        })),
    };
  }

  /**
   * Lifts my block of `blockedId` for a name typed in `asking`'s list, only when that app's row
   * kept none and the block was made there (or has no source app): the current name must never
   * try a name against a block that hides it. False: nothing was lifted.
   */
  async unblockByCurrentName(
    userId: string,
    blockedId: string,
    asking: AdultApp,
  ): Promise<boolean> {
    const row = (await this.blocksMade(userId)).get(blockedId);
    if (!row || (row.namesAtBlock.get(asking) ?? null) !== null) return false;
    if (!oldRowTellsName(row.sourceApp, asking)) return false;
    return this.unblock(userId, blockedId);
  }

  /** Lifts one of my blocks by its reference, in the three apps. */
  async unblockRef(userId: string, ref: string): Promise<void> {
    const byPerson = await this.blocksMade(userId);
    const blockedId = [...byPerson.keys()].find((id) => blockRef(userId, id) === ref);
    if (!blockedId || !(await this.unblock(userId, blockedId))) {
      throw new NotFoundException('No such block');
    }
  }

  // ---- Shared suspensions ---------------------------------------------------------

  /** The shared suspension in force for the account, if any. */
  async activeSuspension(userId: string, now = new Date()): Promise<AdultSuspension | null> {
    const suspension = await this.repository.activeSuspension(userId, now);
    return isActiveSuspension(suspension, now) ? suspension : null;
  }

  /** What an app's status shows of a shared suspension. */
  async sharedState(userId: string, now = new Date()): Promise<SharedSuspensionState | null> {
    const suspension = await this.activeSuspension(userId, now);
    return suspension
      ? { reason: suspension.reason, until: suspension.until, createdAt: suspension.createdAt }
      : null;
  }

  /**
   * Writes a shared suspension into an app's profile, unless the profile is under a per-app one
   * that ends later. Inside the caller's transaction.
   */
  private async mirror(
    db: Db,
    app: AdultApp,
    suspension: AdultSuspension,
    now: Date,
  ): Promise<void> {
    const store = this.stores[app];
    const state = await store.suspensionState(db, suspension.userId);
    if (!state) return;
    const current =
      state.suspendedAt && (!state.suspendedUntil || state.suspendedUntil > now)
        ? state.suspendedUntil
        : undefined;
    if (current !== undefined && !endsLater(suspension.until, current)) return;
    await store.setSuspension(db, suspension.userId, {
      at: suspension.createdAt,
      until: suspension.until,
      reason: suspension.reason,
      category: suspension.category,
      byId: suspension.byId,
      reportId: suspension.sourceApp === app ? suspension.reportId : null,
    });
  }

  /**
   * A MINOR, NON_CONSENSUAL or ILLEGAL suspension by the team, in the three apps with the same end:
   * it replaces an active shared one, ends what the person is doing live, withdraws their
   * verification and emails them without naming an app.
   */
  async suspend(
    actor: AuthUser,
    userId: string,
    input: SharedSuspensionInput,
    now = new Date(),
  ): Promise<void> {
    if (!isSeriousCategory(input.category)) {
      throw new BadRequestException('Only MINOR, NON_CONSENSUAL and ILLEGAL are shared');
    }
    const user = await this.repository.findUser(userId);
    if (!user) throw new NotFoundException('Account not found');
    const until = suspensionEnd(input.duration, now);
    await this.repository.transaction(async (db) => {
      // Lock the account row first before touching app profiles/Flashes.
      if (!(await lockAccounts(db, userId, userId))) return;
      const replaced = await this.repository.liftSuspensions(db, userId, now, {
        liftedById: actor.id,
        liftReason: 'Replaced by a new suspension',
      });
      for (const old of replaced) {
        for (const app of ADULT_APPS) {
          await this.stores[app].clearSuspensionAt(db, userId, old.createdAt, actor.id, 'Replaced');
        }
      }
      const suspension = await this.repository.createSuspension(db, {
        userId,
        category: input.category,
        sourceApp: input.sourceApp,
        reportId: input.reportId ?? null,
        reason: input.reason,
        until,
        byId: actor.id,
        createdAt: now,
      });
      for (const app of ADULT_APPS) await this.mirror(db, app, suspension, now);
    });
    this.events.suspended.next(userId);
    this.events.standing.next({ userId, scope: 'ALL', cause: 'SUSPENDED' });
    await this.verification.withdrawSilently(actor, userId, 'Suspended in the 18+ apps', now);
    await this.activity.record(actor, {
      action: 'adult.suspension',
      targetId: userId,
      targetLabel: user.email,
      details: {
        category: input.category,
        sourceApp: input.sourceApp,
        duration: input.duration,
        reason: input.reason,
        reportId: input.reportId ?? null,
      },
    });
    this.send(
      adultNoticeEmail(
        user.email,
        toAccountLocale(user.locale),
        'suspended',
        input.reason,
        this.config.siteUrl,
        until,
      ),
    );
  }

  /**
   * Throws 400 `AUTHORITY_HOLD_CONFIRMATION_REQUIRED` when the person has a possible-minor case
   * that was reported to the authorities: a caller that cannot carry the confirmation (an
   * accepted appeal) asks first, before it changes anything.
   */
  async assertLiftAllowed(userId: string): Promise<void> {
    if (await this.quarantine.hasReportedCase(userId)) {
      throw new BadRequestException({
        detail: 'This case was reported to the authorities: confirm that no authority hold applies',
        code: 'AUTHORITY_HOLD_CONFIRMATION_REQUIRED',
      });
    }
  }

  /**
   * Lifts the active shared suspension in the three apps (with a reason, logged). When the person
   * has a possible-minor case that was reported to the authorities, the admin must confirm that no
   * authority hold applies (`noAuthorityHold`), or nothing changes. Lifting a MINOR suspension
   * deletes the person's quarantined files (unless held for an authority) and unblocks their
   * fingerprints.
   */
  async lift(
    actor: AuthUser,
    userId: string,
    reason: string,
    now = new Date(),
    options: { noAuthorityHold?: boolean } = {},
  ): Promise<void> {
    const hadReportedCase = await this.quarantine.hasReportedCase(userId);
    const noAuthorityHold = options.noAuthorityHold === true;
    if (hadReportedCase && !noAuthorityHold) await this.assertLiftAllowed(userId);
    const user = await this.repository.findUser(userId);
    const entry = {
      action: 'adult.suspension_lifted' as const,
      targetId: userId,
      targetLabel: user?.email ?? userId,
      details: { reason, noAuthorityHold, hadReportedCase },
    };
    // The confirmation that no authority hold applies is written first, fail closed: without
    // the entry nothing is lifted and no file is deleted.
    const confirmed = hadReportedCase && noAuthorityHold;
    if (confirmed) await this.activity.recordRequired(actor, entry);
    const lifted = await this.repository.transaction(async (db) => {
      const active = await this.repository.liftSuspensions(db, userId, now, {
        liftedById: actor.id,
        liftReason: reason,
      });
      for (const suspension of active) {
        for (const app of ADULT_APPS) {
          await this.stores[app].clearSuspensionAt(
            db,
            userId,
            suspension.createdAt,
            actor.id,
            reason,
          );
        }
      }
      return active;
    });
    if (lifted.length === 0) throw new NotFoundException('No shared suspension in force');
    if (lifted.some((suspension) => suspension.category === 'MINOR')) {
      await this.quarantine.releaseAfterLift(actor, userId, now);
    }
    if (!confirmed) await this.activity.record(actor, entry);
  }

  /**
   * After an app's own suspension of the person is lifted (or the person enters an app), the
   * shared one still in force is written back into the profiles that don't show it.
   */
  async reapply(userId: string, now = new Date(), apps: readonly AdultApp[] = ADULT_APPS) {
    const suspension = await this.activeSuspension(userId, now);
    if (!suspension) return;
    await this.repository.transaction(async (db) => {
      if (!(await lockAccounts(db, userId, userId))) return;
      for (const app of apps) await this.mirror(db, app, suspension, now);
    });
  }

  /**
   * Whether lifting an app's suspension of the person lifts the shared one: true when the profile's
   * suspension is the shared one (same start); the caller then lifts it in the three.
   */
  async isSharedInProfile(userId: string, suspendedAt: Date | null, now = new Date()) {
    const suspension = await this.activeSuspension(userId, now);
    return (
      !!suspension && !!suspendedAt && suspension.createdAt.getTime() === suspendedAt.getTime()
    );
  }

  // ---- Entry and deleted accounts -------------------------------------------------

  /** Refuses entering an adult app with an email kept after a serious suspension. */
  async checkEntry(email: string, now = new Date()): Promise<void> {
    if (await this.repository.isBannedHash(emailHash(this.config.adultBanHashKey, email), now)) {
      throw new ForbiddenException(BANNED_ENTRY_MESSAGE);
    }
  }

  /**
   * Returns a transactional callback for `deleteUserRecomputingRatings`: detaches open serious cases and preserves Flash/Now reports inside the deletion's own
   * transaction so a failing cascade rolls them back atomically.
   */
  accountDeletionCallback(userId: string, now = new Date()): (db: Db) => Promise<void> {
    return async (db: Db) => {
      for (const app of ADULT_APPS) {
        await this.stores[app].beforeAccountDeletion?.(db, userId, now);
      }
    };
  }

  /**
   * Before an account is deleted: with a shared suspension in force, only a keyed hash of its email
   * stays, for the suspension's length (2 years when permanent). The verification photo goes.
   */
  async beforeAccountDeletion(
    userId: string,
    email: string,
    now = new Date(),
  ): Promise<DoomedPhoto | null> {
    const suspension = await this.activeSuspension(userId, now);
    if (suspension) {
      await this.repository.createBannedEmail({
        emailHash: emailHash(this.config.adultBanHashKey, email),
        category: suspension.category,
        expiresAt: banExpiry(suspension.until, now),
      });
    }
    // Read now, while the row exists; the file itself is dealt with after the deletion commits.
    const photo = await this.verification.photoToForget(userId);
    // Their calls end now, while the rows exist (the deletion cascades them away).
    await this.events.beforeDeleting(userId);
    return photo;
  }

  /** After an account's deletion committed: whoever holds something of it in memory lets go. */
  async afterAccountDeletion(
    userId: string,
    photo: DoomedPhoto | null = null,
    email = '',
    now = new Date(),
  ): Promise<void> {
    this.events.standing.next({ userId, scope: 'ALL', cause: 'DELETED' });
    // Never throws: a file left behind goes with the orphan sweep (an hour later).
    await this.verification.forgetPhoto(photo, email, now);
  }

  /** The team deletes a hash on an accepted appeal by email (logged, never the address). */
  async deleteBannedEmail(actor: AuthUser, email: string): Promise<void> {
    const count = await this.repository.deleteBannedHash(
      emailHash(this.config.adultBanHashKey, email),
    );
    if (count === 0) throw new NotFoundException('No banned email matches');
    await this.activity.record(actor, {
      action: 'adult.banned_email_deleted',
      targetLabel: 'Banned email',
    });
  }

  // ---- Per-app suspensions to review (migration) ---------------------------------------

  async reviews(now = new Date()) {
    const rows = await this.repository.pendingReviews();
    const items = [];
    for (const row of rows) {
      const entry = await this.stores[row.app].entryOf(row.userId);
      // Lifted or over since it was listed: nothing left to share.
      const active =
        !!entry?.suspendedAt &&
        entry.suspendedAt.getTime() === row.suspendedAt.getTime() &&
        (!entry.suspendedUntil || entry.suspendedUntil > now);
      if (!active) continue;
      items.push({
        app: row.app,
        userId: row.userId,
        name: row.user.name,
        email: row.user.email,
        appName: entry.name,
        reportReason: row.category,
        reason: (await this.stores[row.app].overviewOf(row.userId)).suspension?.reason ?? null,
        suspendedAt: row.suspendedAt.toISOString(),
        until: entry.suspendedUntil?.toISOString() ?? null,
      });
    }
    return { items };
  }

  /** Shares a listed per-app suspension in the three apps, with the same end. */
  async shareReviewed(actor: AuthUser, app: AdultApp, userId: string, now = new Date()) {
    const review = await this.repository.findPendingReview(app, userId);
    const entry = await this.stores[app].entryOf(userId);
    if (!review || !entry?.suspendedAt) throw new NotFoundException('Nothing to review');
    const until = entry.suspendedUntil;
    if (until && until <= now) throw new NotFoundException('That suspension is over');
    const overview = await this.stores[app].overviewOf(userId);
    await this.suspendUntil(actor, userId, {
      category: review.category,
      sourceApp: app,
      reason: overview.suspension?.reason ?? `Report: ${review.category}`,
      reportId: review.reportId,
      until,
      now,
    });
    await this.repository.closeReview(app, userId, 'SHARED', actor.id, now);
  }

  /** Leaves a listed per-app suspension as it is. */
  async keepReviewed(actor: AuthUser, app: AdultApp, userId: string, now = new Date()) {
    const review = await this.repository.findPendingReview(app, userId);
    if (!review) throw new NotFoundException('Nothing to review');
    await this.repository.closeReview(app, userId, 'KEPT', actor.id, now);
    await this.activity.record(actor, {
      action: 'adult.suspension_kept',
      targetId: userId,
      details: { app, category: review.category },
    });
  }

  /** A shared suspension with a given end (the reviewed per-app one's), like `suspend`. */
  private async suspendUntil(
    actor: AuthUser,
    userId: string,
    input: {
      category: AdultSuspensionCategory;
      sourceApp: AdultApp;
      reason: string;
      reportId: string | null;
      until: Date | null;
      now: Date;
    },
  ): Promise<void> {
    const user = await this.repository.findUser(userId);
    if (!user) throw new NotFoundException('Account not found');
    const { now } = input;
    await this.repository.transaction(async (db) => {
      if (!(await lockAccounts(db, userId, userId))) return;
      const suspension = await this.repository.createSuspension(db, {
        userId,
        category: input.category,
        sourceApp: input.sourceApp,
        reportId: input.reportId,
        reason: input.reason,
        until: input.until,
        byId: actor.id,
        createdAt: now,
      });
      for (const app of ADULT_APPS) await this.mirror(db, app, suspension, now);
    });
    this.events.suspended.next(userId);
    this.events.standing.next({ userId, scope: 'ALL', cause: 'SUSPENDED' });
    await this.verification.withdrawSilently(actor, userId, 'Suspended in the 18+ apps', now);
    await this.activity.record(actor, {
      action: 'adult.suspension',
      targetId: userId,
      targetLabel: user.email,
      details: {
        category: input.category,
        sourceApp: input.sourceApp,
        until: input.until?.toISOString() ?? null,
        reason: input.reason,
        reviewed: true,
      },
    });
    this.send(
      adultNoticeEmail(
        user.email,
        toAccountLocale(user.locale),
        'suspended',
        input.reason,
        this.config.siteUrl,
        input.until,
      ),
    );
  }

  /** For the activity log of automatic actions. */
  get system(): ActivityActor {
    return SYSTEM;
  }

  private send(message: MailMessage): void {
    this.mail
      .send(message)
      .catch((error: unknown) => this.logger.error(`18+ apps email not sent: ${String(error)}`));
  }
}

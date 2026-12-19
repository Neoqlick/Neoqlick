import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import type { AuthUser } from '../../common/types/auth-user.js';
import { AppConfigService } from '../../config/app-config.service.js';
import type { AdultApp, AdultQuarantine } from '../../generated/prisma/client.js';
import { ActivityService } from '../activity/activity.service.js';
import { CruisingRepository } from '../cruising/cruising.repository.js';
import { dHash } from '../swipe/swipe-image.js';
import { SwipeRepository } from '../swipe/swipe.repository.js';
import { VideochatRepository } from '../videochat/videochat.repository.js';
import type { AdultAppStore } from './adult-app-store.js';
import { AdultEvents } from './adult-events.js';
import { QUARANTINE_MS } from './adult-photo.rules.js';
import { AdultQuarantineFiles } from './adult-quarantine.files.js';
import { AdultQuarantineRepository } from './adult-quarantine.repository.js';
import { AdultSafetyService } from './adult-safety.service.js';
import { AdultRepository } from './adult.repository.js';
import { banExpiry } from './adult.rules.js';
import {
  AdultHoldStorage,
  AdultQuarantineStorage,
  AdultVerificationStorage,
} from './adult.storage.js';

const HOUR_MS = 60 * 60 * 1000;
/** The first run of the jobs, a few minutes after boot (every deploy restarts the timers). */
export const JOBS_FIRST_MS = 3 * 60_000;
export const JOBS_EVERY_MS = HOUR_MS;
/** The reason the person is told: neutral, nothing about the quarantine or the authorities. */
const MINOR_REASON =
  'The team could not confirm that the person in your verification photo is an adult.';

/** A case as the panel lists it: metadata only, never the file. */
export interface QuarantineItem {
  id: string;
  state: AdultQuarantine['state'];
  userId: string;
  sourceApp: AdultApp | null;
  createdAt: string;
  deleteAfter: string;
  suspendedAt: string | null;
  reportedAt: string | null;
  authorityRef: string | null;
  holdUntil: string | null;
  /** Not finished: still moving, or quarantined and the suspension did not start. */
  unfinished: boolean;
}

/**
 * A possible minor: the photo is not deleted but set apart where nobody can open it, kept 90 days
 * for the authorities (the team reports it itself), its image blocked in the apps and the account
 * suspended for good. Every step is idempotent, is written to the log first (a failed write stops
 * before that step) and can be repeated by the same admin or another. Also the admin's actions on
 * the quarantine and the two jobs that delete the held and quarantined files.
 */
@Injectable()
export class AdultQuarantineService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(AdultQuarantineService.name);
  private timers: NodeJS.Timeout[] = [];
  private readonly stores: AdultAppStore[];

  constructor(
    private readonly rows: AdultQuarantineRepository,
    private readonly repository: AdultRepository,
    private readonly files: AdultQuarantineFiles,
    private readonly safety: AdultSafetyService,
    private readonly events: AdultEvents,
    private readonly activity: ActivityService,
    private readonly config: AppConfigService,
    private readonly verificationStorage: AdultVerificationStorage,
    private readonly holdStorage: AdultHoldStorage,
    private readonly quarantineStorage: AdultQuarantineStorage,
    cruising: CruisingRepository,
    swipe: SwipeRepository,
    videochat: VideochatRepository,
  ) {
    this.stores = [cruising, swipe, videochat];
  }

  onApplicationBootstrap(): void {
    if (this.config.isTest) return;
    this.scheduleJobs();
  }

  /**
   * Expired holds and expired quarantine files, both hourly (`due()` filters by `deleteAfter`), the
   * first run a few minutes after boot: a daily timer that every deploy resets might never fire.
   */
  scheduleJobs(): void {
    const run = () => {
      void this.files.deleteExpiredHolds();
      void this.files.deleteExpiredQuarantine();
    };
    this.timers.push(
      setTimeout(() => {
        run();
        this.timers.push(setInterval(run, JOBS_EVERY_MS).unref());
      }, JOBS_FIRST_MS).unref(),
    );
  }

  onApplicationShutdown(): void {
    for (const timer of this.timers) {
      clearTimeout(timer);
      clearInterval(timer);
    }
  }

  private step(actor: AuthUser, userId: string, step: string, extra: Record<string, unknown> = {}) {
    return this.activity.recordRequired(actor, {
      action: 'adult.verification_minor',
      targetId: userId,
      details: { step, ...extra },
    });
  }

  /**
   * "Possible minor" on the person's waiting or approved photo, on a held photo, or finishing an
   * unfinished case. 404 when there is nothing of the sort; 204 (nothing to do) when it is done.
   */
  async possibleMinor(actor: AuthUser, userId: string, now = new Date()): Promise<void> {
    const verification = await this.repository.findVerification(userId);
    const rows = await this.rows.forUser(userId);
    const fresh =
      verification?.photoKey && ['PENDING', 'APPROVED'].includes(verification.status)
        ? verification
        : null;
    // A waiting or approved photo first (its row, if a run already started it); else what is
    // unfinished (moving), else a held photo.
    const row = fresh
      ? rows.find((one) => one.fileKey === fresh.photoKey)
      : (rows.find((one) => one.state === 'MOVING') ??
        rows.find((one) => one.state === 'DECISION_HOLD'));
    if (!fresh && !row) {
      const open = rows.find((one) => one.state === 'QUARANTINED' && !one.suspendedAt);
      if (open) return this.finish(actor, userId, open, now);
      if (rows.some((one) => one.state === 'QUARANTINED')) return;
      throw new NotFoundException('No verification photo to set apart');
    }
    const key = fresh?.photoKey ?? row?.fileKey;
    if (!key) throw new NotFoundException('No verification photo to set apart');
    const sourceApp = fresh?.sourceApp ?? row?.sourceApp ?? null;
    let hash = fresh?.photoHash ?? row?.photoHash ?? null;

    // 1. The fingerprint, when the row has none (a paper photo).
    if (!hash) {
      await this.step(actor, userId, 'hash');
      const file =
        (await this.verificationStorage.readAll(key)) ?? (await this.holdStorage.readAll(key));
      if (file) hash = await dHash(file);
    }
    // 2. Blocked in both tables.
    if (hash) {
      await this.step(actor, userId, 'block');
      for (const store of this.stores) await store.blockImageHash(hash, 'MINOR');
    }
    // 3. The quarantine row first, then the rename.
    await this.step(actor, userId, 'quarantine');
    let current = row ?? null;
    if (!current) {
      const created = await this.rows.create({
        state: 'MOVING',
        fileKey: key,
        photoHash: hash,
        userId,
        sourceApp,
        decidedById: actor.id,
        createdAt: now,
        deleteAfter: new Date(now.getTime() + QUARANTINE_MS),
      });
      current = created ?? (await this.rows.findByKey(key));
    }
    if (current?.state === 'DECISION_HOLD') {
      const converted = await this.rows.convertHold(
        current.id,
        now,
        new Date(now.getTime() + QUARANTINE_MS),
        actor.id,
      );
      current = await this.rows.findById(current.id);
      // The job claimed the row first: the hold expired and the file is gone.
      if (!converted && (!current || current.state === 'DECISION_HOLD')) {
        throw new ConflictException('The hold expired: the photo was deleted');
      }
    }
    if (!current) throw new ConflictException('The hold expired: the photo was deleted');
    if (current.state === 'MOVING') {
      let where = await this.quarantineStorage.take(this.verificationStorage, key);
      if (where === 'gone') where = await this.quarantineStorage.take(this.holdStorage, key);
      if (where === 'gone') await this.step(actor, userId, 'file gone');
      await this.rows.markQuarantined(current.id);
    }
    // 4. Off the verification row, compare-and-set.
    await this.step(actor, userId, 'detach');
    if (await this.repository.detachPhotoIf(userId, key, now)) {
      this.events.verification.next({ userId, status: 'WITHDRAWN' });
    }
    // 5. The permanent shared suspension.
    await this.finish(actor, userId, current, now);
  }

  /** Step 5: the suspension, started by the one writer that claims it. */
  private async finish(
    actor: AuthUser,
    userId: string,
    row: AdultQuarantine,
    now: Date,
  ): Promise<void> {
    if (!(await this.rows.claimSuspension(row.id, now))) return;
    try {
      await this.step(actor, userId, 'suspend');
      const user = await this.repository.findUser(userId);
      if (user) {
        const active = await this.safety.activeSuspension(userId, now);
        if (active?.category !== 'MINOR') {
          await this.safety.suspend(actor, userId, {
            category: 'MINOR',
            sourceApp: row.sourceApp ?? 'SWIPE',
            reason: MINOR_REASON,
            duration: 'permanent',
          });
        }
      } else if (row.emailHash) {
        // The account is gone: only the keyed hash of its email can keep it from coming back.
        await this.repository.createBannedEmail({
          emailHash: row.emailHash,
          category: 'MINOR',
          expiresAt: banExpiry(null, now),
        });
      }
    } catch (error) {
      await this.rows.releaseSuspension(row.id);
      throw error;
    }
  }

  /** The cases for the panel: metadata only. */
  async list(): Promise<{ items: QuarantineItem[] }> {
    const rows = await this.rows.list();
    return {
      items: rows.map((row) => ({
        id: row.id,
        state: row.state,
        userId: row.userId,
        sourceApp: row.sourceApp,
        createdAt: row.createdAt.toISOString(),
        deleteAfter: row.deleteAfter.toISOString(),
        suspendedAt: row.suspendedAt?.toISOString() ?? null,
        reportedAt: row.reportedAt?.toISOString() ?? null,
        authorityRef: row.authorityRef,
        holdUntil: row.holdUntil?.toISOString() ?? null,
        unfinished:
          row.state === 'MOVING' || (row.state === 'QUARANTINED' && row.suspendedAt === null),
      })),
    };
  }

  /** The team records that the case was reported to the authorities. */
  async report(actor: AuthUser, id: string, authorityRef: string, now = new Date()): Promise<void> {
    const row = await this.rows.findById(id);
    if (row?.state !== 'QUARANTINED') throw new NotFoundException('No quarantined case');
    await this.activity.recordRequired(actor, {
      action: 'adult.quarantine_reported',
      targetId: row.userId,
      targetLabel: id,
      details: { authorityRef },
    });
    if (!(await this.rows.setReport(id, authorityRef, now))) {
      throw new NotFoundException('No quarantined case');
    }
  }

  /** The team keeps the file longer, for an authority. */
  async hold(
    actor: AuthUser,
    id: string,
    holdUntil: Date,
    note: string,
    now = new Date(),
  ): Promise<void> {
    if (holdUntil <= now) throw new ConflictException('The date must be in the future');
    const row = await this.rows.findById(id);
    if (row?.state !== 'QUARANTINED') throw new NotFoundException('No quarantined case');
    await this.activity.recordRequired(actor, {
      action: 'adult.quarantine_held',
      targetId: row.userId,
      targetLabel: id,
      details: { holdUntil: holdUntil.toISOString(), note },
    });
    if (!(await this.rows.setHold(id, holdUntil))) {
      throw new NotFoundException('No quarantined case');
    }
  }
}

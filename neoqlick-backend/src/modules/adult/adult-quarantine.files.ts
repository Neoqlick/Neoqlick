import { Injectable, Logger } from '@nestjs/common';
import type { AdultApp, AdultQuarantine } from '../../generated/prisma/client.js';
import { ActivityService, type ActivityActor } from '../activity/activity.service.js';
import { CruisingRepository } from '../cruising/cruising.repository.js';
import { SwipeRepository } from '../swipe/swipe.repository.js';
import { VideochatRepository } from '../videochat/videochat.repository.js';
import type { AdultAppStore } from './adult-app-store.js';
import { HOLD_MS } from './adult-photo.rules.js';
import { AdultQuarantineRepository } from './adult-quarantine.repository.js';
import {
  AdultHoldStorage,
  AdultQuarantineStorage,
  AdultVerificationStorage,
} from './adult.storage.js';

/** Automatic deletions in the activity log. */
const SYSTEM: ActivityActor = { id: null, name: 'Neoqlick' };

/** What a photo that goes away needs to say about itself. */
export interface DoomedPhoto {
  userId: string;
  photoKey: string | null;
  photoHash: string | null;
  openedAt: Date | null;
  sourceApp: AdultApp | null;
}

/**
 * What happens to a verification file that is not kept as a verification any more: deleted at
 * once when nobody opened it, held for 24 hours (never served) when a team member had, and the
 * deletions of the held and quarantined files, each logged first. Shared by the verification
 * service, the safety service and the quarantine service, so it depends on none of them.
 */
@Injectable()
export class AdultQuarantineFiles {
  private readonly logger = new Logger(AdultQuarantineFiles.name);
  private readonly stores: AdultAppStore[];
  private running = { hold: false, quarantine: false };

  constructor(
    private readonly repository: AdultQuarantineRepository,
    private readonly verificationStorage: AdultVerificationStorage,
    private readonly holdStorage: AdultHoldStorage,
    private readonly quarantineStorage: AdultQuarantineStorage,
    private readonly activity: ActivityService,
    cruising: CruisingRepository,
    swipe: SwipeRepository,
    videochat: VideochatRepository,
  ) {
    this.stores = [cruising, swipe, videochat];
  }

  /**
   * The photo of a row that goes away (withdrawn by the person, deleted account). A photo nobody
   * opened is deleted at once; one that was opened is held 24 hours so a team member who saw it can
   * still decide. A key already quarantined or moving (a possible minor in progress) is left alone.
   * Never throws: a failure leaves the file where it was, and the orphan sweep deletes it.
   */
  async release(photo: DoomedPhoto, now: Date, emailHash: string | null = null): Promise<void> {
    const key = photo.photoKey;
    if (!key) return;
    try {
      if (await this.repository.findByKey(key)) return;
      if (!photo.openedAt) {
        await this.verificationStorage.remove(key);
        return;
      }
      const created = await this.repository.create({
        state: 'DECISION_HOLD',
        fileKey: key,
        photoHash: photo.photoHash,
        userId: photo.userId,
        emailHash,
        sourceApp: photo.sourceApp,
        createdAt: now,
        deleteAfter: new Date(now.getTime() + HOLD_MS),
      });
      // A unique conflict: the file is already quarantined or moving. Nothing changes.
      if (!created) return;
      await this.holdStorage.take(this.verificationStorage, key);
    } catch (error) {
      this.logger.error(`18+ apps verification photo not held: ${String(error)}`);
    }
  }

  /** Deletes a file at once (a team decision), unless a possible minor has taken it. */
  async discard(key: string | null | undefined): Promise<void> {
    if (!key) return;
    if (await this.repository.findByKey(key)) return;
    await this.verificationStorage.remove(key);
  }

  private storageOf(row: AdultQuarantine) {
    return row.state === 'DECISION_HOLD' ? this.holdStorage : this.quarantineStorage;
  }

  /**
   * Deletes the file of a held or quarantined row: the log entry first (a failed write skips the
   * row), then the conditional claim and the removal in one transaction.
   */
  private async deleteRow(
    actor: ActivityActor,
    row: AdultQuarantine,
    why: string,
  ): Promise<boolean> {
    try {
      await this.activity.recordRequired(actor, {
        action: 'adult.quarantine_deleted',
        targetId: row.userId,
        targetLabel: row.fileKey,
        details: { id: row.id, state: row.state, why },
      });
    } catch (error) {
      this.logger.error(`18+ apps quarantine deletion skipped: ${String(error)}`);
      return false;
    }
    try {
      return await this.repository.claimAndDelete(row.id, row.state, () =>
        this.storageOf(row).remove(row.fileKey),
      );
    } catch (error) {
      this.logger.error(`18+ apps quarantine file not deleted: ${String(error)}`);
      return false;
    }
  }

  /** The hourly job: held photos whose 24 hours are over. Only DECISION_HOLD; never MOVING. */
  async deleteExpiredHolds(now = new Date()): Promise<number> {
    return this.sweep('hold', 'DECISION_HOLD', 'hold expired', now);
  }

  /** The hourly job: quarantined files past their 90 days (and past any hold). Only QUARANTINED. */
  async deleteExpiredQuarantine(now = new Date()): Promise<number> {
    return this.sweep('quarantine', 'QUARANTINED', 'term over', now);
  }

  private async sweep(
    lock: 'hold' | 'quarantine',
    state: 'DECISION_HOLD' | 'QUARANTINED',
    why: string,
    now: Date,
  ): Promise<number> {
    if (this.running[lock]) return 0;
    this.running[lock] = true;
    try {
      let deleted = 0;
      for (const row of await this.repository.due(state, now)) {
        if (await this.deleteRow(SYSTEM, row, why)) deleted += 1;
      }
      return deleted;
    } catch (error) {
      this.logger.error(`18+ apps ${lock} cleanup failed: ${String(error)}`);
      return 0;
    } finally {
      this.running[lock] = false;
    }
  }

  /** Whether the person has a quarantined case that was reported to the authorities. */
  async hasReportedCase(userId: string): Promise<boolean> {
    return (await this.repository.forUser(userId)).some(
      (row) => row.state === 'QUARANTINED' && row.reportedAt !== null,
    );
  }

  /**
   * A shared MINOR suspension was lifted: the person's quarantined files are deleted at once
   * (unless the team put one on hold for an authority) and their fingerprints are unblocked in
   * both tables.
   */
  async releaseAfterLift(actor: ActivityActor, userId: string, now: Date): Promise<void> {
    for (const row of await this.repository.forUser(userId)) {
      if (row.state !== 'QUARANTINED') continue;
      if (!row.holdUntil || row.holdUntil <= now)
        await this.deleteRow(actor, row, 'suspension lifted');
      if (row.photoHash) {
        for (const store of this.stores) await store.unblockImageHash(row.photoHash);
      }
    }
  }
}

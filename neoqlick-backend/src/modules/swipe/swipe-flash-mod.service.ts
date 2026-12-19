import { ConflictException, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import type { AuthUser } from '../../common/types/auth-user.js';
import { ActivityService } from '../activity/activity.service.js';
import { isSuspended } from './swipe-allowed.js';
import { SwipeFlashModRepository, type FlashModResult } from './swipe-flash-mod.repository.js';
import { flashTarget } from './swipe-flash-mod.rules.js';
import type { PreserveFlashInput, RemoveFlashInput } from './swipe-flash-mod.schemas.js';
import { readStored } from './swipe-flash-stickers.rules.js';
import { placeView } from './swipe-places.view.js';
import { SwipeNoticesService } from './swipe-notices.service.js';
import { SwipeSocialMetricsService } from './swipe-social-metrics.service.js';
import { FlashStorage } from './swipe.storage.js';

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Admin moderation of Flashes, blocked hashes, MINOR report confirmation, authority notifications
 * and opening a case from a takedown.
 */
@Injectable()
export class SwipeFlashModService {
  private readonly logger = new Logger(SwipeFlashModService.name);

  constructor(
    private readonly repository: SwipeFlashModRepository,
    private readonly storage: FlashStorage,
    private readonly activity: ActivityService,
    @Optional() private readonly notices?: SwipeNoticesService,
    @Optional() private readonly metrics?: SwipeSocialMetricsService,
  ) {}

  private async removeFile(key: string | null): Promise<void> {
    if (!key) return;
    try {
      await this.storage.remove(key);
    } catch (error) {
      this.logger.error(`Could not remove Flash file ${key}: ${String(error)}`);
    }
  }

  private unwrap(result: FlashModResult) {
    if (result.ok) return result;
    if (result.code === 'NOT_FOUND') throw new NotFoundException(result.message);
    throw new ConflictException(result.message);
  }

  async list(status: 'new' | 'hidden' | 'held', now = new Date()) {
    const rows = await this.repository.listAdminFlashes(status, now);
    const mentioned = rows.flatMap((row) =>
      readStored(row.stickers).flatMap((entry) => (entry.type === 'MENTION' ? [entry.userId] : [])),
    );
    const names = await this.repository.nicknamesOf([...new Set(mentioned)]);
    return rows.map((row) => {
      const openReasons = [
        ...row.reports.map((r) => r.reason),
        ...row.takedowns.map((t) => t.reason),
      ];
      const earliestCase = [
        ...row.reports.map((r) => r.createdAt),
        ...row.takedowns.map((t) => t.createdAt),
      ].toSorted((a, b) => a.getTime() - b.getTime())[0];
      const target =
        row.status === 'HIDDEN'
          ? flashTarget(earliestCase ?? row.createdAt, openReasons, now)
          : null;
      const daysLeft =
        row.fileKeepUntil !== null
          ? Math.max(0, Math.ceil((row.fileKeepUntil.getTime() - now.getTime()) / DAY_MS))
          : null;
      return {
        id: row.id,
        ref: row.ref,
        status: row.status,
        hiddenCause: row.hiddenCause,
        viewMode: row.viewMode,
        audience: row.audience,
        createdAt: row.createdAt.toISOString(),
        expiresAt: row.expiresAt.toISOString(),
        endedAt: row.endedAt?.toISOString() ?? null,
        reviewedAt: row.reviewedAt?.toISOString() ?? null,
        restoredAt: row.restoredAt?.toISOString() ?? null,
        fileKeepUntil: row.fileKeepUntil?.toISOString() ?? null,
        preserve: row.preserve,
        preserveNote: row.preserveNote,
        hasFile: row.storageKey !== null,
        archived: row.archivedAt !== null,
        highlights: row.highlightItems.map((item) => item.highlight),
        openReports: row.reports.length,
        openTakedowns: row.takedowns.length,
        targetAt: target?.targetAt.toISOString() ?? null,
        overdue: target?.overdue ?? false,
        daysLeft,
        altText: row.altText,
        place: placeView(row),
        // The team reads what the Flash says: a mention shows the name, never an account id.
        stickers: readStored(row.stickers).map((entry) => {
          if (entry.type !== 'MENTION') return entry;
          const { userId, ...rest } = entry;
          return { ...rest, nickname: names.get(userId) ?? null };
        }),
        owner: {
          id: row.owner.id,
          name: row.owner.name,
          email: row.owner.email,
          nickname: row.owner.swipeProfile?.nickname ?? null,
          suspended: isSuspended(row.owner.swipeProfile, now),
          hasVerificationPhoto: !!row.owner.adultVerification?.photoKey,
        },
      };
    });
  }

  /**
   * Moderator opening of a Flash file:
   * Writes the `swipe.flash_opened` audit entry FIRST (`recordRequired`, fail closed: 503 if the
   * audit log cannot be written), then reads and returns the bytes.
   */
  async openAdminFile(actor: AuthUser, flashId: string): Promise<Buffer> {
    const flash = await this.repository.findFlashById(flashId);
    if (!flash || !flash.storageKey || flash.status === 'EXPIRED') {
      throw new NotFoundException('Flash file not found');
    }
    await this.activity.recordRequired(actor, {
      action: 'swipe.flash_opened',
      targetId: flash.id,
      targetLabel: flash.ref,
      details: { status: flash.status },
    });
    const bytes = await this.storage.readAll(flash.storageKey);
    if (!bytes) throw new NotFoundException('Flash file not found');
    return bytes;
  }

  async markReviewed(actor: AuthUser, flashId: string, now = new Date()): Promise<void> {
    const { flash } = this.unwrap(await this.repository.markReviewed(flashId, actor.id, now));
    await this.activity.record(actor, {
      action: 'swipe.flash_reviewed',
      targetId: flash.id,
      targetLabel: flash.ref,
    });
  }

  async hide(actor: AuthUser, flashId: string, now = new Date()): Promise<void> {
    const { flash } = this.unwrap(await this.repository.hideFlash(flashId, actor.id, now));
    await this.activity.record(actor, {
      action: 'swipe.flash_hidden',
      targetId: flash.id,
      targetLabel: flash.ref,
    });
    if (this.notices) {
      await this.notices.recordNotice(
        {
          userId: flash.ownerId,
          kind: 'FLASH_HIDDEN',
          flashRef: flash.ref,
          reason: 'Hidden by moderation team for review',
          ruleText: 'Swipe rules on Flash content',
          automatic: false,
          facts: `Flash ${flash.ref} was hidden by the moderation team.`,
        },
        { now },
      );
    }
  }

  async restore(actor: AuthUser, flashId: string, now = new Date()): Promise<void> {
    const { flash } = this.unwrap(await this.repository.restoreFlash(flashId, actor.id, now));
    await this.activity.record(actor, {
      action: 'swipe.flash_restored',
      targetId: flash.id,
      targetLabel: flash.ref,
    });
    if (this.notices) {
      await this.notices.recordNotice(
        {
          userId: flash.ownerId,
          kind: 'FLASH_RESTORED',
          flashRef: flash.ref,
          reason: null,
          ruleText: 'Swipe moderation review',
          automatic: false,
          facts: `Flash ${flash.ref} was restored after human review.`,
        },
        { now },
      );
    }
  }

  async remove(
    actor: AuthUser,
    flashId: string,
    input: RemoveFlashInput,
    now = new Date(),
  ): Promise<void> {
    const { flash, removeKey, blockedHash } = this.unwrap(
      await this.repository.removeFlash(flashId, input, actor.id, now),
    );
    await this.removeFile(removeKey);
    await this.activity.record(actor, {
      action: 'swipe.flash_removed',
      targetId: flash.id,
      targetLabel: flash.ref,
      details: { reason: input.reason, blockImage: Boolean(blockedHash) },
    });
    if (this.metrics) void this.metrics.record('flash.removed', now);
    if (this.notices) {
      await this.notices.recordNotice(
        {
          userId: flash.ownerId,
          kind: 'FLASH_REMOVED',
          flashRef: flash.ref,
          blockedHash: blockedHash ?? null,
          reason: input.reason,
          ruleText: 'Swipe rules on prohibited content',
          automatic: false,
          facts: `Flash ${flash.ref} was removed after human review.`,
        },
        { now },
      );
    }
  }

  async release(actor: AuthUser, flashId: string, now = new Date()): Promise<void> {
    const { flash, removeKey } = this.unwrap(
      await this.repository.releaseFlash(flashId, actor.id, now),
    );
    await this.removeFile(removeKey);
    await this.activity.record(actor, {
      action: 'swipe.flash_released',
      targetId: flash.id,
      targetLabel: flash.ref,
    });
  }

  async preserve(
    actor: AuthUser,
    flashId: string,
    input: PreserveFlashInput,
    now = new Date(),
  ): Promise<void> {
    const { flash, removeKey } = this.unwrap(
      await this.repository.preserveFlash(flashId, input.on, input.note || null, actor.id, now),
    );
    await this.removeFile(removeKey);
    await this.activity.record(actor, {
      action: 'swipe.flash_preserved',
      targetId: flash.id,
      targetLabel: flash.ref,
      details: { on: input.on, note: input.on ? (input.note ?? null) : null },
    });
  }

  async unblockHash(actor: AuthUser, hash: string): Promise<void> {
    const deleted = await this.repository.deleteBlockedHash(hash);
    if (!deleted) throw new NotFoundException('Blocked hash not found');
    await this.activity.record(actor, {
      action: 'swipe.hash_unblocked',
      targetId: hash.toLowerCase(),
      targetLabel: hash.toLowerCase(),
    });
  }

  async confirmMinorReport(actor: AuthUser, reportId: string, now = new Date()): Promise<void> {
    const result = await this.repository.confirmMinorReport(reportId, now);
    if (result === 'not_found') throw new NotFoundException('No open report');
    if (result === 'not_minor') {
      throw new ConflictException('Only MINOR reports can be confirmed');
    }
    await this.activity.record(actor, {
      action: 'swipe.report_confirmed',
      targetId: reportId,
      targetLabel: reportId,
    });
  }

  async markAuthoritiesNotified(
    actor: AuthUser,
    reportId: string,
    now = new Date(),
  ): Promise<void> {
    const ok = await this.repository.markAuthoritiesNotified(reportId, actor.id, now);
    if (!ok) throw new NotFoundException('Report not found');
    await this.activity.record(actor, {
      action: 'swipe.report_authorities',
      targetId: reportId,
      targetLabel: reportId,
    });
  }

  async openCaseFromTakedown(
    actor: AuthUser,
    takedownId: string,
    now = new Date(),
  ): Promise<{ reportId: string }> {
    const result = await this.repository.openCaseFromTakedown(takedownId, now);
    if (result === 'not_found') throw new NotFoundException('Removal request not found');
    if (result === 'no_target') {
      throw new ConflictException('This removal request is not linked to a photo or Flash');
    }
    await this.activity.record(actor, {
      action: 'swipe.takedown_case',
      targetId: result.reportId,
      targetLabel: result.targetLabel,
      details: { takedownId, reportedId: result.reportedId },
    });
    return { reportId: result.reportId };
  }

  /** 90-day auto-expiry of undecided non-serious reports on HELD Flashes (called by `flashCatchUp`). */
  async expireOldHeldReports(
    now = new Date(),
  ): Promise<{ expiredReports: number; releasedFlashes: number }> {
    const res = await this.repository.expireOldNonSeriousHeldReports(now);
    for (const key of res.removeKeys) await this.removeFile(key);
    return { expiredReports: res.expiredReports, releasedFlashes: res.releasedFlashes };
  }
}

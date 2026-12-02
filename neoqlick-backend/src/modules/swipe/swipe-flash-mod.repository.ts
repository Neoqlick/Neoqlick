import { Injectable } from '@nestjs/common';
import type {
  Prisma,
  SwipeFlash,
  SwipeReport,
  SwipeReportReason,
  SwipeTakedown,
} from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import type { Db } from '../adult/adult-app-store.js';
import { activeWhere } from '../adult/adult.repository.js';
import { lockAccounts, lockPair } from '../adult/pair-lock.js';
import { isSuspended } from './swipe-allowed.js';
import {
  canAutoRestoreFlash,
  FLASH_AUTO_EXPIRE_MS,
  FLASH_DEFAULT_BLOCK_REASONS,
  FLASH_HIDE_AT_ONCE,
  FLASH_REMOVAL_KEEP_MS,
  FLASH_SERIOUS_REASONS,
  FLASH_TAKEDOWN_HIDE,
  isSeriousFlashReason,
  shouldHideFlashOnReport,
  shouldHideFlashOnTakedown,
  teamRestoreProblem,
} from './swipe-flash-mod.rules.js';
import { fileMayGo, FLASH_HELD_TERM_MS } from './swipe-flash.rules.js';
import { COPY_REASONS, hidesCopies, isSameImage } from './swipe-photo.rules.js';

export type FlashModResult =
  | { ok: true; flash: SwipeFlash; removeKey: string | null }
  | { ok: false; code: 'NOT_FOUND' | 'CONFLICT'; message: string };

export interface FlashReportResult {
  report: SwipeReport;
  ownerId: string;
  flashRef: string;
  hid: boolean;
}

export interface FlashTakedownResult {
  takedown: SwipeTakedown;
  flash: { id: string; ref: string; ownerId: string; ended: boolean } | null;
  hid: boolean;
}

export interface FlashCaseSettled {
  removeKey: string | null;
  flashRef: string | null;
  ownerId: string | null;
  restored: boolean;
  removed: boolean;
  blockedHash: string | null;
}

const EMPTY_SETTLED: FlashCaseSettled = {
  removeKey: null,
  flashRef: null,
  ownerId: null,
  restored: false,
  removed: false,
  blockedHash: null,
};

/** Locks accounts in id order (step 2) and owner's SwipeProfile FOR UPDATE (step 3). */
async function lockOwner(tx: Db, ownerId: string, other?: string | null): Promise<boolean> {
  if (!(await lockAccounts(tx, ownerId, other ?? ownerId))) return false;
  await tx.$queryRaw`SELECT 1 FROM swipe_profiles WHERE user_id = ${ownerId}::uuid FOR UPDATE`;
  return true;
}

/** Locks a single Flash row FOR UPDATE (step 4). */
async function lockFlash(tx: Db, flashId: string): Promise<SwipeFlash | null> {
  const rows = await tx.$queryRaw<
    { id: string }[]
  >`SELECT id FROM swipe_flashes WHERE id = ${flashId}::uuid FOR UPDATE`;
  if (rows.length === 0) return null;
  return tx.swipeFlash.findUnique({ where: { id: flashId } });
}

async function isOwnerSuspended(tx: Db, ownerId: string, now: Date): Promise<boolean> {
  const profile = await tx.swipeProfile.findUnique({ where: { userId: ownerId } });
  if (isSuspended(profile, now)) return true;
  return (await tx.adultSuspension.count({ where: { userId: ownerId, ...activeWhere(now) } })) > 0;
}

async function hasAnyOpenCase(tx: Db, flashId: string): Promise<boolean> {
  if ((await tx.swipeReport.count({ where: { flashId, status: 'OPEN' }, take: 1 })) > 0) {
    return true;
  }
  return (await tx.swipeTakedown.count({ where: { flashId, status: 'OPEN' }, take: 1 })) > 0;
}

/** Whether any open report or takedown that hides a Flash (or a group case on owner copies) remains. */
async function hasHidingCase(tx: Db, flash: SwipeFlash): Promise<boolean> {
  const openHidingReports = await tx.swipeReport.count({
    where: { flashId: flash.id, status: 'OPEN', reason: { in: [...FLASH_HIDE_AT_ONCE] } },
    take: 1,
  });
  if (openHidingReports > 0) return true;
  const openHidingTakedowns = await tx.swipeTakedown.count({
    where: { flashId: flash.id, status: 'OPEN', reason: { in: [...FLASH_TAKEDOWN_HIDE] } },
    take: 1,
  });
  if (openHidingTakedowns > 0) return true;
  // Check owner's other Flashes / photos of the same image for open MINOR/NON_CONSENSUAL cases.
  const otherFlashes = await tx.swipeFlash.findMany({
    where: {
      ownerId: flash.ownerId,
      id: { not: flash.id },
      OR: [
        { reports: { some: { status: 'OPEN', reason: { in: [...COPY_REASONS] } } } },
        { takedowns: { some: { status: 'OPEN', reason: { in: [...COPY_REASONS] } } } },
      ],
    },
    select: { hash: true },
  });
  if (otherFlashes.some((other) => isSameImage(other.hash, flash.hash))) return true;
  const otherPhotos = await tx.swipePhoto.findMany({
    where: {
      ownerId: flash.ownerId,
      OR: [
        { reports: { some: { status: 'OPEN', reason: { in: [...COPY_REASONS] } } } },
        { takedowns: { some: { status: 'OPEN', reason: { in: [...COPY_REASONS] } } } },
      ],
    },
    select: { hash: true },
  });
  return otherPhotos.some((other) => isSameImage(other.hash, flash.hash));
}

/** Hides the owner's other live copies (Flashes and photos) for MINOR / NON_CONSENSUAL cases. */
async function hideOwnerCopies(
  tx: Db,
  flash: SwipeFlash,
  cause: 'REPORT' | 'TAKEDOWN' | 'TEAM',
  now: Date,
): Promise<void> {
  // Step 4: other Flashes of the same owner in id order (never re-locking `flash.id`).
  const candidateFlashes = await tx.swipeFlash.findMany({
    where: {
      ownerId: flash.ownerId,
      id: { not: flash.id },
      status: 'LIVE',
      expiresAt: { gt: now },
    },
    select: { id: true, hash: true },
    orderBy: { id: 'asc' },
  });
  const flashIds = candidateFlashes
    .filter((other) => isSameImage(other.hash, flash.hash))
    .map((other) => other.id);
  if (flashIds.length > 0) {
    await tx.$queryRaw`SELECT id FROM swipe_flashes WHERE id = ANY(${flashIds}::uuid[]) ORDER BY id FOR UPDATE`;
    await tx.swipeFlash.updateMany({
      where: { id: { in: flashIds }, status: 'LIVE', expiresAt: { gt: now } },
      data: { status: 'HIDDEN', hiddenCause: cause },
    });
  }
  // Step 4b: owner's live/pending photos in id order.
  const candidatePhotos = await tx.swipePhoto.findMany({
    where: {
      ownerId: flash.ownerId,
      deletedAt: null,
      status: { in: ['LIVE', 'PENDING'] },
    },
    select: { id: true, hash: true },
    orderBy: { id: 'asc' },
  });
  const photoIds = candidatePhotos
    .filter((other) => isSameImage(other.hash, flash.hash))
    .map((other) => other.id);
  if (photoIds.length > 0) {
    await tx.$queryRaw`SELECT id FROM swipe_photos WHERE id = ANY(${photoIds}::uuid[]) ORDER BY id FOR UPDATE`;
    await tx.swipePhoto.updateMany({
      where: { id: { in: photoIds }, deletedAt: null, status: { in: ['LIVE', 'PENDING'] } },
      data: {
        status: 'HIDDEN',
        ...(cause === 'TEAM' ? { hiddenByTeam: true } : {}),
      },
    });
  }
}

async function seriousCaseReason(tx: Db, flashId: string): Promise<SwipeReportReason | null> {
  const report = await tx.swipeReport.findFirst({
    where: {
      flashId,
      reason: { in: [...FLASH_SERIOUS_REASONS] },
      status: { in: ['OPEN', 'ACTIONED'] },
    },
    select: { reason: true },
  });
  if (report) return report.reason;
  const takedown = await tx.swipeTakedown.findFirst({
    where: {
      flashId,
      reason: { in: [...FLASH_SERIOUS_REASONS] },
      status: { in: ['OPEN', 'REMOVED'] },
    },
    select: { reason: true },
  });
  return takedown?.reason ?? null;
}

/**
 * Removes a Flash inside an already-locked transaction (6.2.1.2 & 6.2.1.8).
 * Serious reasons keep the file privately for 30 days; non-serious clear `storageKey` at once.
 */
async function applyFlashRemoval(
  tx: Db,
  flash: SwipeFlash,
  options: {
    category: SwipeReportReason | null;
    blockImage: boolean | undefined;
    actorId: string;
    now: Date;
  },
): Promise<{ flash: SwipeFlash; removeKey: string | null; blockedHash: string | null }> {
  const caseSerious = await seriousCaseReason(tx, flash.id);
  const effectiveReason: SwipeReportReason = options.category ?? caseSerious ?? 'OTHER';
  const serious = isSeriousFlashReason(effectiveReason) || caseSerious !== null;
  const blockDefault =
    FLASH_DEFAULT_BLOCK_REASONS.includes(effectiveReason) ||
    (caseSerious !== null && FLASH_DEFAULT_BLOCK_REASONS.includes(caseSerious));
  const shouldBlock = options.blockImage ?? blockDefault;

  const keepUntil = serious ? new Date(options.now.getTime() + FLASH_REMOVAL_KEEP_MS) : null;
  let updated = await tx.swipeFlash.update({
    where: { id: flash.id },
    data: {
      status: 'REMOVED',
      endedAt: flash.endedAt ?? options.now,
      endReason: flash.endReason ?? 'TEAM',
      fileKeepUntil: keepUntil,
      reviewedAt: options.now,
      reviewedById: options.actorId,
    },
  });

  let blockedHash: string | null = null;
  if (shouldBlock) {
    await tx.swipeBlockedHash.upsert({
      where: { hash: flash.hash },
      create: { hash: flash.hash, reason: effectiveReason },
      update: {},
    });
    blockedHash = flash.hash;
    await hideOwnerCopies(tx, flash, 'TEAM', options.now);
  }

  let removeKey: string | null = null;
  const open = await hasAnyOpenCase(tx, flash.id);
  if (fileMayGo(updated, open, options.now)) {
    removeKey = updated.storageKey;
    updated = await tx.swipeFlash.update({
      where: { id: flash.id },
      data: { storageKey: null },
    });
  }
  return { flash: updated, removeKey, blockedHash };
}

/** Transactional repository for Flash reports, Flash takedowns, and admin Flash moderation. */
@Injectable()
export class SwipeFlashModRepository {
  constructor(private readonly prisma: PrismaService) {}

  findFlashById(id: string) {
    return this.prisma.swipeFlash.findUnique({ where: { id } });
  }

  findFlashByRef(ref: string) {
    return this.prisma.swipeFlash.findUnique({ where: { ref } });
  }

  // ---- Member report & anonymous takedown (A7) ---------------------------------------------------

  /**
   * Member reports a Flash (`POST /swipe/reports { flashId }`):
   * Locks in 6.2.1.5 order, verifies the reporter actually had the file served (`servedAt`),
   * marks `SwipeFlashView.reportedAt`, creates the `SwipeReport`, and applies the abuse rule.
   */
  async reportFlash(
    input: {
      reporterId: string;
      flashId: string;
      reason: SwipeReportReason;
      details: string | null;
    },
    now: Date,
  ): Promise<FlashReportResult | null> {
    const found = await this.prisma.swipeFlash.findUnique({
      where: { id: input.flashId },
      select: { ownerId: true },
    });
    if (!found || found.ownerId === input.reporterId) return null;

    return this.prisma.$transaction(async (tx) => {
      await lockPair(tx, input.reporterId, found.ownerId);
      if (!(await lockOwner(tx, found.ownerId, input.reporterId))) return null;
      const flash = await lockFlash(tx, input.flashId);
      if (!flash || flash.ownerId !== found.ownerId) return null;
      if (flash.status !== 'LIVE' && flash.status !== 'HIDDEN') return null;
      if (flash.status === 'LIVE' && flash.expiresAt <= now) return null;

      // Only someone to whom the file was served may report it (6.2.1.4).
      const view = await tx.swipeFlashView.findUnique({
        where: { flashId_viewerId: { flashId: flash.id, viewerId: input.reporterId } },
        select: { servedAt: true },
      });
      if (!view?.servedAt) return null;

      const dismissed = await tx.swipeReport.findMany({
        where: { flashId: flash.id, status: 'DISMISSED' },
        select: { reporterId: true, reason: true },
      });
      const history = {
        anyDismissed: dismissed.length > 0,
        reporterHadDismissed: dismissed.some((r) => r.reporterId === input.reporterId),
        reasonWasDismissed: dismissed.some((r) => r.reason === input.reason),
      };

      const report = await tx.swipeReport.create({
        data: {
          reporterId: input.reporterId,
          reportedId: flash.ownerId,
          flashId: flash.id,
          about: 'FLASH',
          reason: input.reason,
          details: input.details,
          transcript: [],
          createdAt: now,
        },
      });

      await tx.swipeFlashView.update({
        where: { flashId_viewerId: { flashId: flash.id, viewerId: input.reporterId } },
        data: { reportedAt: now },
      });

      const hid = shouldHideFlashOnReport(flash, input.reason, history, now);
      if (hid) {
        await tx.swipeFlash.update({
          where: { id: flash.id },
          data: { status: 'HIDDEN', hiddenCause: 'REPORT' },
        });
        if (hidesCopies(input.reason)) {
          await hideOwnerCopies(tx, flash, 'REPORT', now);
        }
      }

      return { report, ownerId: flash.ownerId, flashRef: flash.ref, hid };
    });
  }

  /**
   * Anonymous takedown referencing a Flash (`POST /swipe/takedown`):
   * Under 6.2.1.5 locks, creates the `SwipeTakedown` linked to `flashId`, hides `LIVE` Flashes
   * per O3 & abuse rule, moves `EXPIRED` Flashes with a file still on disk to `HELD`, and clears
   * any 30-day term on an already-`HELD` Flash.
   */
  async createFlashTakedown(
    data: Omit<Prisma.SwipeTakedownUncheckedCreateInput, 'photoId' | 'flashId'>,
    flashRef: string,
    now: Date,
  ): Promise<FlashTakedownResult> {
    const found = await this.prisma.swipeFlash.findUnique({
      where: { ref: flashRef },
      select: { id: true, ownerId: true },
    });
    if (!found) {
      const takedown = await this.prisma.swipeTakedown.create({ data });
      return { takedown, flash: null, hid: false };
    }
    return this.prisma.$transaction(async (tx) => {
      const locked = (await lockOwner(tx, found.ownerId)) ? await lockFlash(tx, found.id) : null;
      const takedown = await tx.swipeTakedown.create({
        data: { ...data, flashId: locked?.id ?? null },
      });
      if (!locked) return { takedown, flash: null, hid: false };

      let hid = false;
      if (shouldHideFlashOnTakedown(locked, data.reason, now)) {
        await tx.swipeFlash.update({
          where: { id: locked.id },
          data: { status: 'HIDDEN', hiddenCause: 'TAKEDOWN' },
        });
        hid = true;
        if (hidesCopies(data.reason)) {
          await hideOwnerCopies(tx, locked, 'TAKEDOWN', now);
        }
      } else if (locked.status === 'EXPIRED' && locked.storageKey !== null) {
        await tx.swipeFlash.update({
          where: { id: locked.id },
          data: { status: 'HELD', fileKeepUntil: null },
        });
      } else if (locked.status === 'HELD' && locked.fileKeepUntil !== null) {
        await tx.swipeFlash.update({
          where: { id: locked.id },
          data: { fileKeepUntil: null },
        });
      }

      const ended = locked.status !== 'LIVE' || locked.expiresAt <= now;
      return {
        takedown,
        flash: { id: locked.id, ref: locked.ref, ownerId: locked.ownerId, ended },
        hid,
      };
    });
  }

  // ---- Settling Flash reports and takedowns (A8) -------------------------------------------------

  /**
   * Decides an open report about a Flash (`DISMISSED` or `ACTIONED`) inside one transaction in
   * 6.2.1.5 lock order.
   */
  async decideFlashReport(
    report: {
      id: string;
      reporterId: string | null;
      reportedId: string;
      flashId: string;
      reason: SwipeReportReason;
    },
    decision: { kind: 'dismiss' } | { kind: 'action'; removeFlash: boolean; blockImage: boolean },
    actorId: string,
    now: Date,
  ): Promise<FlashCaseSettled | null> {
    return this.prisma.$transaction(async (tx) => {
      if (report.reporterId) await lockPair(tx, report.reporterId, report.reportedId);
      if (!(await lockOwner(tx, report.reportedId, report.reporterId))) return null;
      const flash = await lockFlash(tx, report.flashId);
      const nextStatus = decision.kind === 'dismiss' ? 'DISMISSED' : 'ACTIONED';
      const { count } = await tx.swipeReport.updateMany({
        where: { id: report.id, status: 'OPEN' },
        data: { status: nextStatus, reviewedById: actorId, reviewedAt: now },
      });
      if (count === 0) return null;
      if (!flash) return EMPTY_SETTLED;

      if (decision.kind === 'action' && decision.removeFlash) {
        const res = await applyFlashRemoval(tx, flash, {
          category: report.reason,
          blockImage: decision.blockImage || hidesCopies(report.reason),
          actorId,
          now,
        });
        return {
          removeKey: res.removeKey,
          flashRef: flash.ref,
          ownerId: flash.ownerId,
          restored: false,
          removed: true,
          blockedHash: res.blockedHash,
        };
      }

      const open = await hasAnyOpenCase(tx, flash.id);
      if (decision.kind === 'dismiss') {
        if (flash.status === 'HIDDEN') {
          const [hiding, suspended] = await Promise.all([
            hasHidingCase(tx, flash),
            isOwnerSuspended(tx, flash.ownerId, now),
          ]);
          if (canAutoRestoreFlash(flash, hiding, suspended, now)) {
            await tx.swipeFlash.update({
              where: { id: flash.id },
              data: {
                status: 'LIVE',
                hiddenCause: null,
                restoredAt: now,
                reviewedAt: now,
                reviewedById: actorId,
              },
            });
            return {
              ...EMPTY_SETTLED,
              flashRef: flash.ref,
              ownerId: flash.ownerId,
              restored: true,
            };
          }
        } else if (flash.status === 'HELD' && !open && !flash.preserve) {
          const removeKey = flash.storageKey;
          await tx.swipeFlash.update({
            where: { id: flash.id },
            data: {
              status: 'EXPIRED',
              fileKeepUntil: now,
              storageKey: null,
              reviewedAt: now,
              reviewedById: actorId,
            },
          });
          return { ...EMPTY_SETTLED, removeKey, flashRef: flash.ref, ownerId: flash.ownerId };
        }
      } else if (flash.status === 'HELD' && !open && !flash.preserve) {
        // ACTIONED without removing: reset the 30-day term from this decision (6.2.1.2).
        await tx.swipeFlash.update({
          where: { id: flash.id },
          data: {
            fileKeepUntil: new Date(now.getTime() + FLASH_HELD_TERM_MS),
            reviewedAt: now,
            reviewedById: actorId,
          },
        });
      }

      return { ...EMPTY_SETTLED, flashRef: flash.ref, ownerId: flash.ownerId };
    });
  }

  /** Decides an open takedown about a Flash (`REMOVED` or `CLOSED`) in 6.2.1.5 lock order. */
  async decideFlashTakedown(
    request: { id: string; flashId: string; reason: SwipeReportReason },
    remove: boolean,
    response: string | null,
    actorId: string,
    now: Date,
  ): Promise<FlashCaseSettled | null> {
    const found = await this.prisma.swipeFlash.findUnique({
      where: { id: request.flashId },
      select: { ownerId: true },
    });
    return this.prisma.$transaction(async (tx) => {
      const flash =
        found && (await lockOwner(tx, found.ownerId)) ? await lockFlash(tx, request.flashId) : null;
      const { count } = await tx.swipeTakedown.updateMany({
        where: { id: request.id, status: 'OPEN' },
        data: {
          status: remove ? 'REMOVED' : 'CLOSED',
          response,
          reviewedById: actorId,
          reviewedAt: now,
        },
      });
      if (count === 0) return null;
      if (!flash) return EMPTY_SETTLED;

      if (remove) {
        const res = await applyFlashRemoval(tx, flash, {
          category: request.reason,
          blockImage: true,
          actorId,
          now,
        });
        return {
          removeKey: res.removeKey,
          flashRef: flash.ref,
          ownerId: flash.ownerId,
          restored: false,
          removed: true,
          blockedHash: res.blockedHash,
        };
      }

      const open = await hasAnyOpenCase(tx, flash.id);
      if (flash.status === 'HIDDEN') {
        const [hiding, suspended] = await Promise.all([
          hasHidingCase(tx, flash),
          isOwnerSuspended(tx, flash.ownerId, now),
        ]);
        if (canAutoRestoreFlash(flash, hiding, suspended, now)) {
          await tx.swipeFlash.update({
            where: { id: flash.id },
            data: {
              status: 'LIVE',
              hiddenCause: null,
              restoredAt: now,
              reviewedAt: now,
              reviewedById: actorId,
            },
          });
          return { ...EMPTY_SETTLED, flashRef: flash.ref, ownerId: flash.ownerId, restored: true };
        }
      } else if (flash.status === 'HELD' && !open && !flash.preserve) {
        const removeKey = flash.storageKey;
        await tx.swipeFlash.update({
          where: { id: flash.id },
          data: {
            status: 'EXPIRED',
            fileKeepUntil: now,
            storageKey: null,
            reviewedAt: now,
            reviewedById: actorId,
          },
        });
        return { ...EMPTY_SETTLED, removeKey, flashRef: flash.ref, ownerId: flash.ownerId };
      }

      return { ...EMPTY_SETTLED, flashRef: flash.ref, ownerId: flash.ownerId };
    });
  }

  // ---- Admin Flash queues & direct actions (A8) --------------------------------------------------

  listAdminFlashes(status: 'new' | 'hidden' | 'held', now: Date) {
    const where: Prisma.SwipeFlashWhereInput =
      status === 'new'
        ? { status: 'LIVE', expiresAt: { gt: now }, reviewedAt: null }
        : status === 'hidden'
          ? { status: 'HIDDEN' }
          : { status: 'HELD' };

    return this.prisma.swipeFlash.findMany({
      where,
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: 100,
      include: {
        owner: {
          select: {
            id: true,
            name: true,
            email: true,
            swipeProfile: {
              select: { nickname: true, suspendedAt: true, suspendedUntil: true },
            },
            adultVerification: { select: { photoKey: true } },
          },
        },
        reports: {
          where: { status: 'OPEN' },
          select: { id: true, reason: true, createdAt: true },
          orderBy: { createdAt: 'asc' },
        },
        takedowns: {
          where: { status: 'OPEN' },
          select: { id: true, reason: true, createdAt: true },
          orderBy: { createdAt: 'asc' },
        },
      },
    });
  }

  private async underFlashLock(
    flashId: string,
    work: (tx: Db, flash: SwipeFlash) => Promise<FlashModResult>,
  ): Promise<FlashModResult> {
    const found = await this.prisma.swipeFlash.findUnique({
      where: { id: flashId },
      select: { ownerId: true },
    });
    if (!found) return { ok: false, code: 'NOT_FOUND', message: 'Flash not found' };
    return this.prisma.$transaction(async (tx) => {
      if (!(await lockOwner(tx, found.ownerId))) {
        return { ok: false, code: 'NOT_FOUND', message: 'Flash not found' };
      }
      const flash = await lockFlash(tx, flashId);
      if (!flash) return { ok: false, code: 'NOT_FOUND', message: 'Flash not found' };
      return work(tx, flash);
    });
  }

  markReviewed(flashId: string, actorId: string, now: Date): Promise<FlashModResult> {
    return this.underFlashLock(flashId, async (tx, flash) => {
      const updated = await tx.swipeFlash.update({
        where: { id: flash.id },
        data: { reviewedAt: now, reviewedById: actorId },
      });
      return { ok: true, flash: updated, removeKey: null };
    });
  }

  hideFlash(flashId: string, actorId: string, now: Date): Promise<FlashModResult> {
    return this.underFlashLock(flashId, async (tx, flash) => {
      if (flash.status !== 'LIVE' || flash.expiresAt <= now) {
        return { ok: false, code: 'CONFLICT', message: 'Only live Flashes can be hidden' };
      }
      const updated = await tx.swipeFlash.update({
        where: { id: flash.id },
        data: { status: 'HIDDEN', hiddenCause: 'TEAM', reviewedAt: now, reviewedById: actorId },
      });
      return { ok: true, flash: updated, removeKey: null };
    });
  }

  restoreFlash(flashId: string, actorId: string, now: Date): Promise<FlashModResult> {
    return this.underFlashLock(flashId, async (tx, flash) => {
      const [open, suspended] = await Promise.all([
        hasAnyOpenCase(tx, flash.id),
        isOwnerSuspended(tx, flash.ownerId, now),
      ]);
      const problem = teamRestoreProblem(flash, open, suspended, now);
      if (problem) return { ok: false, code: 'CONFLICT', message: problem };
      const updated = await tx.swipeFlash.update({
        where: { id: flash.id },
        data: {
          status: 'LIVE',
          hiddenCause: null,
          restoredAt: now,
          reviewedAt: now,
          reviewedById: actorId,
        },
      });
      return { ok: true, flash: updated, removeKey: null };
    });
  }

  removeFlash(
    flashId: string,
    input: { reason: string; blockImage?: boolean; category?: SwipeReportReason },
    actorId: string,
    now: Date,
  ): Promise<FlashModResult & { blockedHash?: string | null }> {
    return this.underFlashLock(flashId, async (tx, flash) => {
      if (flash.status === 'EXPIRED' && flash.storageKey === null) {
        return { ok: false, code: 'CONFLICT', message: 'This Flash has already ended' };
      }
      if (flash.status === 'REMOVED') {
        return { ok: false, code: 'CONFLICT', message: 'This Flash is already removed' };
      }
      const res = await applyFlashRemoval(tx, flash, {
        category: input.category ?? null,
        blockImage: input.blockImage,
        actorId,
        now,
      });
      return { ok: true, flash: res.flash, removeKey: res.removeKey };
    });
  }

  releaseFlash(flashId: string, actorId: string, now: Date): Promise<FlashModResult> {
    return this.underFlashLock(flashId, async (tx, flash) => {
      if (flash.status !== 'HELD') {
        return { ok: false, code: 'CONFLICT', message: 'Only held Flashes can be released' };
      }
      if (flash.preserve) {
        return { ok: false, code: 'CONFLICT', message: 'Clear preservation before releasing' };
      }
      if (await hasAnyOpenCase(tx, flash.id)) {
        return {
          ok: false,
          code: 'CONFLICT',
          message: 'Decide the open reports and removal requests about it first',
        };
      }
      const removeKey = flash.storageKey;
      const updated = await tx.swipeFlash.update({
        where: { id: flash.id },
        data: {
          status: 'EXPIRED',
          fileKeepUntil: now,
          storageKey: null,
          reviewedAt: now,
          reviewedById: actorId,
        },
      });
      return { ok: true, flash: updated, removeKey };
    });
  }

  preserveFlash(
    flashId: string,
    on: boolean,
    note: string | null,
    actorId: string,
    now: Date,
  ): Promise<FlashModResult> {
    return this.underFlashLock(flashId, async (tx, flash) => {
      let updated = await tx.swipeFlash.update({
        where: { id: flash.id },
        data: {
          preserve: on,
          preserveNote: on ? note : null,
          preservedById: on ? actorId : null,
        },
      });
      let removeKey: string | null = null;
      if (!on) {
        const open = await hasAnyOpenCase(tx, flash.id);
        if (fileMayGo(updated, open, now)) {
          removeKey = updated.storageKey;
          updated = await tx.swipeFlash.update({
            where: { id: flash.id },
            data: { storageKey: null },
          });
        }
      }
      return { ok: true, flash: updated, removeKey };
    });
  }

  // ---- Blocked hashes, report confirm/authorities, takedown open-case ----------------------------

  async deleteBlockedHash(hash: string): Promise<boolean> {
    const { count } = await this.prisma.swipeBlockedHash.deleteMany({
      where: { hash: hash.toLowerCase() },
    });
    return count > 0;
  }

  async confirmMinorReport(reportId: string, now: Date): Promise<'ok' | 'not_found' | 'not_minor'> {
    const report = await this.prisma.swipeReport.findUnique({
      where: { id: reportId },
      select: { id: true, status: true, reason: true },
    });
    if (!report || report.status !== 'OPEN') return 'not_found';
    if (report.reason !== 'MINOR') return 'not_minor';
    const { count } = await this.prisma.swipeReport.updateMany({
      where: { id: reportId, status: 'OPEN', reason: 'MINOR' },
      data: { confirmedAt: now },
    });
    return count > 0 ? 'ok' : 'not_found';
  }

  async markAuthoritiesNotified(reportId: string, actorId: string, now: Date): Promise<boolean> {
    const { count } = await this.prisma.swipeReport.updateMany({
      where: { id: reportId },
      data: { authorityNotifiedAt: now, authorityNotifiedById: actorId },
    });
    return count > 0;
  }

  /**
   * Opens a `SwipeReport` against the target author of a takedown (`reporterId = null`), so
   * moderation actions and suspensions can be tracked on the report queue (6.2.1.8).
   */
  async openCaseFromTakedown(
    takedownId: string,
    now: Date,
  ): Promise<
    { reportId: string; reportedId: string; targetLabel: string } | 'not_found' | 'no_target'
  > {
    const takedown = await this.prisma.swipeTakedown.findUnique({
      where: { id: takedownId },
      include: {
        flash: { select: { id: true, ownerId: true, ref: true } },
        photo: { select: { id: true, ownerId: true, ref: true } },
      },
    });
    if (!takedown) return 'not_found';
    const target = takedown.flash
      ? {
          reportedId: takedown.flash.ownerId,
          flashId: takedown.flash.id,
          photoId: null,
          about: 'FLASH' as const,
          label: takedown.flash.ref,
        }
      : takedown.photo
        ? {
            reportedId: takedown.photo.ownerId,
            flashId: null,
            photoId: takedown.photo.id,
            about: 'OTHER' as const,
            label: takedown.photo.ref,
          }
        : null;
    if (!target) return 'no_target';

    const report = await this.prisma.swipeReport.create({
      data: {
        reporterId: null,
        reportedId: target.reportedId,
        flashId: target.flashId,
        photoId: target.photoId,
        about: target.about,
        reason: takedown.reason,
        details: takedown.details.slice(0, 1000),
        transcript: [],
        createdAt: now,
      },
    });
    return { reportId: report.id, reportedId: target.reportedId, targetLabel: target.label };
  }

  /** Reporter record: how many of each reporter's reports were dismissed and how many decided. */
  async reporterRecords(
    reporterIds: string[],
  ): Promise<Map<string, { dismissed: number; decided: number }>> {
    if (reporterIds.length === 0) return new Map();
    const rows = await this.prisma.swipeReport.groupBy({
      by: ['reporterId', 'status'],
      where: {
        reporterId: { in: reporterIds },
        status: { in: ['DISMISSED', 'ACTIONED'] },
      },
      _count: { _all: true },
    });
    const map = new Map<string, { dismissed: number; decided: number }>();
    for (const row of rows) {
      if (!row.reporterId) continue;
      const cur = map.get(row.reporterId) ?? { dismissed: 0, decided: 0 };
      if (row.status === 'DISMISSED') cur.dismissed += row._count._all;
      cur.decided += row._count._all;
      map.set(row.reporterId, cur);
    }
    return map;
  }

  // ---- 90-day auto-expiry of undecided non-serious HELD Flash reports (A8, O8) -------------------

  /**
   * Finds HELD Flashes (not preserved) that ended more than 90 days ago and have open non-serious
   * reports, marks those reports EXPIRED, and releases the Flash if no open case remains.
   * MINOR, NON_CONSENSUAL and ILLEGAL reports are NEVER auto-closed (O8).
   */
  async expireOldNonSeriousHeldReports(
    now: Date,
    take = 100,
  ): Promise<{ expiredReports: number; releasedFlashes: number; removeKeys: string[] }> {
    const cutoff = new Date(now.getTime() - FLASH_AUTO_EXPIRE_MS);
    const candidates = await this.prisma.swipeFlash.findMany({
      where: {
        status: 'HELD',
        preserve: false,
        OR: [{ endedAt: { lte: cutoff } }, { endedAt: null, expiresAt: { lte: cutoff } }],
        reports: {
          some: {
            status: 'OPEN',
            reason: { notIn: [...FLASH_SERIOUS_REASONS] },
          },
        },
      },
      select: { id: true, ownerId: true },
      orderBy: { createdAt: 'asc' },
      take,
    });

    let expiredReports = 0;
    let releasedFlashes = 0;
    const removeKeys: string[] = [];

    for (const candidate of candidates) {
      const result = await this.prisma.$transaction(async (tx) => {
        if (!(await lockOwner(tx, candidate.ownerId))) return null;
        const flash = await lockFlash(tx, candidate.id);
        if (!flash || flash.status !== 'HELD' || flash.preserve) return null;
        const ended = flash.endedAt ?? flash.expiresAt;
        if (ended > cutoff) return null;

        const { count } = await tx.swipeReport.updateMany({
          where: {
            flashId: flash.id,
            status: 'OPEN',
            reason: { notIn: [...FLASH_SERIOUS_REASONS] },
          },
          data: { status: 'EXPIRED', reviewedAt: now },
        });
        if (count === 0) return null;

        let released = false;
        let removeKey: string | null = null;
        if (!(await hasAnyOpenCase(tx, flash.id))) {
          removeKey = flash.storageKey;
          await tx.swipeFlash.update({
            where: { id: flash.id },
            data: { status: 'EXPIRED', fileKeepUntil: now, storageKey: null },
          });
          released = true;
        }
        return { count, released, removeKey };
      });
      if (!result) continue;
      expiredReports += result.count;
      if (result.released) releasedFlashes += 1;
      if (result.removeKey) removeKeys.push(result.removeKey);
    }

    return { expiredReports, releasedFlashes, removeKeys };
  }
}

import { Injectable, Logger } from '@nestjs/common';
import type {
  Prisma,
  SwipeFlash,
  SwipePhoto,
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
  reportHistory,
  restoredStatus,
  shouldHideEndedFlashOnReport,
  shouldHideFlashOnReport,
  shouldHideFlashOnTakedown,
  teamRestoreProblem,
} from './swipe-flash-mod.rules.js';
import { isKept, letGo } from './swipe-flash-keep.js';
import { fileMayGo, FLASH_HELD_TERM_MS } from './swipe-flash.rules.js';
import { COPY_REASONS, hidesCopies, isSameImage } from './swipe-photo.rules.js';
import { HIDE_AT_ONCE } from './swipe.schemas.js';

export type FlashModResult =
  | { ok: true; flash: SwipeFlash; removeKey: string | null; blockedHash?: string | null }
  | { ok: false; code: 'NOT_FOUND' | 'CONFLICT'; message: string };

export interface FlashReportResult {
  report: SwipeReport;
  ownerId: string;
  flashRef: string;
  authorName: string | null;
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

/** Locks accounts in id order and owner's SwipeProfile FOR UPDATE. */
async function lockOwner(tx: Db, ownerId: string, other?: string | null): Promise<boolean> {
  if (!(await lockAccounts(tx, ownerId, other ?? ownerId))) return false;
  await tx.$queryRaw`SELECT 1 FROM swipe_profiles WHERE user_id = ${ownerId}::uuid FOR UPDATE`;
  return true;
}

/** Locks a single Flash row FOR UPDATE. */
async function lockFlash(tx: Db, flashId: string): Promise<SwipeFlash | null> {
  const rows = await tx.$queryRaw<
    { id: string }[]
  >`SELECT id FROM swipe_flashes WHERE id = ${flashId}::uuid FOR UPDATE`;
  if (rows.length === 0) return null;
  return tx.swipeFlash.findUnique({ where: { id: flashId } });
}

/**
 * Locks all of an owner's Flashes in ascending id order and optionally all of their
 * photos in ascending id order BEFORE any write, strictly obeying the lock order.
 */
async function lockOwnerGroup(
  tx: Db,
  ownerId: string,
  flashId: string,
  includePhotos: boolean,
): Promise<{ flash: SwipeFlash | null; otherFlashes: SwipeFlash[]; photos: SwipePhoto[] }> {
  await tx.$queryRaw`SELECT id FROM swipe_flashes WHERE owner_id = ${ownerId}::uuid ORDER BY id FOR UPDATE`;
  const allFlashes = await tx.swipeFlash.findMany({
    where: { ownerId },
    orderBy: { id: 'asc' },
  });
  const flash = allFlashes.find((row) => row.id === flashId) ?? null;
  const otherFlashes = allFlashes.filter((row) => row.id !== flashId);
  let photos: SwipePhoto[] = [];
  if (includePhotos) {
    await tx.$queryRaw`SELECT id FROM swipe_photos WHERE owner_id = ${ownerId}::uuid ORDER BY id FOR UPDATE`;
    photos = await tx.swipePhoto.findMany({
      where: { ownerId },
      orderBy: { id: 'asc' },
    });
  }
  return { flash, otherFlashes, photos };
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

/** Whether an owner's photo copy is still held by any open hiding case or group case. */
async function photoHeldByCase(tx: Db, photo: SwipePhoto): Promise<boolean> {
  const hidingReports = await tx.swipeReport.count({
    where: { photoId: photo.id, status: 'OPEN', reason: { in: [...HIDE_AT_ONCE] } },
    take: 1,
  });
  if (hidingReports > 0) return true;
  const openTakedowns = await tx.swipeTakedown.count({
    where: { photoId: photo.id, status: 'OPEN' },
    take: 1,
  });
  if (openTakedowns > 0) return true;
  const groupFlashes = await tx.swipeFlash.findMany({
    where: {
      ownerId: photo.ownerId,
      OR: [
        { reports: { some: { status: 'OPEN', reason: { in: [...COPY_REASONS] } } } },
        { takedowns: { some: { status: 'OPEN', reason: { in: [...COPY_REASONS] } } } },
      ],
    },
    select: { hash: true },
  });
  if (groupFlashes.some((other) => isSameImage(other.hash, photo.hash))) return true;
  const groupPhotos = await tx.swipePhoto.findMany({
    where: {
      ownerId: photo.ownerId,
      id: { not: photo.id },
      OR: [
        { reports: { some: { status: 'OPEN', reason: { in: [...COPY_REASONS] } } } },
        { takedowns: { some: { status: 'OPEN', reason: { in: [...COPY_REASONS] } } } },
      ],
    },
    select: { hash: true },
  });
  return groupPhotos.some((other) => isSameImage(other.hash, photo.hash));
}

/**
 * Hides the owner's already-locked live copies (Flashes and photos) for MINOR / NON_CONSENSUAL
 * cases or blocked removals. Callers must have already locked the group via `lockOwnerGroup`.
 */
async function hideLockedCopies(
  tx: Db,
  flash: SwipeFlash,
  otherFlashes: SwipeFlash[],
  photos: SwipePhoto[],
  cause: 'REPORT' | 'TAKEDOWN' | 'TEAM',
  now: Date,
): Promise<void> {
  const flashIds = otherFlashes
    .filter(
      (other) =>
        other.status === 'LIVE' && other.expiresAt > now && isSameImage(other.hash, flash.hash),
    )
    .map((other) => other.id);
  if (flashIds.length > 0) {
    await tx.swipeFlash.updateMany({
      where: { id: { in: flashIds }, status: 'LIVE', expiresAt: { gt: now } },
      data: { status: 'HIDDEN', hiddenCause: cause },
    });
  }
  // The same picture in the author's archive is hidden too: it stays ended.
  // Kept means archived or in a Destacado: with the archive off a Destacado alone keeps a file.
  const archivedIds = otherFlashes
    .filter(
      (other) =>
        other.status === 'EXPIRED' &&
        other.storageKey !== null &&
        isSameImage(other.hash, flash.hash),
    )
    .map((other) => other.id);
  if (archivedIds.length > 0) {
    await tx.swipeFlash.updateMany({
      where: {
        id: { in: archivedIds },
        status: 'EXPIRED',
        OR: [{ archivedAt: { not: null } }, { highlightItems: { some: {} } }],
      },
      data: { status: 'HIDDEN', hiddenCause: cause },
    });
  }
  const photoIds = photos
    .filter(
      (other) =>
        !other.deletedAt &&
        (other.status === 'LIVE' || other.status === 'PENDING') &&
        isSameImage(other.hash, flash.hash),
    )
    .map((other) => other.id);
  if (photoIds.length > 0) {
    await tx.swipePhoto.updateMany({
      where: { id: { in: photoIds }, deletedAt: null, status: { in: ['LIVE', 'PENDING'] } },
      data: {
        status: 'HIDDEN',
        ...(cause === 'TEAM' ? { hiddenByTeam: true } : {}),
      },
    });
  }
}

/**
 * Restores already-locked copies of `flash` (Flashes and photos) that were hidden by a group case
 * and have no other case holding them (the one rule of hiding and coming back).
 */
async function restoreLockedCopies(
  tx: Db,
  flash: SwipeFlash,
  otherFlashes: SwipeFlash[],
  photos: SwipePhoto[],
  ownerSuspended: boolean,
  actorId: string,
  now: Date,
): Promise<void> {
  for (const other of otherFlashes) {
    if (!isSameImage(other.hash, flash.hash)) continue;
    const hiding = await hasHidingCase(tx, other);
    if (canAutoRestoreFlash(other, hiding, ownerSuspended, now)) {
      await tx.swipeFlash.update({
        where: { id: other.id },
        data: {
          status: restoredStatus(other),
          hiddenCause: null,
          restoredAt: now,
          reviewedAt: now,
          reviewedById: actorId,
        },
      });
    }
  }
  for (const photo of photos) {
    if (
      photo.deletedAt ||
      photo.status !== 'HIDDEN' ||
      photo.hiddenByTeam ||
      !isSameImage(photo.hash, flash.hash)
    ) {
      continue;
    }
    if (!(await photoHeldByCase(tx, photo))) {
      await tx.swipePhoto.update({ where: { id: photo.id }, data: { status: 'LIVE' } });
    }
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
 * Removes a Flash inside an already-locked group transaction.
 * Serious reasons keep the file privately for 30 days; non-serious clear `storageKey` at once.
 */
async function applyFlashRemoval(
  tx: Db,
  flash: SwipeFlash,
  otherFlashes: SwipeFlash[],
  photos: SwipePhoto[],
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

  // A removed Flash leaves the archive and every Destacado, and a cover made from it is cleared (its
  // own file is a stray the orphan sweep deletes: no row points to it any more).
  await letGo(tx as Prisma.TransactionClient, flash.id);

  let blockedHash: string | null = null;
  if (shouldBlock) {
    await tx.swipeBlockedHash.upsert({
      where: { hash: flash.hash },
      create: { hash: flash.hash, reason: effectiveReason },
      update: {},
    });
    blockedHash = flash.hash;
    await hideLockedCopies(tx, flash, otherFlashes, photos, 'TEAM', options.now);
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
  private readonly logger = new Logger(SwipeFlashModRepository.name);

  constructor(private readonly prisma: PrismaService) {}

  findFlashById(id: string) {
    return this.prisma.swipeFlash.findUnique({ where: { id } });
  }

  findFlashByRef(ref: string) {
    // A video still in processing, or failed, is nobody's to report: a request about it matches nothing.
    return this.prisma.swipeFlash.findFirst({
      where: { ref, status: { notIn: ['PROCESSING', 'FAILED'] } },
    });
  }

  // ---- Member report & anonymous takedown ---------------------------------------------------

  /**
   * Member reports a Flash (`POST /swipe/reports { flashId }`):
   * Locks strictly in lock order (pair -> accounts -> owner profile -> owner Flashes & photos
   * by id -> view FOR UPDATE -> report), enforces expiry on both LIVE and HIDDEN Flashes, verifies
   * `servedAt`, marks `reportedAt`, creates the report, and applies the abuse rule.
   */
  async reportFlash(
    input: {
      reporterId: string;
      flashId: string;
      reason: SwipeReportReason;
      details: string | null;
    },
    now: Date,
    /**
     * `ended`: the report is about an ended Flash that its author keeps (archive or Destacado),
     * seen through a Destacado: it needs no served view (nothing is listed) and the file is `EXPIRED`.
     */
    ended = false,
  ): Promise<FlashReportResult | null> {
    const found = await this.prisma.swipeFlash.findUnique({
      where: { id: input.flashId },
      select: { ownerId: true },
    });
    if (!found || found.ownerId === input.reporterId) return null;

    const withCopies = hidesCopies(input.reason);
    return this.prisma.$transaction(async (tx) => {
      await lockPair(tx, input.reporterId, found.ownerId);
      if (!(await lockOwner(tx, found.ownerId, input.reporterId))) return null;
      const { flash, otherFlashes, photos } = withCopies
        ? await lockOwnerGroup(tx, found.ownerId, input.flashId, true)
        : { flash: await lockFlash(tx, input.flashId), otherFlashes: [], photos: [] };
      if (!flash || flash.ownerId !== found.ownerId) return null;
      let view: { served_at: Date | null; author_name: string | null } | undefined;
      if (ended) {
        // Re-read under the lock: it still has its file and its author still keeps it.
        if (flash.status !== 'EXPIRED' || flash.storageKey === null) return null;
        if (!(await isKept(tx, flash))) return null;
      } else {
        if ((flash.status !== 'LIVE' && flash.status !== 'HIDDEN') || flash.expiresAt <= now) {
          return null;
        }
        // Step 5: lock the view row FOR UPDATE so a concurrent `deleteEndedViews` cannot race.
        const lockedView = await tx.$queryRaw<
          { served_at: Date | null; author_name: string | null }[]
        >`SELECT served_at, author_name FROM swipe_flash_views
        WHERE flash_id = ${flash.id}::uuid AND viewer_id = ${input.reporterId}::uuid
        FOR UPDATE`;
        view = lockedView[0];
        if (!view?.served_at) return null;
      }

      const dismissed = await tx.swipeReport.findMany({
        where: { flashId: flash.id, status: 'DISMISSED' },
        select: { reporterId: true, reason: true },
      });
      const history = reportHistory(
        dismissed.map((r) => ({ ...r, sameCase: true })),
        input.reporterId,
        input.reason,
      );

      const hid = ended
        ? shouldHideEndedFlashOnReport(flash, input.reason, history)
        : shouldHideFlashOnReport(flash, input.reason, history, now);
      if (hid) {
        await tx.swipeFlash.update({
          where: { id: flash.id },
          data: { status: 'HIDDEN', hiddenCause: 'REPORT' },
        });
        if (withCopies) {
          await hideLockedCopies(tx, flash, otherFlashes, photos, 'REPORT', now);
        }
      }
      // A report that does not hide an ended Flash its author keeps leaves it EXPIRED, in the archive
      // and the Destacados, and the report waits in the team's queue:
      // one false report must not wipe somebody's Destacados. Its file is not deleted meanwhile
      // (`kept` in `fileMayGo`).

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

      if (view) {
        await tx.swipeFlashView.update({
          where: { flashId_viewerId: { flashId: flash.id, viewerId: input.reporterId } },
          data: { reportedAt: now },
        });
      }

      return {
        report,
        ownerId: flash.ownerId,
        flashRef: flash.ref,
        authorName: view?.author_name ?? null,
        hid,
      };
    });
  }

  /**
   * Anonymous takedown referencing a Flash (`POST /swipe/takedown`):
   * Locks strictly in lock order (accounts -> profile -> Flashes & photos -> takedown), hides
   * LIVE Flashes & abuse rule, moves EXPIRED Flashes with a file to HELD, and clears any
   * 30-day term on an already-HELD Flash.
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
    const withCopies = hidesCopies(data.reason);
    return this.prisma.$transaction(async (tx) => {
      let locked: SwipeFlash | null = null;
      let otherFlashes: SwipeFlash[] = [];
      let photos: SwipePhoto[] = [];
      if (await lockOwner(tx, found.ownerId)) {
        if (withCopies) {
          const group = await lockOwnerGroup(tx, found.ownerId, found.id, true);
          locked = group.flash;
          otherFlashes = group.otherFlashes;
          photos = group.photos;
        } else {
          locked = await lockFlash(tx, found.id);
        }
      }

      let hid = false;
      if (locked) {
        if (shouldHideFlashOnTakedown(locked, data.reason, now)) {
          await tx.swipeFlash.update({
            where: { id: locked.id },
            data: { status: 'HIDDEN', hiddenCause: 'TAKEDOWN' },
          });
          hid = true;
          if (withCopies) {
            await hideLockedCopies(tx, locked, otherFlashes, photos, 'TAKEDOWN', now);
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
      }

      const takedown = await tx.swipeTakedown.create({
        data: { ...data, flashId: locked?.id ?? null },
      });
      if (!locked) return { takedown, flash: null, hid: false };

      const ended = locked.status !== 'LIVE' || locked.expiresAt <= now;
      return {
        takedown,
        flash: { id: locked.id, ref: locked.ref, ownerId: locked.ownerId, ended },
        hid,
      };
    });
  }

  // ---- Settling Flash reports and takedowns -------------------------------------------------

  /**
   * Decides an open report about a Flash (`DISMISSED` or `ACTIONED`) inside one transaction in
   * strict lock order (pair -> accounts -> profile -> Flashes & photos -> report).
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
    const needsGroup =
      hidesCopies(report.reason) || (decision.kind === 'action' && decision.removeFlash);
    return this.prisma.$transaction(async (tx) => {
      if (report.reporterId) await lockPair(tx, report.reporterId, report.reportedId);
      if (!(await lockOwner(tx, report.reportedId, report.reporterId))) return null;
      const { flash, otherFlashes, photos } = needsGroup
        ? await lockOwnerGroup(tx, report.reportedId, report.flashId, true)
        : { flash: await lockFlash(tx, report.flashId), otherFlashes: [], photos: [] };

      const nextStatus = decision.kind === 'dismiss' ? 'DISMISSED' : 'ACTIONED';
      const { count } = await tx.swipeReport.updateMany({
        where: { id: report.id, status: 'OPEN' },
        data: { status: nextStatus, reviewedById: actorId, reviewedAt: now },
      });
      if (count === 0) return null;
      if (!flash) return EMPTY_SETTLED;

      if (decision.kind === 'action' && decision.removeFlash) {
        const res = await applyFlashRemoval(tx, flash, otherFlashes, photos, {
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
        const wasHiding = FLASH_HIDE_AT_ONCE.includes(report.reason);
        const suspended = await isOwnerSuspended(tx, flash.ownerId, now);
        if (wasHiding && flash.status === 'HIDDEN') {
          const hiding = await hasHidingCase(tx, flash);
          if (canAutoRestoreFlash(flash, hiding, suspended, now)) {
            await tx.swipeFlash.update({
              where: { id: flash.id },
              data: {
                status: restoredStatus(flash),
                hiddenCause: null,
                restoredAt: now,
                reviewedAt: now,
                reviewedById: actorId,
              },
            });
            if (hidesCopies(report.reason)) {
              await restoreLockedCopies(tx, flash, otherFlashes, photos, suspended, actorId, now);
            }
            return {
              ...EMPTY_SETTLED,
              flashRef: flash.ref,
              ownerId: flash.ownerId,
              restored: true,
            };
          }
        }
        if (flash.status === 'HELD' && !open && !flash.preserve) {
          // An archived Flash (or one in a Destacado) keeps its file when the hold is over.
          const keep = await isKept(tx, flash);
          const removeKey = keep ? null : flash.storageKey;
          await tx.swipeFlash.update({
            where: { id: flash.id },
            data: {
              status: 'EXPIRED',
              fileKeepUntil: now,
              ...(keep ? {} : { storageKey: null }),
              reviewedAt: now,
              reviewedById: actorId,
            },
          });
          if (hidesCopies(report.reason)) {
            await restoreLockedCopies(tx, flash, otherFlashes, photos, suspended, actorId, now);
          }
          return { ...EMPTY_SETTLED, removeKey, flashRef: flash.ref, ownerId: flash.ownerId };
        }
        // Always record reviewedAt (even on LIVE or still-HIDDEN) so post-review abuse rules hold.
        await tx.swipeFlash.update({
          where: { id: flash.id },
          data: { reviewedAt: now, reviewedById: actorId },
        });
        if (hidesCopies(report.reason)) {
          await restoreLockedCopies(tx, flash, otherFlashes, photos, suspended, actorId, now);
        }
      } else {
        // ACTIONED without removing: a HIDDEN Flash is held by the team (no later dismiss auto-restores);
        // a HELD Flash with no remaining open cases resets its 30-day term from this decision.
        if (flash.status === 'HIDDEN') {
          await tx.swipeFlash.update({
            where: { id: flash.id },
            data: { hiddenCause: 'TEAM', reviewedAt: now, reviewedById: actorId },
          });
        } else if (flash.status === 'HELD' && !open && !flash.preserve) {
          await tx.swipeFlash.update({
            where: { id: flash.id },
            data: {
              fileKeepUntil: new Date(now.getTime() + FLASH_HELD_TERM_MS),
              reviewedAt: now,
              reviewedById: actorId,
            },
          });
        } else {
          await tx.swipeFlash.update({
            where: { id: flash.id },
            data: { reviewedAt: now, reviewedById: actorId },
          });
        }
      }

      return { ...EMPTY_SETTLED, flashRef: flash.ref, ownerId: flash.ownerId };
    });
  }

  /** Decides an open takedown about a Flash (`REMOVED` or `CLOSED`) in strict lock order. */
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
    const needsGroup = remove || hidesCopies(request.reason);
    return this.prisma.$transaction(async (tx) => {
      let flash: SwipeFlash | null = null;
      let otherFlashes: SwipeFlash[] = [];
      let photos: SwipePhoto[] = [];
      if (found && (await lockOwner(tx, found.ownerId))) {
        if (needsGroup) {
          const group = await lockOwnerGroup(tx, found.ownerId, request.flashId, true);
          flash = group.flash;
          otherFlashes = group.otherFlashes;
          photos = group.photos;
        } else {
          flash = await lockFlash(tx, request.flashId);
        }
      }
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
        const res = await applyFlashRemoval(tx, flash, otherFlashes, photos, {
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
      const wasHiding = FLASH_TAKEDOWN_HIDE.includes(request.reason);
      const suspended = await isOwnerSuspended(tx, flash.ownerId, now);
      if (wasHiding && flash.status === 'HIDDEN') {
        const hiding = await hasHidingCase(tx, flash);
        if (canAutoRestoreFlash(flash, hiding, suspended, now)) {
          await tx.swipeFlash.update({
            where: { id: flash.id },
            data: {
              status: restoredStatus(flash),
              hiddenCause: null,
              restoredAt: now,
              reviewedAt: now,
              reviewedById: actorId,
            },
          });
          if (hidesCopies(request.reason)) {
            await restoreLockedCopies(tx, flash, otherFlashes, photos, suspended, actorId, now);
          }
          return { ...EMPTY_SETTLED, flashRef: flash.ref, ownerId: flash.ownerId, restored: true };
        }
      }
      if (flash.status === 'HELD' && !open && !flash.preserve) {
        const keep = await isKept(tx, flash);
        const removeKey = keep ? null : flash.storageKey;
        await tx.swipeFlash.update({
          where: { id: flash.id },
          data: {
            status: 'EXPIRED',
            fileKeepUntil: now,
            ...(keep ? {} : { storageKey: null }),
            reviewedAt: now,
            reviewedById: actorId,
          },
        });
        if (hidesCopies(request.reason)) {
          await restoreLockedCopies(tx, flash, otherFlashes, photos, suspended, actorId, now);
        }
        return { ...EMPTY_SETTLED, removeKey, flashRef: flash.ref, ownerId: flash.ownerId };
      }

      await tx.swipeFlash.update({
        where: { id: flash.id },
        data: { reviewedAt: now, reviewedById: actorId },
      });
      if (hidesCopies(request.reason)) {
        await restoreLockedCopies(tx, flash, otherFlashes, photos, suspended, actorId, now);
      }
      return { ...EMPTY_SETTLED, flashRef: flash.ref, ownerId: flash.ownerId };
    });
  }

  // ---- Admin Flash queues & direct actions --------------------------------------------------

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
        // "In a Destacado": the team sees the name of each one the Flash is in.
        highlightItems: {
          select: { highlight: { select: { id: true, title: true, hiddenByTeam: true } } },
        },
      },
    });
  }

  /** The Swipe names of some accounts, for the team's read of a mention (never an account id out). */
  async nicknamesOf(ids: string[]): Promise<Map<string, string | null>> {
    if (ids.length === 0) return new Map();
    const rows = await this.prisma.swipeProfile.findMany({
      where: { userId: { in: ids } },
      select: { userId: true, nickname: true },
    });
    return new Map(rows.map((row) => [row.userId, row.nickname]));
  }

  private async underFlashLock(
    flashId: string,
    work: (
      tx: Db,
      flash: SwipeFlash,
      otherFlashes: SwipeFlash[],
      photos: SwipePhoto[],
    ) => Promise<FlashModResult>,
    includeGroup = false,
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
      const { flash, otherFlashes, photos } = includeGroup
        ? await lockOwnerGroup(tx, found.ownerId, flashId, true)
        : { flash: await lockFlash(tx, flashId), otherFlashes: [], photos: [] };
      // A video still in processing, or failed, is nobody's to decide about: no one else can see it.
      if (!flash || flash.status === 'PROCESSING' || flash.status === 'FAILED') {
        return { ok: false, code: 'NOT_FOUND', message: 'Flash not found' };
      }
      return work(tx, flash, otherFlashes, photos);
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
          status: restoredStatus(flash),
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
  ): Promise<FlashModResult> {
    return this.underFlashLock(
      flashId,
      async (tx, flash, otherFlashes, photos) => {
        if (flash.status === 'EXPIRED' && flash.storageKey === null) {
          return { ok: false, code: 'CONFLICT', message: 'This Flash has already ended' };
        }
        if (flash.status === 'REMOVED') {
          return { ok: false, code: 'CONFLICT', message: 'This Flash is already removed' };
        }
        const res = await applyFlashRemoval(tx, flash, otherFlashes, photos, {
          category: input.category ?? null,
          blockImage: input.blockImage,
          actorId,
          now,
        });
        return {
          ok: true,
          flash: res.flash,
          removeKey: res.removeKey,
          blockedHash: res.blockedHash,
        };
      },
      true,
    );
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
      const keep = await isKept(tx, flash);
      const removeKey = keep ? null : flash.storageKey;
      const updated = await tx.swipeFlash.update({
        where: { id: flash.id },
        data: {
          status: 'EXPIRED',
          fileKeepUntil: now,
          ...(keep ? {} : { storageKey: null }),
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
   * Opens a `SwipeReport` against the target author of a takedown (`reporterId = null`) in one
   * transaction under the standard locks (`lockOwner` -> `lockFlash` / `lockPhoto`), holding an
   * `EXPIRED` Flash whose file is still on disk and clearing any 30-day term on a `HELD` Flash.
   */
  async openCaseFromTakedown(
    takedownId: string,
    now: Date,
  ): Promise<
    { reportId: string; reportedId: string; targetLabel: string } | 'not_found' | 'no_target'
  > {
    const found = await this.prisma.swipeTakedown.findUnique({
      where: { id: takedownId },
      select: {
        id: true,
        reason: true,
        details: true,
        flashId: true,
        photoId: true,
        flash: { select: { ownerId: true } },
        photo: { select: { ownerId: true } },
      },
    });
    if (!found) return 'not_found';
    const ownerId = found.flash?.ownerId ?? found.photo?.ownerId ?? null;
    if (!ownerId) return 'no_target';

    return this.prisma.$transaction(async (tx) => {
      if (!(await lockOwner(tx, ownerId))) return 'no_target';

      let target: {
        reportedId: string;
        flashId: string | null;
        photoId: string | null;
        about: 'FLASH' | 'OTHER';
        label: string;
      } | null = null;

      if (found.flashId) {
        const flash = await lockFlash(tx, found.flashId);
        if (!flash || flash.ownerId !== ownerId) return 'no_target';
        if (flash.status === 'EXPIRED' && flash.storageKey !== null) {
          await tx.swipeFlash.update({
            where: { id: flash.id },
            data: { status: 'HELD', fileKeepUntil: null },
          });
        } else if (flash.status === 'HELD' && flash.fileKeepUntil !== null) {
          await tx.swipeFlash.update({
            where: { id: flash.id },
            data: { fileKeepUntil: null },
          });
        }
        target = {
          reportedId: flash.ownerId,
          flashId: flash.id,
          photoId: null,
          about: 'FLASH',
          label: flash.ref,
        };
      } else if (found.photoId) {
        const locked = await tx.$queryRaw<
          { id: string }[]
        >`SELECT id FROM swipe_photos WHERE id = ${found.photoId}::uuid AND owner_id = ${ownerId}::uuid FOR UPDATE`;
        if (locked.length === 0) return 'no_target';
        const photo = await tx.swipePhoto.findUnique({
          where: { id: found.photoId },
          select: { id: true, ownerId: true, ref: true },
        });
        if (!photo) return 'no_target';
        target = {
          reportedId: photo.ownerId,
          flashId: null,
          photoId: photo.id,
          about: 'OTHER',
          label: photo.ref,
        };
      }

      if (!target) return 'no_target';
      const report = await tx.swipeReport.create({
        data: {
          reporterId: null,
          reportedId: target.reportedId,
          flashId: target.flashId,
          photoId: target.photoId,
          about: target.about,
          reason: found.reason,
          details: found.details.slice(0, 1000),
          transcript: [],
          createdAt: now,
        },
      });
      return { reportId: report.id, reportedId: target.reportedId, targetLabel: target.label };
    });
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

  // ---- 90-day auto-expiry of undecided non-serious HELD Flash reports -------------------

  /**
   * Finds HELD Flashes (not preserved) that ended more than 90 days ago and have open non-serious
   * reports, marks those reports EXPIRED, and releases the Flash if no open case remains.
   * Uses `FOR SHARE` on `swipe_profiles` and `FOR UPDATE SKIP LOCKED` on `swipe_flashes` (job lock
   * order) and isolates per-candidate errors so committed `removeKeys` are never lost.
   * MINOR, NON_CONSENSUAL and ILLEGAL reports are NEVER auto-closed.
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
        // A Flash its author keeps (archive or Destacado) waits for a decision: its file
        // is not released by the clock.
        archivedAt: null,
        highlightItems: { none: {} },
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
      try {
        const result = await this.prisma.$transaction(async (tx) => {
          const account = await tx.$queryRaw<
            { id: string }[]
          >`SELECT id FROM users WHERE id = ${candidate.ownerId}::uuid FOR KEY SHARE`;
          if (account.length === 0) return null;
          await tx.$queryRaw`SELECT 1 FROM swipe_profiles WHERE user_id = ${candidate.ownerId}::uuid FOR SHARE`;
          const locked = await tx.$queryRaw<
            { id: string }[]
          >`SELECT id FROM swipe_flashes WHERE id = ${candidate.id}::uuid FOR UPDATE SKIP LOCKED`;
          if (locked.length === 0) return null;

          const flash = await tx.swipeFlash.findUnique({ where: { id: candidate.id } });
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
            const keep = await isKept(tx, flash);
            removeKey = keep ? null : flash.storageKey;
            await tx.swipeFlash.update({
              where: { id: flash.id },
              data: {
                status: 'EXPIRED',
                fileKeepUntil: now,
                ...(keep ? {} : { storageKey: null }),
              },
            });
            released = true;
          }
          return { count, released, removeKey };
        });
        if (!result) continue;
        expiredReports += result.count;
        if (result.released) releasedFlashes += 1;
        if (result.removeKey) removeKeys.push(result.removeKey);
      } catch (error) {
        this.logger.error(`90-day expiry failed for Flash ${candidate.id}: ${String(error)}`);
      }
    }

    return { expiredReports, releasedFlashes, removeKeys };
  }
}

import { Injectable } from '@nestjs/common';
import {
  Prisma,
  type SwipeHeldCase,
  type SwipeReportReason,
} from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import type { Db } from '../adult/adult-app-store.js';
import { readStored, withoutMentions } from './swipe-flash-stickers.rules.js';
import {
  FLASH_DEFAULT_BLOCK_REASONS,
  FLASH_REMOVAL_KEEP_MS,
  FLASH_SERIOUS_REASONS,
} from './swipe-flash-mod.rules.js';

/** The sticker texts and positions a held case keeps: never a mention; SQL NULL when none. */
const heldStickers = (value: unknown) => {
  const kept = withoutMentions(value);
  return kept.length > 0 ? (kept as unknown as Prisma.InputJsonValue) : Prisma.DbNull;
};

/**
 * Standalone transactional helper running FIRST inside `deleteUserRecomputingRatings`:
 * 1. Locks the account row `FOR UPDATE`, then the person's Flash rows by id `FOR UPDATE`.
 * 2. Detaches every serious Flash case (open serious report/takedown, `preserve`, or serious
 *    removal < 30 days) and any open serious Now or Live report into `SwipeHeldCase` (no user FK).
 *    A Live case carries each report's `liveSnapshot` (title, transcript, times).
 * 3. Sets `reporterId = NULL` on Flash, Now and Live reports where the deleted account is the reporter.
 * A failing cascade rolls back all created `SwipeHeldCase` rows atomically.
 */
export async function detachAccountCases(tx: Db, userId: string, now: Date): Promise<void> {
  await tx.$queryRaw`SELECT id FROM users WHERE id = ${userId}::uuid FOR UPDATE`;
  // The person's own Flashes and every Flash that mentions them (whoever owns it and whatever its
  // status), in id order, so two people who mention each other and are deleted together take the
  // same locks in the same order.
  const mentioning = JSON.stringify([{ userId }]);
  const locked = await tx.$queryRaw<{ id: string; owner_id: string }[]>`SELECT id, owner_id
    FROM swipe_flashes
    WHERE owner_id = ${userId}::uuid OR stickers @> ${mentioning}::jsonb
    ORDER BY id FOR UPDATE`;
  for (const row of locked) {
    if (row.owner_id === userId) continue;
    const flash = await tx.swipeFlash.findUnique({
      where: { id: row.id },
      select: { stickers: true },
    });
    const kept = readStored(flash?.stickers).filter(
      (entry) => entry.type !== 'MENTION' || entry.userId !== userId,
    );
    await tx.swipeFlash.update({
      where: { id: row.id },
      data: { stickers: kept.length > 0 ? kept : Prisma.DbNull },
    });
  }

  const profile = await tx.swipeProfile.findUnique({
    where: { userId },
    select: { nickname: true },
  });
  const authorNickname = profile?.nickname ?? null;

  const flashes = await tx.swipeFlash.findMany({
    where: {
      ownerId: userId,
      OR: [
        { preserve: true },
        {
          status: 'REMOVED',
          storageKey: { not: null },
          fileKeepUntil: { gt: now },
        },
        {
          reports: {
            some: { status: 'OPEN', reason: { in: [...FLASH_SERIOUS_REASONS] } },
          },
        },
        {
          takedowns: {
            some: { status: 'OPEN', reason: { in: [...FLASH_SERIOUS_REASONS] } },
          },
        },
      ],
    },
    orderBy: { id: 'asc' },
    include: {
      reports: {
        where: { status: 'OPEN', reason: { in: [...FLASH_SERIOUS_REASONS] } },
        select: { id: true, reason: true, details: true, createdAt: true },
      },
      takedowns: {
        where: { status: 'OPEN', reason: { in: [...FLASH_SERIOUS_REASONS] } },
        select: { id: true, reason: true, details: true, createdAt: true },
      },
    },
  });

  for (const flash of flashes) {
    const category: SwipeReportReason =
      flash.reports[0]?.reason ?? flash.takedowns[0]?.reason ?? 'ILLEGAL';
    const payload = {
      reports: flash.reports.map((r) => ({
        ref: r.id.slice(0, 8).toUpperCase(),
        reason: r.reason,
        details: r.details,
        createdAt: r.createdAt.toISOString(),
      })),
      takedowns: flash.takedowns.map((t) => ({
        ref: t.id.slice(0, 8).toUpperCase(),
        reason: t.reason,
        details: t.details,
        createdAt: t.createdAt.toISOString(),
      })),
    };
    const alreadyRemoved =
      flash.status === 'REMOVED' && flash.reports.length === 0 && flash.takedowns.length === 0;
    await tx.swipeHeldCase.create({
      data: {
        kind: 'FLASH',
        flashRef: flash.ref,
        storageKey: flash.storageKey,
        hash: flash.hash,
        category,
        reports: payload as Prisma.InputJsonValue,
        authorNickname,
        stickers: heldStickers(flash.stickers),
        openedAt: now,
        decidedAt: alreadyRemoved ? now : null,
        decision: alreadyRemoved ? 'REMOVE' : null,
        fileKeepUntil: flash.fileKeepUntil,
        preserve: flash.preserve,
        preserveNote: flash.preserveNote,
      },
    });
  }

  const nowReports = await tx.swipeReport.findMany({
    where: {
      reportedId: userId,
      about: 'NOW',
      status: 'OPEN',
      reason: { in: [...FLASH_SERIOUS_REASONS] },
    },
    select: { id: true, reason: true, details: true, createdAt: true },
  });
  if (nowReports.length > 0) {
    const availability = await tx.swipeAvailability.findUnique({
      where: { userId },
      select: { cityId: true, intention: true, line: true },
    });
    await tx.swipeHeldCase.create({
      data: {
        kind: 'NOW',
        flashRef: null,
        storageKey: null,
        hash: null,
        category: nowReports[0]!.reason,
        reports: {
          nowSnapshot: availability ?? null,
          reports: nowReports.map((r) => ({
            ref: r.id.slice(0, 8).toUpperCase(),
            reason: r.reason,
            details: r.details,
            createdAt: r.createdAt.toISOString(),
          })),
        } as Prisma.InputJsonValue,
        authorNickname,
        openedAt: now,
      },
    });
  }

  const liveReports = await tx.swipeReport.findMany({
    where: {
      reportedId: userId,
      about: 'LIVE',
      status: 'OPEN',
      reason: { in: [...FLASH_SERIOUS_REASONS] },
    },
    orderBy: { createdAt: 'asc' },
    select: { id: true, reason: true, details: true, createdAt: true, liveSnapshot: true },
  });
  if (liveReports.length > 0) {
    await tx.swipeHeldCase.create({
      data: {
        kind: 'LIVE',
        flashRef: null,
        storageKey: null,
        hash: null,
        category: liveReports[0]!.reason,
        reports: {
          reports: liveReports.map((r) => ({
            ref: r.id.slice(0, 8).toUpperCase(),
            reason: r.reason,
            details: r.details,
            createdAt: r.createdAt.toISOString(),
            liveSnapshot: r.liveSnapshot ?? null,
          })),
        } as Prisma.InputJsonValue,
        authorNickname,
        openedAt: now,
      },
    });
  }

  await tx.swipeReport.updateMany({
    where: { reporterId: userId, about: { in: ['FLASH', 'NOW', 'LIVE'] } },
    data: { reporterId: null },
  });
}

/**
 * Persistence for detached held cases (`SwipeHeldCase`, no user foreign key) and the account
 * deletion hook.
 */
@Injectable()
export class SwipeHeldCasesRepository {
  constructor(private readonly prisma: PrismaService) {}

  detachOnAccountDeletion(tx: Db, userId: string, now: Date): Promise<void> {
    return detachAccountCases(tx, userId, now);
  }

  list() {
    return this.prisma.swipeHeldCase.findMany({
      orderBy: [{ decidedAt: 'asc' }, { openedAt: 'asc' }],
      take: 100,
    });
  }

  findById(id: string): Promise<SwipeHeldCase | null> {
    return this.prisma.swipeHeldCase.findUnique({ where: { id } });
  }

  /** Decides an undecided held case (NO_ACTION deletes file at once unless preserved; REMOVE keeps 30d). */
  async decide(
    id: string,
    decision: 'NO_ACTION' | 'REMOVE',
    blockImage: boolean | undefined,
    now: Date,
  ): Promise<{ item: SwipeHeldCase; removeKey: string | null; blockedHash: string | null } | null> {
    return this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<
        { id: string }[]
      >`SELECT id FROM swipe_held_cases WHERE id = ${id}::uuid FOR UPDATE`;
      if (rows.length === 0) return null;
      const item = await tx.swipeHeldCase.findUnique({ where: { id } });
      if (!item || item.decidedAt !== null) return null;

      let removeKey: string | null = null;
      let blockedHash: string | null = null;
      let fileKeepUntil: Date | null = null;

      if (decision === 'NO_ACTION') {
        if (!item.preserve && item.storageKey) {
          removeKey = item.storageKey;
        }
        fileKeepUntil = now;
      } else {
        fileKeepUntil = new Date(now.getTime() + FLASH_REMOVAL_KEEP_MS);
        const shouldBlock = blockImage ?? FLASH_DEFAULT_BLOCK_REASONS.includes(item.category);
        if (shouldBlock && item.hash) {
          await tx.swipeBlockedHash.upsert({
            where: { hash: item.hash },
            create: { hash: item.hash, reason: item.category },
            update: {},
          });
          blockedHash = item.hash;
        }
      }

      const updated = await tx.swipeHeldCase.update({
        where: { id },
        data: {
          decidedAt: now,
          decision,
          fileKeepUntil,
          storageKey: removeKey ? null : item.storageKey,
        },
      });
      return { item: updated, removeKey, blockedHash };
    });
  }

  /** Sets or clears preservation; clearing on a decided case past term clears its file key. */
  async preserve(
    id: string,
    on: boolean,
    note: string | null,
    now: Date,
  ): Promise<{ item: SwipeHeldCase; removeKey: string | null } | null> {
    return this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<
        { id: string }[]
      >`SELECT id FROM swipe_held_cases WHERE id = ${id}::uuid FOR UPDATE`;
      if (rows.length === 0) return null;
      const item = await tx.swipeHeldCase.findUnique({ where: { id } });
      if (!item) return null;

      const canDrop =
        !on &&
        item.decidedAt !== null &&
        item.storageKey !== null &&
        (item.fileKeepUntil === null || item.fileKeepUntil <= now);
      const removeKey = canDrop ? item.storageKey : null;
      const updated = await tx.swipeHeldCase.update({
        where: { id },
        data: {
          preserve: on,
          preserveNote: on ? note : null,
          ...(removeKey ? { storageKey: null } : {}),
        },
      });
      return { item: updated, removeKey };
    });
  }

  /** Deletes decided held cases whose keep term has passed (not preserved); returns file keys to unlink. */
  async cleanupExpired(now: Date): Promise<{ deleted: number; removeKeys: string[] }> {
    const due = await this.prisma.swipeHeldCase.findMany({
      where: {
        decidedAt: { not: null },
        preserve: false,
        OR: [{ fileKeepUntil: null }, { fileKeepUntil: { lte: now } }],
      },
      select: { id: true },
      take: 200,
    });
    const removeKeys: string[] = [];
    let deleted = 0;
    for (const row of due) {
      const key = await this.prisma.$transaction(async (tx) => {
        const locked = await tx.$queryRaw<
          { id: string }[]
        >`SELECT id FROM swipe_held_cases WHERE id = ${row.id}::uuid FOR UPDATE SKIP LOCKED`;
        if (locked.length === 0) return undefined;
        const fresh = await tx.swipeHeldCase.findUnique({ where: { id: row.id } });
        if (
          !fresh ||
          fresh.preserve ||
          !fresh.decidedAt ||
          (fresh.fileKeepUntil && fresh.fileKeepUntil > now)
        ) {
          return undefined;
        }
        await tx.swipeHeldCase.delete({ where: { id: row.id } });
        return fresh.storageKey;
      });
      if (key !== undefined) {
        deleted += 1;
        if (key) removeKeys.push(key);
      }
    }
    return { deleted, removeKeys };
  }
}

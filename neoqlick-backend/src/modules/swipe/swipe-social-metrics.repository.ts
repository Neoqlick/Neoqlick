import { Injectable } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import {
  FLASH_HIDE_AT_ONCE,
  FLASH_SERIOUS_REASONS,
  FLASH_TARGET_OTHER_MS,
  FLASH_TARGET_SERIOUS_MS,
} from './swipe-flash-mod.rules.js';
import { LIVE_SNAPSHOT_KEEP_MS } from './swipe-live.rules.js';
import { NOW_SNAPSHOT_KEEP_MS } from './swipe-now.rules.js';

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const DAYS_180_MS = 180 * DAY_MS;
const MONTHS_6_MS = 180 * DAY_MS;
const MONTHS_12_MS = 365 * DAY_MS;

function utcDay(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
}

/** Persistence for anonymous social counters, health indicators, and scheduled cleanup. */
@Injectable()
export class SwipeSocialMetricsRepository {
  constructor(private readonly prisma: PrismaService) {}

  async increment(key: string, now: Date): Promise<void> {
    const day = utcDay(now);
    await this.prisma.swipeSocialDay.upsert({
      where: { day_key: { day, key } },
      create: { day, key, count: 1 },
      update: { count: { increment: 1 } },
    });
  }

  async stats(days: number, now: Date) {
    const since = utcDay(new Date(now.getTime() - days * DAY_MS));
    const rows = await this.prisma.swipeSocialDay.findMany({
      where: { day: { gte: since } },
      orderBy: [{ day: 'desc' }, { key: 'asc' }],
    });
    return rows.map((row) => ({
      day: row.day.toISOString().slice(0, 10),
      key: row.key,
      count: row.count,
    }));
  }

  /**
   * Health of Flash & social queues:
   * overdue Flash files (> 1 h past end/keep date), oldest hidden/held Flash, overdue hidden count,
   * open appeals, open held cases, and unresolved serious cases.
   */
  async health(now: Date) {
    const overdueCutoff = new Date(now.getTime() - HOUR_MS);
    const [
      overdueFiles,
      oldestOverdue,
      hiddenRows,
      oldestHeld,
      heldCount,
      openAppeals,
      openHeldCases,
      openSeriousReports,
    ] = await Promise.all([
      this.prisma.swipeFlash.count({
        where: {
          storageKey: { not: null },
          preserve: false,
          reports: { none: { status: 'OPEN' } },
          takedowns: { none: { status: 'OPEN' } },
          OR: [
            { status: 'LIVE', expiresAt: { lte: overdueCutoff } },
            { status: 'EXPIRED', endedAt: { lte: overdueCutoff } },
            { status: 'EXPIRED', endedAt: null, expiresAt: { lte: overdueCutoff } },
            { status: 'REMOVED', fileKeepUntil: null, endedAt: { lte: overdueCutoff } },
            { status: 'REMOVED', fileKeepUntil: { lte: overdueCutoff } },
          ],
        },
      }),
      this.prisma.swipeFlash.findFirst({
        where: {
          storageKey: { not: null },
          preserve: false,
          reports: { none: { status: 'OPEN' } },
          takedowns: { none: { status: 'OPEN' } },
          OR: [
            { status: 'LIVE', expiresAt: { lte: overdueCutoff } },
            { status: 'EXPIRED', endedAt: { lte: overdueCutoff } },
            { status: 'EXPIRED', endedAt: null, expiresAt: { lte: overdueCutoff } },
            { status: 'REMOVED', fileKeepUntil: null, endedAt: { lte: overdueCutoff } },
            { status: 'REMOVED', fileKeepUntil: { lte: overdueCutoff } },
          ],
        },
        orderBy: { expiresAt: 'asc' },
        select: { endedAt: true, expiresAt: true, fileKeepUntil: true },
      }),
      this.prisma.swipeFlash.findMany({
        where: { status: 'HIDDEN' },
        orderBy: { createdAt: 'asc' },
        select: {
          createdAt: true,
          reports: { where: { status: 'OPEN' }, select: { reason: true, createdAt: true } },
          takedowns: { where: { status: 'OPEN' }, select: { reason: true, createdAt: true } },
        },
      }),
      this.prisma.swipeFlash.findFirst({
        where: { status: 'HELD' },
        orderBy: { createdAt: 'asc' },
        select: { createdAt: true },
      }),
      this.prisma.swipeFlash.count({ where: { status: 'HELD' } }),
      this.prisma.swipeAppeal.count({ where: { status: 'OPEN' } }),
      this.prisma.swipeHeldCase.count({ where: { decidedAt: null } }),
      this.prisma.swipeReport.count({
        where: {
          status: 'OPEN',
          about: { in: ['FLASH', 'NOW', 'LIVE'] },
          reason: { in: [...FLASH_SERIOUS_REASONS] },
        },
      }),
    ]);

    const overdueHiddenFlashes = hiddenRows.filter((row) => {
      const reasons = [...row.reports.map((r) => r.reason), ...row.takedowns.map((t) => t.reason)];
      const earliest = [
        ...row.reports.map((r) => r.createdAt),
        ...row.takedowns.map((t) => t.createdAt),
      ].toSorted((a, b) => a.getTime() - b.getTime())[0];
      const since = earliest ?? row.createdAt;
      const limit = reasons.some((r) => FLASH_HIDE_AT_ONCE.includes(r))
        ? FLASH_TARGET_SERIOUS_MS
        : FLASH_TARGET_OTHER_MS;
      return since.getTime() + limit <= now.getTime();
    }).length;

    const overdueRef =
      oldestOverdue?.fileKeepUntil ?? oldestOverdue?.endedAt ?? oldestOverdue?.expiresAt ?? null;
    const oldestOverdueSeconds = overdueRef
      ? Math.max(0, Math.floor((now.getTime() - overdueRef.getTime()) / 1000))
      : null;

    return {
      overdueFiles,
      oldestOverdueSeconds,
      hiddenFlashes: hiddenRows.length,
      overdueHiddenFlashes,
      oldestHiddenAt: hiddenRows[0]?.createdAt.toISOString() ?? null,
      heldFlashes: heldCount,
      oldestHeldAt: oldestHeld?.createdAt.toISOString() ?? null,
      openAppeals,
      openHeldCases,
      openSeriousReports,
    };
  }

  /**
   * Retention cleanup for social tables:
   * - `SwipeSocialDay` older than 180 days
   * - Resolved `SwipeAppeal` older than 6 months, and `SwipeModerationNotice` older than 6 months without open appeal
   * - Decided Flash/Now `SwipeReport` older than 12 months
   * - `ActivityLog` `swipe.flash_opened` entries older than 12 months
   */
  async cleanupRetention(now: Date) {
    const dayCutoff = utcDay(new Date(now.getTime() - DAYS_180_MS));
    const noticeCutoff = new Date(now.getTime() - MONTHS_6_MS);
    const snapshotCutoff = new Date(now.getTime() - NOW_SNAPSHOT_KEEP_MS);
    const liveSnapshotCutoff = new Date(now.getTime() - LIVE_SNAPSHOT_KEEP_MS);
    const yearCutoff = new Date(now.getTime() - MONTHS_12_MS);

    const [days, appeals, notices, reports, openLogs] = await Promise.all([
      this.prisma.swipeSocialDay.deleteMany({ where: { day: { lt: dayCutoff } } }),
      this.prisma.swipeAppeal.deleteMany({
        where: { status: { not: 'OPEN' }, reviewedAt: { lte: noticeCutoff } },
      }),
      this.prisma.swipeModerationNotice.deleteMany({
        where: {
          createdAt: { lte: noticeCutoff },
          OR: [{ appeal: { is: null } }, { appeal: { is: { status: { not: 'OPEN' } } } }],
        },
      }),
      this.prisma.swipeReport.deleteMany({
        where: {
          about: { in: ['FLASH', 'NOW', 'LIVE'] },
          status: { not: 'OPEN' },
          reviewedAt: { lte: yearCutoff },
        },
      }),
      this.prisma.activityLog.deleteMany({
        where: { action: 'swipe.flash_opened', createdAt: { lte: yearCutoff } },
      }),
    ]);

    const snapshots = await this.prisma.swipeReport.updateMany({
      where: {
        about: 'NOW',
        status: { not: 'OPEN' },
        reviewedAt: { lte: snapshotCutoff },
        nowSnapshot: { not: Prisma.DbNull },
      },
      data: { nowSnapshot: Prisma.DbNull },
    });

    const liveSnapshots = await this.prisma.swipeReport.updateMany({
      where: {
        about: 'LIVE',
        status: { not: 'OPEN' },
        reviewedAt: { lte: liveSnapshotCutoff },
        liveSnapshot: { not: Prisma.DbNull },
      },
      data: { liveSnapshot: Prisma.DbNull },
    });

    return {
      socialDays: days.count,
      appeals: appeals.count,
      notices: notices.count,
      socialReports: reports.count,
      nowSnapshotsCleared: snapshots.count,
      liveSnapshotsCleared: liveSnapshots.count,
      flashOpenLogs: openLogs.count,
    };
  }
}

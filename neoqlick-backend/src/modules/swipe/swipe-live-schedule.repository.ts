import { Injectable } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { isForeignKeyError, withDeadlockRetry } from '../adult/pair-lock.js';
import type { ScheduleCursor } from './swipe-live-schedule.rules.js';

/** A schedule as the host's own list and the card's answer show it. */
export interface ScheduleRow {
  id: string;
  title: string;
  startsAt: Date;
}

/** The next card of a host, as read for the list (before the visibility rule). */
export interface ScheduleCandidate extends ScheduleRow {
  hostId: string;
}

/** The host of a card, as the card shows them. */
export interface ScheduleHost {
  nickname: string;
  verified: boolean;
  photoId: string | null;
}

interface RawRow {
  id: string;
  host_id?: string;
  title: string;
  starts_at: Date;
}

const toRow = (row: RawRow): ScheduleRow => ({
  id: row.id,
  title: row.title,
  startsAt: row.starts_at,
});

/**
 * The tables of the scheduled Lives. Upcoming always means `live_id IS NULL`: a linked schedule
 * belongs to the round of the Live that took it, and nothing but the round and the sweep touches it.
 * Whoever changes a card or its reminders locks the row and reads `live_id` again in the same
 * statement, so none changes under a link being made (the claim of a start takes the row `FOR UPDATE`).
 */
@Injectable()
export class SwipeLiveScheduleRepository {
  constructor(private readonly prisma: PrismaService) {}

  findProfile(userId: string) {
    return this.prisma.swipeProfile.findUnique({ where: { userId } });
  }

  /** Makes a card. `null` when the host's account is gone (the foreign key refuses). */
  async create(hostId: string, title: string, startsAt: Date): Promise<ScheduleRow | null> {
    try {
      return await this.prisma.swipeLiveSchedule.create({
        data: { hostId, title, startsAt },
        select: { id: true, title: true, startsAt: true },
      });
    } catch (error) {
      if (isForeignKeyError(error)) return null;
      throw error;
    }
  }

  /**
   * The host's own cards, soonest first, after the cursor. `floor` is the oldest time still shown
   * (an hour overdue is gone), so a card the sweep has not deleted yet is not listed.
   */
  async mine(
    hostId: string,
    after: ScheduleCursor | undefined,
    floor: Date,
    take: number,
  ): Promise<ScheduleRow[]> {
    const rows = await this.prisma.swipeLiveSchedule.findMany({
      where: {
        hostId,
        liveId: null,
        startsAt: { gt: floor },
        ...(after
          ? {
              OR: [
                { startsAt: { gt: after.startsAt } },
                { startsAt: after.startsAt, id: { gt: after.id } },
              ],
            }
          : {}),
      },
      orderBy: [{ startsAt: 'asc' }, { id: 'asc' }],
      take,
      select: { id: true, title: true, startsAt: true },
    });
    return rows;
  }

  /**
   * One write that changes the host's own upcoming card and returns it; `null` when it is not theirs,
   * is gone or is linked already (the statement locks the row and checks `live_id` again).
   */
  async update(
    id: string,
    hostId: string,
    change: { title?: string; startsAt?: Date },
  ): Promise<ScheduleRow | null> {
    const rows = await this.prisma.$queryRaw<RawRow[]>`
      UPDATE swipe_live_schedules
      SET title = COALESCE(${change.title ?? null}, title),
          starts_at = COALESCE(${change.startsAt ?? null}::timestamptz, starts_at)
      WHERE id = ${id}::uuid AND host_id = ${hostId}::uuid AND live_id IS NULL
      RETURNING id, title, starts_at
    `;
    return rows[0] ? toRow(rows[0]) : null;
  }

  /** The host's own upcoming card and its reminders; a linked one stays for its round to delete. */
  async removeOwn(id: string, hostId: string): Promise<void> {
    await this.prisma.swipeLiveSchedule.deleteMany({ where: { id, hostId, liveId: null } });
  }

  /**
   * The next card of each host other than the viewer, soonest first, after the cursor: the next card
   * of every host is chosen first and the cursor applied after, so a second page never shows a
   * host's second card. One query whatever the number of hosts.
   */
  async nextPerHost(
    viewerId: string,
    after: ScheduleCursor | undefined,
    floor: Date,
    take: number,
  ): Promise<ScheduleCandidate[]> {
    const bound = after
      ? Prisma.sql`WHERE (n.starts_at, n.id) > (${after.startsAt}::timestamptz, ${after.id}::uuid)`
      : Prisma.empty;
    const rows = await this.prisma.$queryRaw<(RawRow & { host_id: string })[]>`
      SELECT n.id, n.host_id, n.title, n.starts_at
      FROM (
        SELECT DISTINCT ON (host_id) id, host_id, title, starts_at
        FROM swipe_live_schedules
        WHERE live_id IS NULL AND starts_at > ${floor}::timestamptz AND host_id <> ${viewerId}::uuid
        ORDER BY host_id, starts_at, id
      ) n
      ${bound}
      ORDER BY n.starts_at, n.id
      LIMIT ${take}
    `;
    return rows.map((row) => ({ ...toRow(row), hostId: row.host_id }));
  }

  /** The hosts of a page of cards, as the card shows them: one query. */
  async hostCards(hostIds: string[]): Promise<Map<string, ScheduleHost>> {
    if (hostIds.length === 0) return new Map();
    const rows = await this.prisma.user.findMany({
      where: { id: { in: hostIds } },
      select: {
        id: true,
        swipeProfile: { select: { nickname: true } },
        adultVerification: { select: { status: true } },
        swipePhotos: {
          where: { status: 'LIVE', inAlbum: false },
          orderBy: { createdAt: 'desc' },
          take: 1,
          select: { id: true },
        },
      },
    });
    return new Map(
      rows.map((row) => [
        row.id,
        {
          nickname: row.swipeProfile?.nickname ?? '—',
          verified: row.adultVerification?.status === 'APPROVED',
          photoId: row.swipePhotos[0]?.id ?? null,
        },
      ]),
    );
  }

  /** The host and the time of an upcoming card, for the check of who may see it; null when gone or linked. */
  async upcomingHost(id: string, floor: Date): Promise<string | null> {
    const row = await this.prisma.swipeLiveSchedule.findFirst({
      where: { id, liveId: null, startsAt: { gt: floor } },
      select: { hostId: true },
    });
    return row?.hostId ?? null;
  }

  /** Which of these cards the person asked to be reminded about: one query. */
  async remindedAmong(userId: string, scheduleIds: string[]): Promise<Set<string>> {
    if (scheduleIds.length === 0) return new Set();
    const rows = await this.prisma.swipeLiveReminder.findMany({
      where: { userId, scheduleId: { in: scheduleIds } },
      select: { scheduleId: true },
    });
    return new Set(rows.map((row) => row.scheduleId));
  }

  /**
   * "Remind me": the card is locked `FOR SHARE` and read as upcoming in the transaction that writes,
   * so a start that links it (it takes the row `FOR UPDATE`) is either before this, and the answer is
   * "not there", or after it, and sees the reminder. False when the card is not upcoming.
   */
  async addReminder(id: string, userId: string, floor: Date): Promise<boolean> {
    return withDeadlockRetry(() =>
      this.prisma.$transaction(async (tx) => {
        const rows = await tx.$queryRaw<{ id: string }[]>`
          SELECT id FROM swipe_live_schedules
          WHERE id = ${id}::uuid AND live_id IS NULL AND starts_at > ${floor}::timestamptz
          FOR SHARE
        `;
        if (rows.length === 0) return false;
        await tx.swipeLiveReminder.createMany({
          data: [{ scheduleId: id, userId }],
          skipDuplicates: true,
        });
        return true;
      }),
    );
  }

  /** Takes a reminder back, under the same lock: once the card is linked the set is frozen. */
  async removeReminder(id: string, userId: string): Promise<void> {
    await withDeadlockRetry(() =>
      this.prisma.$transaction(async (tx) => {
        const rows = await tx.$queryRaw<{ id: string }[]>`
          SELECT id FROM swipe_live_schedules WHERE id = ${id}::uuid AND live_id IS NULL FOR SHARE
        `;
        if (rows.length === 0) return;
        await tx.swipeLiveReminder.deleteMany({ where: { scheduleId: id, userId } });
      }),
    );
  }

  /** The people who asked, a page after `afterUserId` in the order of their ids. */
  async remindersPage(
    scheduleId: string,
    afterUserId: string | null,
    take: number,
  ): Promise<string[]> {
    const rows = await this.prisma.swipeLiveReminder.findMany({
      where: { scheduleId, ...(afterUserId ? { userId: { gt: afterUserId } } : {}) },
      orderBy: { userId: 'asc' },
      take,
      select: { userId: true },
    });
    return rows.map((row) => row.userId);
  }

  /** Which of these people asked to be reminded about the card: one query. */
  async remindersAmong(scheduleId: string, userIds: string[]): Promise<Set<string>> {
    if (userIds.length === 0) return new Set();
    const rows = await this.prisma.swipeLiveReminder.findMany({
      where: { scheduleId, userId: { in: userIds } },
      select: { userId: true },
    });
    return new Set(rows.map((row) => row.userId));
  }

  /** The card a round has finished with (its reminders go with it). */
  async deleteLinked(scheduleId: string): Promise<void> {
    await this.prisma.swipeLiveSchedule.deleteMany({
      where: { id: scheduleId, liveId: { not: null } },
    });
  }

  /**
   * Cards linked by a Live claimed before `cut` (or never: a row that says nothing): their round was
   * cut by a restart. A round of this process claims after its start, so it is never in this set.
   */
  async deleteLinkedBefore(cut: Date): Promise<number> {
    return this.prisma.$executeRaw`
      DELETE FROM swipe_live_schedules s
      USING swipe_live_streams l
      WHERE l.id = s.live_id AND (l.start_notified_at IS NULL OR l.start_notified_at < ${cut}::timestamptz)
    `;
  }

  /**
   * The minute sweep: the cards nobody started an hour after their time, and the linked ones whose
   * Live is no longer on air (a round that was cut). One statement, so nothing is read again.
   */
  async sweep(overdueBefore: Date): Promise<number> {
    return this.prisma.$executeRaw`
      DELETE FROM swipe_live_schedules s
      WHERE (s.live_id IS NULL AND s.starts_at < ${overdueBefore}::timestamptz)
         OR (s.live_id IS NOT NULL AND NOT EXISTS (
              SELECT 1 FROM swipe_live_streams l WHERE l.id = s.live_id AND l.status = 'LIVE'
            ))
    `;
  }

  /** The team's list: the upcoming cards, soonest first, with who made them. */
  adminList(floor: Date, after: ScheduleCursor | undefined, take: number) {
    return this.prisma.swipeLiveSchedule.findMany({
      where: {
        liveId: null,
        startsAt: { gt: floor },
        ...(after
          ? {
              OR: [
                { startsAt: { gt: after.startsAt } },
                { startsAt: after.startsAt, id: { gt: after.id } },
              ],
            }
          : {}),
      },
      orderBy: [{ startsAt: 'asc' }, { id: 'asc' }],
      take,
      select: {
        id: true,
        title: true,
        startsAt: true,
        host: { select: { id: true, email: true, swipeProfile: { select: { nickname: true } } } },
      },
    });
  }

  /** The team's removal of an upcoming card (a linked one belongs to its round); its data for the record. */
  async adminRemove(id: string): Promise<{ id: string; hostId: string } | null> {
    const rows = await this.prisma.$queryRaw<{ id: string; host_id: string }[]>`
      DELETE FROM swipe_live_schedules WHERE id = ${id}::uuid AND live_id IS NULL RETURNING id, host_id
    `;
    return rows[0] ? { id: rows[0].id, hostId: rows[0].host_id } : null;
  }
}

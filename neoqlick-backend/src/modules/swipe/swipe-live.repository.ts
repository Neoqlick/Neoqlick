import { randomUUID } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import type {
  Prisma,
  SwipeFlashAudience,
  SwipeLiveSfuPhase,
  SwipeLiveStatus,
  SwipeLiveStream,
  SwipeReport,
  SwipeReportReason,
} from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { activeWhere } from '../adult/adult.repository.js';
import { lockAccounts, lockPair, withDeadlockRetry } from '../adult/pair-lock.js';
import { minorOpenWhere } from './swipe-flash.repository.js';
import { reportHistory } from './swipe-flash-mod.rules.js';
import {
  LIVE_ENDED_STATUSES,
  LIVE_LIST_MAX,
  LIVE_OPEN_STATUSES,
  LIVE_REPORT_WINDOW_MS,
  shouldEndLiveOnReport,
} from './swipe-live.rules.js';
import { SCHEDULE_LINK_WINDOW_MS } from './swipe-live-schedule.rules.js';
import { closeGuestsForEnd, guestsForSnapshot } from './swipe-live-guest.repository.js';
import {
  closeRecordingForEnd,
  createRecordingRow,
  holdRecordingForReport,
} from './swipe-live-recording.repository.js';
import { holdsRecording } from './swipe-live-recording.rules.js';
import { notSuspended } from './swipe.repository.js';

export interface LiveTranscriptLine {
  /** The comment's id (absent in snapshots written before the pin existed). */
  id?: string;
  from: string;
  text: string;
  at: string;
  /** A question the host showed on screen, not a comment: no pin, no report of a comment names it. */
  question?: true;
}

/** Whether a stored snapshot is of a moderator's report of a comment. */
export const hasCommentId = (snapshot: unknown): boolean =>
  typeof snapshot === 'object' &&
  snapshot !== null &&
  typeof (snapshot as { commentId?: unknown }).commentId === 'string';

export interface LiveReportSnapshot {
  streamId: string;
  title: string;
  audience: SwipeFlashAudience;
  hostNickname: string;
  startedAt: string;
  transcript: LiveTranscriptLine[];
  /** This report ended the Live at once (absent on reports made before the mark existed). */
  endedLive?: boolean;
  /** The people on camera when it was made and in the 30 minutes before (absent before guests existed). */
  guests?: { userId: string; nickname: string; from: string; to: string | null }[];
  /** A moderator's report of this comment line (the team's page marks it). */
  commentId?: string;
}

/**
 * What keeps a host from starting another Live: a NON_CONSENSUAL report that ended one of theirs and
 * that the team has not decided yet. It has no time limit, and a review-only report never counts.
 */
export function nonConsensualEndWhere(hostId: string): Prisma.SwipeReportWhereInput {
  return {
    reportedId: hostId,
    about: 'LIVE',
    reason: 'NON_CONSENSUAL',
    status: 'OPEN',
    liveSnapshot: { path: ['endedLive'], equals: true },
  };
}

/**
 * What a host must be to be on air: active, not suspended (shared or in Swipe), with a nickname
 * and no open MINOR report from another source. One definition for the list, the checks and the sweep.
 * A MINOR report about a Live (`about: LIVE`) is ignored here: its effect was decided when it was
 * filed (an immediate end, or review only), so a review-only one must not take the Live off air.
 * Starting a Live keeps refusing a host with any open MINOR report (the publishing rule).
 */
export function liveHostWhere(now: Date): Prisma.UserWhereInput {
  return {
    isActive: true,
    adultSuspensions: { none: activeWhere(now) },
    swipeReportsGot: { none: { ...minorOpenWhere(now), about: { not: 'LIVE' } } },
    swipeProfile: { is: { nickname: { not: null }, ...notSuspended(now) } },
  };
}

/** What a viewer must be to stay in a Live: active, not suspended, with a nickname. */
export function liveViewerWhere(now: Date): Prisma.UserWhereInput {
  return {
    isActive: true,
    adultSuspensions: { none: activeWhere(now) },
    swipeProfile: { is: { nickname: { not: null }, ...notSuspended(now) } },
  };
}

/** A Live of any status, for the checks and the reports. */
export interface LiveRowAny {
  id: string;
  hostId: string;
  title: string;
  audience: SwipeFlashAudience;
  status: SwipeLiveStatus;
  startedAt: Date;
  endedAt: Date | null;
  reviewedAt: Date | null;
  /** Set when the Live runs on the SFU (its room is the Live's id); null: the mesh. */
  sfuRoom: string | null;
}

/** What the room counted since it last wrote: increments, never totals. */
export interface LiveCounts {
  hearts: number;
  comments: number;
}

export const NO_COUNTS: LiveCounts = { hearts: 0, comments: 0 };

const summaryLogger = new Logger('SwipeLiveSummary');

/**
 * Runs one write of the summary under a savepoint of the ending transaction: if it fails the
 * transaction goes on and the Live still ends (the summary is never worth a Live that cannot end).
 */
async function guarded(
  tx: Prisma.TransactionClient,
  what: 'people and matches' | 'hearts and comments' | 'recording',
  write: () => Promise<unknown>,
): Promise<boolean> {
  await tx.$executeRaw`SAVEPOINT live_summary`;
  try {
    await write();
    await tx.$executeRaw`RELEASE SAVEPOINT live_summary`;
    return true;
  } catch (error) {
    await tx.$executeRaw`ROLLBACK TO SAVEPOINT live_summary`;
    // The name only: a database error can carry the values of its query.
    const name = error instanceof Error ? error.name : 'unknown error';
    summaryLogger.warn(`A Live ended without its ${what}: ${name}`);
    return false;
  }
}

/**
 * The numbers of the summary that the end writes, in the transaction that ends the Live. People who
 * really connected: an event of the SFU was applied to the identity (`event_at`) or the minute
 * reconcile saw them in the room (`connected`); a ticket nobody used is neither, the host is left
 * out, and a person who was removed after they came still counts (they came). A guest is one row
 * with the person's viewer row, so counts once. New matches: those with the host on either side made
 * from the moment the Live started (a practice that went on air starts then) to its end. The room's
 * increments are added in a write of their own; the answer says whether they were kept.
 */
export async function writeEndTally(
  tx: Prisma.TransactionClient,
  id: string,
  endedAt: Date,
  counts: LiveCounts,
): Promise<boolean> {
  await guarded(
    tx,
    'people and matches',
    () => tx.$executeRaw`
      UPDATE swipe_live_streams s SET
        watchers = (
          SELECT count(*) FROM swipe_live_attendance a
          WHERE a.stream_id = s.id AND a.user_id <> s.host_id AND (a.event_at IS NOT NULL OR a.connected)
        )::int,
        new_matches = (
          SELECT count(*) FROM swipe_matches m
          WHERE (m.user_a_id = s.host_id OR m.user_b_id = s.host_id)
            AND m.created_at >= s.started_at AND m.created_at <= ${endedAt}::timestamptz
        )::int
      WHERE s.id = ${id}::uuid
    `,
  );
  if (counts.hearts === 0 && counts.comments === 0) return true;
  return guarded(
    tx,
    'hearts and comments',
    () => tx.$executeRaw`
      UPDATE swipe_live_streams
      SET hearts = hearts + ${counts.hearts}::int, comments = comments + ${counts.comments}::int
      WHERE id = ${id}::uuid
    `,
  );
}

/** What ending a Live writes (only while the row is still LIVE). */
export interface EndLiveWrite {
  /** Only the host's own Live (a host ending it from REST or the room). */
  hostId?: string;
  status: 'ENDED' | 'ENDED_BY_TEAM';
  endReason?: string;
  /** The team's decision counts as a review. */
  reviewed?: boolean;
  now: Date;
  /**
   * An SFU Live ended by the clock: only if it is still in this phase since before `before`, decided
   * in the same statement as the write (a host who published meanwhile keeps the Live).
   */
  sfuGuard?: { phase: SwipeLiveSfuPhase; before: Date };
  /** What the room counted and has not written: added to the row in the same transaction. */
  counts?: LiveCounts;
}

export interface EndedLive {
  id: string;
  hostId: string;
  title: string;
  /** The row was a practice and is gone: its room is closed by whoever got this, not asked from the row. */
  practice: boolean;
  /** The room's increments were written with the end (false: the caller keeps them, nothing was added). */
  counted: boolean;
}

/** A shared Live as a card needs it. */
export interface ShareRow {
  id: string;
  hostId: string;
  title: string;
  audience: SwipeFlashAudience;
  status: 'LIVE' | 'ENDED' | 'ENDED_BY_TEAM';
  sfuRoom: string | null;
  host: {
    swipeProfile: { nickname: string | null } | null;
    adultVerification: { status: string } | null;
    swipePhotos: { id: string }[];
  };
}

export interface LiveRowWithHost {
  id: string;
  /** `PRACTICE` only in the host's own card (the one reader that asks for it). */
  status?: SwipeLiveStatus;
  hostId: string;
  title: string;
  audience: SwipeFlashAudience;
  viewerCount: number;
  peakViewers: number;
  startedAt: Date;
  reviewedAt: Date | null;
  /** Set when the Live runs on the SFU (its room is the Live's id); null: the mesh. */
  sfuRoom: string | null;
  /** The people on camera now (only the team's list asks for them). */
  guests?: { user: { swipeProfile: { nickname: string | null } | null } }[];
  host: {
    id: string;
    email: string;
    swipeProfile: { nickname: string | null } | null;
    adultVerification: { status: string } | null;
    swipePhotos: { id: string }[];
  };
}

@Injectable()
export class SwipeLiveRepository {
  constructor(private readonly prisma: PrismaService) {}

  findProfile(userId: string) {
    return this.prisma.swipeProfile.findUnique({ where: { userId } });
  }

  /**
   * Creates a new Live (or a practice) if the host does not already have one on air and is not held.
   * Under the lock of the host's profile and in this order: the Lives on air are counted, the held
   * case is checked, the host's open practice is deleted and the row is made. A refused start deletes
   * nothing. The id of the practice it deleted is returned: its room is closed by the caller.
   */
  async createStream(
    input: {
      hostId: string;
      title: string;
      audience: SwipeFlashAudience;
      sfu?: boolean;
      practice?: boolean;
      /** The Live is recorded (the caller checked the disk and the folder); never for a practice. */
      record?: boolean;
    },
    now: Date,
  ): Promise<
    | { stream: SwipeLiveStream; replaced: string | null; recorded: boolean }
    | { active: true }
    | { held: true }
  > {
    return withDeadlockRetry(() =>
      this.prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT 1 FROM users WHERE id = ${input.hostId}::uuid FOR KEY SHARE`;
        await tx.$queryRaw`SELECT 1 FROM swipe_profiles WHERE user_id = ${input.hostId}::uuid FOR UPDATE`;

        // A practice is not on air: it never counts, so a reload meets no LIVE_ACTIVE with nothing to close.
        const activeCount = await tx.swipeLiveStream.count({
          where: { hostId: input.hostId, status: 'LIVE' },
        });
        if (activeCount > 0) return { active: true as const };

        // After the count, on purpose: the report ends the Live and is written in one commit, so a
        // start that no longer sees the Live on air sees the report.
        const heldCount = await tx.swipeReport.count({
          where: nonConsensualEndWhere(input.hostId),
        });
        if (heldCount > 0) return { held: true as const };

        // Only now, so a refused start leaves the practice alone.
        const gone = await tx.$queryRaw<{ id: string }[]>`
          DELETE FROM swipe_live_streams
          WHERE host_id = ${input.hostId}::uuid AND status = 'PRACTICE'
          RETURNING id
        `;

        // An SFU row: its room is named with its own id, and the host has 60 s to publish.
        const id = randomUUID();
        const stream = await tx.swipeLiveStream.create({
          data: {
            id,
            hostId: input.hostId,
            title: input.title,
            audience: input.audience,
            status: input.practice ? 'PRACTICE' : 'LIVE',
            startedAt: now,
            ...(input.sfu ? { sfuRoom: id, sfuPhase: 'STARTING', sfuPhaseAt: now } : {}),
          },
        });
        // The row of the recording is made with the Live, or not at all (five at once at most).
        const recorded =
          input.record === true && !input.practice
            ? await createRecordingRow(tx, { streamId: id, hostId: input.hostId, now })
            : false;
        return { stream, replaced: gone[0]?.id ?? null, recorded };
      }),
    );
  }

  /**
   * `go`: a practice becomes the Live, in one transaction with the lock order of `createStream`.
   * `null` when there is no such practice or Live of the host (or it ended meanwhile); `already` when
   * it is a Live on air already (a second tap, a lost answer); `held` after a non-consensual end.
   */
  async goLive(
    id: string,
    hostId: string,
    now: Date,
    record = false,
  ): Promise<
    { stream: SwipeLiveStream; already: boolean; recorded: boolean } | { held: true } | null
  > {
    return withDeadlockRetry(() =>
      this.prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT 1 FROM users WHERE id = ${hostId}::uuid FOR KEY SHARE`;
        await tx.$queryRaw`SELECT 1 FROM swipe_profiles WHERE user_id = ${hostId}::uuid FOR UPDATE`;
        const row = await tx.swipeLiveStream.findFirst({ where: { id, hostId } });
        if (!row) return null;
        if (row.status === 'LIVE') return { stream: row, already: true, recorded: false };
        if (row.status !== 'PRACTICE') return null;
        if ((await tx.swipeReport.count({ where: nonConsensualEndWhere(hostId) })) > 0) {
          return { held: true as const };
        }
        // Conditional on the practice: an end or the cap that won the row leaves nothing to write.
        const { count } = await tx.swipeLiveStream.updateMany({
          where: { id, hostId, status: 'PRACTICE' },
          data: { status: 'LIVE', startedAt: now, viewerCount: 0, peakViewers: 0 },
        });
        if (count === 0) return null;
        const stream = await tx.swipeLiveStream.findUnique({ where: { id } });
        const recorded = record
          ? await createRecordingRow(tx, { streamId: id, hostId, now })
          : false;
        return stream ? { stream, already: false, recorded } : null;
      }),
    );
  }

  /** Whether the row is a practice now. */
  async isPractice(id: string): Promise<boolean> {
    return (await this.prisma.swipeLiveStream.count({ where: { id, status: 'PRACTICE' } })) > 0;
  }

  /**
   * The practices that reached their technical cap, deleted in one write and returned: whoever got
   * an id closes its room (the row that would say it was on the SFU is gone).
   */
  async deleteExpiredPractices(cutoff: Date): Promise<string[]> {
    const rows = await this.prisma.$queryRaw<{ id: string }[]>`
      DELETE FROM swipe_live_streams
      WHERE status = 'PRACTICE' AND started_at <= ${cutoff}
      RETURNING id
    `;
    return rows.map((row) => row.id);
  }

  /**
   * Claims the announcement of a Live's start and links the host's schedule: one transaction, the
   * Live first and then the schedule (the order of everything that touches both), inside the retry
   * of a deadlock because an account's deletion touches the same tables. The first write is
   * conditional, so only the first caller gets the Live (a repeated event, a return of the host or a
   * second process get null); only a Live that is on air and runs on the SFU, never a mesh row. If
   * it was won, the host's nearest upcoming schedule within an hour of now, before or after, takes
   * the Live's id and the Live takes its title when it has none; the schedule's reminders are
   * frozen from then on (their routes lock the row and demand it is not linked). The schedule's id
   * is returned for the round, which deletes it when it ends.
   */
  async claimStartNotified(
    id: string,
    now: Date,
  ): Promise<{ hostId: string; audience: SwipeFlashAudience; scheduleId: string | null } | null> {
    return withDeadlockRetry(() =>
      this.prisma.$transaction(async (tx) => {
        const rows = await tx.$queryRaw<{ host_id: string; audience: SwipeFlashAudience }[]>`
          UPDATE swipe_live_streams
          SET start_notified_at = ${now}
          WHERE id = ${id}::uuid
            AND start_notified_at IS NULL
            AND status = 'LIVE'
            AND sfu_room IS NOT NULL
          RETURNING host_id, audience
        `;
        const row = rows[0];
        if (!row) return null;
        const from = new Date(now.getTime() - SCHEDULE_LINK_WINDOW_MS);
        const to = new Date(now.getTime() + SCHEDULE_LINK_WINDOW_MS);
        const schedules = await tx.$queryRaw<{ id: string; title: string }[]>`
          SELECT id, title FROM swipe_live_schedules
          WHERE host_id = ${row.host_id}::uuid
            AND live_id IS NULL
            AND starts_at BETWEEN ${from}::timestamptz AND ${to}::timestamptz
          ORDER BY abs(extract(epoch FROM (starts_at - ${now}::timestamptz))), id
          LIMIT 1
          FOR UPDATE
        `;
        const schedule = schedules[0];
        if (!schedule) return { hostId: row.host_id, audience: row.audience, scheduleId: null };
        await tx.$executeRaw`
          UPDATE swipe_live_schedules SET live_id = ${id}::uuid WHERE id = ${schedule.id}::uuid
        `;
        if (schedule.title !== '') {
          await tx.$executeRaw`
            UPDATE swipe_live_streams SET title = ${schedule.title} WHERE id = ${id}::uuid AND title = ''
          `;
        }
        return { hostId: row.host_id, audience: row.audience, scheduleId: schedule.id };
      }),
    );
  }

  /** The Live as it is now when it is still on air and its host is in good standing; else null. */
  stillOnAir(
    id: string,
    now: Date,
  ): Promise<{ hostId: string; audience: SwipeFlashAudience } | null> {
    return this.prisma.swipeLiveStream.findFirst({
      where: { id, status: 'LIVE', host: liveHostWhere(now) },
      select: { hostId: true, audience: true },
    });
  }

  /** A page of the host's matches, after `afterId` (the match's id), oldest id first. */
  async matchesPage(
    hostId: string,
    afterId: string | null,
    take: number,
  ): Promise<{ id: string; partnerId: string }[]> {
    const rows = await this.prisma.swipeMatch.findMany({
      where: {
        OR: [{ userAId: hostId }, { userBId: hostId }],
        ...(afterId ? { id: { gt: afterId } } : {}),
      },
      orderBy: { id: 'asc' },
      take,
      select: { id: true, userAId: true, userBId: true },
    });
    return rows.map((row) => ({
      id: row.id,
      partnerId: row.userAId === hostId ? row.userBId : row.userAId,
    }));
  }

  /** Whether the comments of a Live on air are open; `null` when it is not on air. */
  async commentsOnOf(id: string): Promise<boolean | null> {
    const row = await this.prisma.swipeLiveStream.findFirst({
      where: { id, status: { in: [...LIVE_OPEN_STATUSES] } },
      select: { commentsOn: true },
    });
    return row ? row.commentsOn : null;
  }

  async setCommentsOn(id: string, hostId: string, on: boolean): Promise<void> {
    await this.prisma.swipeLiveStream.updateMany({
      where: { id, hostId, status: { in: [...LIVE_OPEN_STATUSES] } },
      data: { commentsOn: on },
    });
  }

  /**
   * A Live on air; a practice only when its host asks (`askerId`), for anyone else it is not there.
   */
  findActiveById(id: string, askerId?: string): Promise<LiveRowWithHost | null> {
    return this.prisma.swipeLiveStream.findFirst({
      where: {
        id,
        OR: [
          { status: 'LIVE' },
          ...(askerId ? [{ status: 'PRACTICE' as const, hostId: askerId }] : []),
        ],
      },
      select: {
        id: true,
        status: true,
        hostId: true,
        title: true,
        audience: true,
        viewerCount: true,
        peakViewers: true,
        startedAt: true,
        reviewedAt: true,
        sfuRoom: true,
        host: {
          select: {
            id: true,
            email: true,
            swipeProfile: { select: { nickname: true } },
            adultVerification: { select: { status: true } },
            swipePhotos: {
              where: { status: 'LIVE', inAlbum: false },
              orderBy: { createdAt: 'desc' },
              take: 1,
              select: { id: true },
            },
          },
        },
      },
    });
  }

  /** Lists currently active streams whose hosts are in good standing and not blocked by/blocking `viewerId`. */
  async listActiveForViewer(
    viewerId: string,
    now: Date,
  ): Promise<{
    streams: LiveRowWithHost[];
    matchHostIds: Set<string>;
  }> {
    const [blocks, matches] = await Promise.all([
      this.prisma.swipeBlock.findMany({
        where: { OR: [{ blockerId: viewerId }, { blockedId: viewerId }] },
        select: { blockerId: true, blockedId: true },
      }),
      this.prisma.swipeMatch.findMany({
        where: { OR: [{ userAId: viewerId }, { userBId: viewerId }] },
        select: { userAId: true, userBId: true },
      }),
    ]);

    const blockedIds = new Set<string>();
    for (const row of blocks) {
      blockedIds.add(row.blockerId === viewerId ? row.blockedId : row.blockerId);
    }
    const matchHostIds = new Set<string>();
    for (const row of matches) {
      matchHostIds.add(row.userAId === viewerId ? row.userBId : row.userAId);
    }

    const streams = await this.prisma.swipeLiveStream.findMany({
      where: {
        status: 'LIVE',
        ...(blockedIds.size > 0 ? { hostId: { notIn: [...blockedIds] } } : {}),
        host: liveHostWhere(now),
        OR: [
          { hostId: viewerId },
          { audience: 'DECK' },
          ...(matchHostIds.size > 0
            ? [{ audience: 'MATCHES' as const, hostId: { in: [...matchHostIds] } }]
            : []),
        ],
      },
      orderBy: [{ viewerCount: 'desc' }, { startedAt: 'desc' }],
      take: LIVE_LIST_MAX,
      select: {
        id: true,
        hostId: true,
        title: true,
        audience: true,
        viewerCount: true,
        peakViewers: true,
        startedAt: true,
        reviewedAt: true,
        sfuRoom: true,
        host: {
          select: {
            id: true,
            email: true,
            swipeProfile: { select: { nickname: true } },
            adultVerification: { select: { status: true } },
            swipePhotos: {
              where: { status: 'LIVE', inAlbum: false },
              orderBy: { createdAt: 'desc' },
              take: 1,
              select: { id: true },
            },
          },
        },
      },
    });

    return { streams, matchHostIds };
  }

  /** The Lives on air of these hosts (at most one each): the ring on avatars asks for a page at once. */
  activeOfHosts(
    hostIds: string[],
  ): Promise<{ id: string; hostId: string; audience: SwipeFlashAudience }[]> {
    return this.prisma.swipeLiveStream.findMany({
      where: { status: 'LIVE', hostId: { in: hostIds } },
      select: { id: true, hostId: true, audience: true },
    });
  }

  /** Which of `ids` are matched with `userId`. */
  async matchedAmong(userId: string, ids: string[]): Promise<Set<string>> {
    if (ids.length === 0) return new Set();
    const rows = await this.prisma.swipeMatch.findMany({
      where: {
        OR: [
          { userAId: userId, userBId: { in: ids } },
          { userBId: userId, userAId: { in: ids } },
        ],
      },
      select: { userAId: true, userBId: true },
    });
    return new Set(rows.map((row) => (row.userAId === userId ? row.userBId : row.userAId)));
  }

  async isBlockedBetween(a: string, b: string): Promise<boolean> {
    const count = await this.prisma.swipeBlock.count({
      where: {
        OR: [
          { blockerId: a, blockedId: b },
          { blockerId: b, blockedId: a },
        ],
      },
    });
    return count > 0;
  }

  async isMatchBetween(a: string, b: string): Promise<boolean> {
    const [userAId, userBId] = a < b ? [a, b] : [b, a];
    const match = await this.prisma.swipeMatch.findUnique({
      where: { userAId_userBId: { userAId, userBId } },
      select: { id: true },
    });
    return match !== null;
  }

  async updateViewerCount(streamId: string, count: number): Promise<void> {
    await this.prisma.$executeRaw`
      UPDATE swipe_live_streams
      SET viewer_count = ${count},
          peak_viewers = GREATEST(peak_viewers, ${count})
      WHERE id = ${streamId}::uuid AND status = 'LIVE'
    `;
  }

  /** A Live of any status but a practice, which is nobody's to report: not found. */
  findAnyById(id: string): Promise<LiveRowAny | null> {
    return this.prisma.swipeLiveStream.findFirst({
      where: { id, status: { not: 'PRACTICE' } },
      select: {
        id: true,
        hostId: true,
        title: true,
        audience: true,
        status: true,
        startedAt: true,
        endedAt: true,
        reviewedAt: true,
        sfuRoom: true,
      },
    });
  }

  /** The rows of shared Lives, on air or ended, with what a card shows of the host: one query. */
  async findForShare(ids: string[]): Promise<ShareRow[]> {
    const rows = await this.prisma.swipeLiveStream.findMany({
      // A practice is nobody's card, the host's included: it is not found, so `unavailable`.
      where: { id: { in: ids }, status: { not: 'PRACTICE' } },
      select: {
        id: true,
        hostId: true,
        title: true,
        audience: true,
        status: true,
        sfuRoom: true,
        host: {
          select: {
            swipeProfile: { select: { nickname: true } },
            adultVerification: { select: { status: true } },
            swipePhotos: {
              where: { status: 'LIVE', inAlbum: false },
              orderBy: { createdAt: 'desc' },
              take: 1,
              select: { id: true },
            },
          },
        },
      },
    });
    // The filter above leaves no practice: the narrower type is true.
    return rows as ShareRow[];
  }

  async isHostOf(id: string, userId: string): Promise<boolean> {
    return (await this.prisma.swipeLiveStream.count({ where: { id, hostId: userId } })) > 0;
  }

  async hostAllowed(hostId: string, now: Date): Promise<boolean> {
    return (await this.prisma.user.count({ where: { id: hostId, ...liveHostWhere(now) } })) > 0;
  }

  async allowedHosts(ids: string[], now: Date): Promise<Set<string>> {
    if (ids.length === 0) return new Set();
    const rows = await this.prisma.user.findMany({
      where: { id: { in: ids }, ...liveHostWhere(now) },
      select: { id: true },
    });
    return new Set(rows.map((row) => row.id));
  }

  async allowedViewers(ids: string[], now: Date): Promise<Set<string>> {
    if (ids.length === 0) return new Set();
    const rows = await this.prisma.user.findMany({
      where: { id: { in: ids }, ...liveViewerWhere(now) },
      select: { id: true },
    });
    return new Set(rows.map((row) => row.id));
  }

  /** The Lives on air now, for the sweep. */
  activeStreams(): Promise<
    { id: string; hostId: string; startedAt: Date; sfuRoom?: string | null }[]
  > {
    return this.prisma.swipeLiveStream.findMany({
      where: { status: { in: [...LIVE_OPEN_STATUSES] } },
      select: { id: true, hostId: true, startedAt: true, sfuRoom: true },
      take: 1000,
    });
  }

  async activeIdsOfHost(hostId: string): Promise<string[]> {
    const rows = await this.prisma.swipeLiveStream.findMany({
      where: { hostId, status: { in: [...LIVE_OPEN_STATUSES] } },
      select: { id: true },
    });
    return rows.map((row) => row.id);
  }

  /** Mesh Lives past their time. A Live on the SFU has no limit of duration. */
  async expiredMeshIds(cutoff: Date): Promise<string[]> {
    const rows = await this.prisma.swipeLiveStream.findMany({
      where: { status: 'LIVE', sfuRoom: null, startedAt: { lte: cutoff } },
      select: { id: true },
      take: 100,
    });
    return rows.map((row) => row.id);
  }

  /**
   * The one write that ends a Live, decided under the row's lock: a practice is deleted, a Live on
   * air is written, anything else is left alone. `null` when there was nothing to end (it was not
   * the host's, the clock's phase guard no longer holds, or it ended already). It never reads the row
   * again, so an end or the cap can never act on a Live that has just become real.
   */
  async endLive(id: string, write: EndLiveWrite): Promise<EndedLive | null> {
    // One transaction: the row that ends takes the stream's lock, and the open turns of guests are
    // closed with it, so no promotion can slip in between (it waits for this lock and finds the end).
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM swipe_live_streams WHERE id = ${id}::uuid FOR UPDATE`;
      const row = await tx.swipeLiveStream.findUnique({
        where: { id },
        select: {
          id: true,
          hostId: true,
          title: true,
          status: true,
          sfuPhase: true,
          sfuPhaseAt: true,
        },
      });
      if (!row) return null;
      if (write.hostId && row.hostId !== write.hostId) return null;
      if (
        write.sfuGuard &&
        (row.sfuPhase !== write.sfuGuard.phase ||
          row.sfuPhaseAt === null ||
          row.sfuPhaseAt.getTime() > write.sfuGuard.before.getTime())
      ) {
        return null;
      }
      const summary = { id: row.id, hostId: row.hostId, title: row.title };
      if (row.status === 'PRACTICE') {
        await tx.swipeLiveStream.delete({ where: { id } });
        return { ...summary, practice: true, counted: true };
      }
      if (row.status !== 'LIVE') return null;
      await tx.swipeLiveStream.update({
        where: { id },
        data: {
          status: write.status,
          endedAt: write.now,
          viewerCount: 0,
          ...(write.reviewed ? { reviewedAt: write.now } : {}),
          ...(write.endReason ? { endReason: write.endReason.slice(0, 300) } : {}),
        },
      });
      await closeGuestsForEnd(tx, id, write.now);
      // A failure here leaves the row RECORDING: the minute sweep moves it on, and the Live still ends.
      await guarded(tx, 'recording', () =>
        closeRecordingForEnd(tx, id, write.now, write.status === 'ENDED_BY_TEAM'),
      );
      const counted = await writeEndTally(tx, id, write.now, write.counts ?? NO_COUNTS);
      return { ...summary, practice: false, counted };
    });
  }

  /**
   * Adds what the room counted to the row, whatever its status: an increment that commutes with
   * every other, so each one written once makes the sum right across restarts and processes.
   */
  async addCounts(id: string, counts: LiveCounts): Promise<void> {
    if (counts.hearts === 0 && counts.comments === 0) return;
    await this.prisma.$executeRaw`
      UPDATE swipe_live_streams
      SET hearts = hearts + ${counts.hearts}::int, comments = comments + ${counts.comments}::int
      WHERE id = ${id}::uuid
    `;
  }

  /** The summary of an ended Live of this host (a practice has none: its row is gone); else null. */
  summaryOf(id: string, hostId: string) {
    return this.prisma.swipeLiveStream.findFirst({
      where: { id, hostId, status: { in: [...LIVE_ENDED_STATUSES] } },
      select: {
        startedAt: true,
        endedAt: true,
        watchers: true,
        peakViewers: true,
        hearts: true,
        comments: true,
        newMatches: true,
      },
    });
  }

  /** Which of `ids` have a block with `userId`, either way: one query. */
  async blockedAmong(userId: string, ids: string[]): Promise<Set<string>> {
    if (ids.length === 0) return new Set();
    const rows = await this.prisma.swipeBlock.findMany({
      where: {
        OR: [
          { blockerId: userId, blockedId: { in: ids } },
          { blockedId: userId, blockerId: { in: ids } },
        ],
      },
      select: { blockerId: true, blockedId: true },
    });
    return new Set(rows.map((row) => (row.blockerId === userId ? row.blockedId : row.blockerId)));
  }

  /**
   * Reports a live stream in strict lock order (pair, accounts, the stream), capturing metadata and
   * the chat transcript. The row is read again inside the lock: whether the report ends the Live
   * at once is decided there, from its state then and the dismissed history (`mayEnd`: only an
   * attendee who was not kicked or blocked, for a serious reason).
   */
  async reportLiveStream(
    input: {
      reporterId: string;
      streamId: string;
      reason: SwipeReportReason;
      details: string | null;
      transcript: LiveTranscriptLine[];
      mayEnd: boolean;
      /** A moderator's report of a comment: the line and its author (the person reported). */
      comment?: { id: string; authorId: string };
    },
    now: Date,
  ): Promise<{
    report: SwipeReport;
    hostId: string;
    hostNickname: string;
    /** Who the report is about: the host, or the author of the comment. */
    reportedId: string;
    reportedNickname: string;
    ended: boolean;
    /** The Live goes on after this report. */
    onAir: boolean;
  } | null> {
    const initial = await this.prisma.swipeLiveStream.findFirst({
      where: { id: input.streamId, status: { not: 'PRACTICE' } },
      select: { hostId: true },
    });
    if (!initial || initial.hostId === input.reporterId) return null;

    return withDeadlockRetry(() =>
      this.prisma.$transaction(async (tx) => {
        await lockPair(tx, input.reporterId, initial.hostId);
        // A report of a comment is also about its author: their pair, then the accounts (the one order).
        const authorId = input.comment?.authorId;
        const alsoAuthor = authorId !== undefined && authorId !== initial.hostId;
        if (alsoAuthor) await lockPair(tx, input.reporterId, authorId);
        if (!(await lockAccounts(tx, input.reporterId, initial.hostId))) return null;
        // A deleted author has no account to report: the same 404 as a comment that is not there.
        if (alsoAuthor && !(await lockAccounts(tx, input.reporterId, authorId))) return null;
        await tx.$queryRaw`SELECT 1 FROM swipe_live_streams WHERE id = ${input.streamId}::uuid FOR UPDATE`;

        const stream = await tx.swipeLiveStream.findUnique({
          where: { id: input.streamId },
          select: {
            id: true,
            hostId: true,
            title: true,
            audience: true,
            status: true,
            startedAt: true,
            reviewedAt: true,
            host: { select: { swipeProfile: { select: { nickname: true } } } },
          },
        });
        if (!stream || stream.status === 'PRACTICE' || stream.hostId !== initial.hostId)
          return null;

        const hostNickname = stream.host.swipeProfile?.nickname ?? '—';
        let ending = false;
        if (input.mayEnd && !input.comment) {
          // Only the rows the rule reads: this reporter's dismissed reports on any Live of this
          // host, and every dismissed report on this Live. Both sets are small and complete.
          const dismissed = await tx.swipeReport.findMany({
            where: {
              about: 'LIVE',
              reportedId: stream.hostId,
              status: 'DISMISSED',
              OR: [
                { reporterId: input.reporterId },
                { liveSnapshot: { path: ['streamId'], equals: stream.id } },
              ],
            },
            select: { reporterId: true, reason: true, liveSnapshot: true },
          });
          const history = reportHistory(
            // A report of a comment is a report of that person's line, not of the Live.
            dismissed
              .filter((row) => !hasCommentId(row.liveSnapshot))
              .map((row) => ({
                reporterId: row.reporterId,
                reason: row.reason,
                sameCase:
                  (row.liveSnapshot as { streamId?: unknown } | null)?.streamId === stream.id,
              })),
            input.reporterId,
            input.reason,
          );
          ending = shouldEndLiveOnReport(stream, input.reason, history, now);
        }

        const snapshot: LiveReportSnapshot = {
          streamId: stream.id,
          title: stream.title,
          audience: stream.audience,
          hostNickname,
          startedAt: stream.startedAt.toISOString(),
          transcript: input.transcript,
          endedLive: ending,
          guests: await guestsForSnapshot(tx, stream.id, now, LIVE_REPORT_WINDOW_MS),
          ...(input.comment ? { commentId: input.comment.id } : {}),
        };
        const reportedId = input.comment?.authorId ?? stream.hostId;
        const reportedNickname =
          reportedId === stream.hostId
            ? hostNickname
            : ((
                await tx.swipeProfile.findUnique({
                  where: { userId: reportedId },
                  select: { nickname: true },
                })
              )?.nickname ?? '—');

        const report = await tx.swipeReport.create({
          data: {
            reporterId: input.reporterId,
            reportedId,
            about: 'LIVE',
            reason: input.reason,
            details: input.details,
            liveSnapshot: snapshot as unknown as Prisma.InputJsonValue,
            createdAt: now,
          },
        });

        // A serious report of the Live or its host holds its recording, whatever state it is in (a report of
        // a comment never does: comments are not in the recording). Not guarded: evidence is not optional.
        if (holdsRecording(input.reason, Boolean(input.comment))) {
          await holdRecordingForReport(tx, stream.id, now);
        }
        let ended = false;
        if (ending) {
          const { count } = await tx.swipeLiveStream.updateMany({
            where: { id: stream.id, status: 'LIVE' },
            data: {
              status: 'ENDED_BY_TEAM',
              endedAt: now,
              viewerCount: 0,
              endReason: 'Automatic precaution pending review',
            },
          });
          ended = count > 0;
          if (ended) {
            await closeGuestsForEnd(tx, stream.id, now);
            await guarded(tx, 'recording', () => closeRecordingForEnd(tx, stream.id, now, true));
            await writeEndTally(tx, stream.id, now, NO_COUNTS);
          }
        }

        const onAir = stream.status === 'LIVE' && !ended;
        return {
          report,
          hostId: stream.hostId,
          hostNickname,
          reportedId,
          reportedNickname,
          ended,
          onAir,
        };
      }),
    );
  }

  // ---- Admin live moderation ---------------------------------------------------------------------

  listLiveAdmin(): Promise<LiveRowWithHost[]> {
    return this.prisma.swipeLiveStream.findMany({
      where: { status: 'LIVE' },
      orderBy: [{ reviewedAt: { sort: 'asc', nulls: 'first' } }, { startedAt: 'desc' }],
      take: 200,
      select: {
        guests: {
          where: { endedAt: null },
          orderBy: { slot: 'asc' },
          select: { user: { select: { swipeProfile: { select: { nickname: true } } } } },
        },
        id: true,
        hostId: true,
        title: true,
        audience: true,
        viewerCount: true,
        peakViewers: true,
        startedAt: true,
        reviewedAt: true,
        sfuRoom: true,
        host: {
          select: {
            id: true,
            email: true,
            swipeProfile: { select: { nickname: true } },
            adultVerification: { select: { status: true } },
            swipePhotos: {
              where: { status: 'LIVE', inAlbum: false },
              orderBy: { createdAt: 'desc' },
              take: 1,
              select: { id: true },
            },
          },
        },
      },
    });
  }

  async markReviewedAdmin(id: string, now: Date): Promise<{ id: string; hostId: string } | null> {
    const existing = await this.prisma.swipeLiveStream.findFirst({
      where: { id, status: 'LIVE' },
      select: { id: true, hostId: true },
    });
    if (!existing) return null;
    const { count } = await this.prisma.swipeLiveStream.updateMany({
      where: { id: existing.id, status: 'LIVE' },
      data: { reviewedAt: now },
    });
    return count > 0 ? existing : null;
  }

  /** Deletes ended Live metadata rows older than 30 days (reports keep their own snapshot). */
  async deleteOldEnded(before: Date): Promise<number> {
    const { count } = await this.prisma.swipeLiveStream.deleteMany({
      where: { status: { in: [...LIVE_ENDED_STATUSES] }, endedAt: { lte: before } },
    });
    return count;
  }
}

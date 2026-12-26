import { Injectable } from '@nestjs/common';
import type { Prisma, SwipeLiveRecording } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import {
  HOLDING_REASON_LIST,
  LIVE_REC_ASKS_MAX,
  LIVE_REC_ASK_WAIT_MS,
  LIVE_REC_DELETE_AFTER_END_MS,
  LIVE_REC_JOINING_MAX_MS,
  LIVE_REC_KEEP_MS,
  LIVE_REC_RELEASE_KEEP_MS,
  LIVE_RECORDINGS_MAX,
} from './swipe-live-recording.rules.js';

type Db = Prisma.TransactionClient;

// ---- Writes that belong to another transaction ---------------------------------------------------

/**
 * The row of a Live that goes on air with `record` (the start's transaction, or `go`'s): only while
 * fewer than `LIVE_RECORDINGS_MAX` rows are RECORDING, counted under one lock for every Live so two
 * starts never take the same last place. Returns whether the row was made.
 */
export async function createRecordingRow(
  tx: Db,
  input: { streamId: string; hostId: string; now: Date },
): Promise<boolean> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('swipe-live-recordings'))`;
  const running = await tx.swipeLiveRecording.count({ where: { status: 'RECORDING' } });
  if (running >= LIVE_RECORDINGS_MAX) return false;
  await tx.swipeLiveRecording.create({
    data: {
      streamId: input.streamId,
      hostId: input.hostId,
      createdAt: input.now,
    },
  });
  return true;
}

/**
 * The one place a Live's end reaches its recording, called by both writes that end a Live
 * (`endLive` and the serious report's own transaction): the row waits to be joined, with the end,
 * the expiry and, when the team ended the Live (or a report did), the hold. The flag goes false too.
 */
export async function closeRecordingForEnd(
  tx: Db,
  streamId: string,
  now: Date,
  held: boolean,
): Promise<void> {
  const expires = new Date(now.getTime() + LIVE_REC_KEEP_MS);
  await tx.$executeRaw`
    UPDATE swipe_live_recordings
    SET status = 'JOINING', ended_at = ${now}, expires_at = ${expires},
        held_at = CASE WHEN ${held} THEN COALESCE(held_at, ${now}) ELSE held_at END
    WHERE stream_id = ${streamId}::uuid AND status = 'RECORDING'
  `;
  await tx.$executeRaw`
    UPDATE swipe_live_streams SET recording = false
    WHERE id = ${streamId}::uuid AND recording
  `;
}

/** A report of a Live (or its host) with a holding reason: the recording is held in whatever state. */
export async function holdRecordingForReport(tx: Db, streamId: string, now: Date): Promise<void> {
  await tx.$executeRaw`
    UPDATE swipe_live_recordings SET held_at = COALESCE(held_at, ${now})
    WHERE stream_id = ${streamId}::uuid
  `;
}

/** The account's deletion: the host's recordings are hidden at once and lose their owner. */
export async function detachRecordings(tx: Db, userId: string, now: Date): Promise<void> {
  await tx.$executeRaw`
    UPDATE swipe_live_recordings
    SET host_id = NULL, deleted_at = COALESCE(deleted_at, ${now})
    WHERE host_id = ${userId}::uuid
  `;
}

// ---- The repository -----------------------------------------------------------------------------

export interface RecordingStreamFacts {
  status: 'LIVE' | 'PRACTICE' | 'ENDED' | 'ENDED_BY_TEAM';
  hostId: string;
  hostIdentity: string | null;
}

@Injectable()
export class SwipeLiveRecordingRepository {
  constructor(private readonly prisma: PrismaService) {}

  byStream(streamId: string): Promise<SwipeLiveRecording | null> {
    return this.prisma.swipeLiveRecording.findUnique({ where: { streamId } });
  }

  byId(id: string): Promise<SwipeLiveRecording | null> {
    return this.prisma.swipeLiveRecording.findUnique({ where: { id } });
  }

  async streamFacts(streamId: string): Promise<RecordingStreamFacts | null> {
    const row = await this.prisma.swipeLiveStream.findUnique({
      where: { id: streamId },
      select: { status: true, hostId: true, hostIdentity: true },
    });
    return row;
  }

  /** The flag of a Live's card and `ready`: whether a row exists and whether it is happening now. */
  async flagsOf(streamId: string): Promise<{ record: boolean; recording: boolean } | null> {
    const stream = await this.prisma.swipeLiveStream.findUnique({
      where: { id: streamId },
      select: { recording: true },
    });
    if (!stream) return null;
    const count = await this.prisma.swipeLiveRecording.count({ where: { streamId } });
    return { record: count > 0, recording: stream.recording };
  }

  running(): Promise<number> {
    return this.prisma.swipeLiveRecording.count({ where: { status: 'RECORDING' } });
  }

  /**
   * One conditional write so two processes never both ask: the row is RECORDING, the last ask is old
   * enough and the asks are not spent. Returns whether this caller may ask.
   */
  async claimAsk(streamId: string, now: Date): Promise<boolean> {
    const before = new Date(now.getTime() - LIVE_REC_ASK_WAIT_MS);
    const { count } = await this.prisma.swipeLiveRecording.updateMany({
      where: {
        streamId,
        status: 'RECORDING',
        asks: { lt: LIVE_REC_ASKS_MAX },
        OR: [{ egressAskedAt: null }, { egressAskedAt: { lt: before } }],
      },
      data: { egressAskedAt: now, asks: { increment: 1 } },
    });
    return count > 0;
  }

  /** A recorder was seen: the asks start again. */
  async recorderSeen(streamId: string): Promise<void> {
    await this.prisma.swipeLiveRecording.updateMany({
      where: { streamId, asks: { gt: 0 } },
      data: { asks: 0 },
    });
  }

  /** The flag of the stream (the one function that writes it); true when it changed. */
  async setFlag(streamId: string, on: boolean): Promise<boolean> {
    const { count } = await this.prisma.swipeLiveStream.updateMany({
      where: { id: streamId, recording: !on, ...(on ? { status: 'LIVE' } : {}) },
      data: { recording: on },
    });
    return count > 0;
  }

  /** Rows RECORDING with the Live they belong to (null when it is gone), for the minute sweep. */
  async runningRows(): Promise<
    { streamId: string; liveStatus: string | null; endedAt: Date | null; createdAt: Date }[]
  > {
    const rows = await this.prisma.$queryRaw<
      { stream_id: string; status: string | null; ended_at: Date | null; created_at: Date }[]
    >`
      SELECT r.stream_id, s.status::text AS status, s.ended_at, r.created_at
      FROM swipe_live_recordings r
      LEFT JOIN swipe_live_streams s ON s.id = r.stream_id
      WHERE r.status = 'RECORDING'
    `;
    return rows.map((row) => ({
      streamId: row.stream_id,
      liveStatus: row.status,
      endedAt: row.ended_at,
      createdAt: row.created_at,
    }));
  }

  /** The backstop: a RECORDING row whose Live is over (or gone) waits to be joined all the same. */
  async endOne(streamId: string, endedAt: Date, held: boolean): Promise<void> {
    await this.prisma.$transaction((tx) => closeRecordingForEnd(tx, streamId, endedAt, held));
  }

  /** The next recording to join: the oldest `JOINING` row whose end is old enough. */
  async nextToJoin(endedBefore: Date, skip: string[] = []): Promise<SwipeLiveRecording | null> {
    return this.prisma.swipeLiveRecording.findFirst({
      where: { status: 'JOINING', endedAt: { lte: endedBefore }, id: { notIn: skip } },
      orderBy: { endedAt: 'asc' },
    });
  }

  /**
   * After the file is made: under the row's lock, the row must exist and still be JOINING; if so it
   * becomes READY. It does not look at `deletedAt`: a serious report may hold a recording its host
   * deleted. False when the caller must delete its own file.
   */
  async finishJoin(
    id: string,
    result: { durationS: number; sizeBytes: number },
    /** The rename of the file into place: after the check, still under the lock; a failure rolls the row back. */
    commit: () => Promise<void>,
  ): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{ status: string }[]>`
        SELECT status::text AS status FROM swipe_live_recordings WHERE id = ${id}::uuid FOR UPDATE
      `;
      if (rows[0]?.status !== 'JOINING') return false;
      await commit();
      await tx.swipeLiveRecording.update({
        where: { id },
        data: {
          status: 'READY',
          durationS: result.durationS,
          sizeBytes: BigInt(result.sizeBytes),
        },
      });
      return true;
    });
  }

  /** The recording had nothing readable: no file, no row, nothing said. */
  async deleteIfJoining(id: string): Promise<void> {
    await this.prisma.swipeLiveRecording.deleteMany({ where: { id, status: 'JOINING' } });
  }

  /** READY rows (a join that crashed after the rename leaves their folder behind). */
  readyIds(): Promise<{ id: string; streamId: string }[]> {
    return this.prisma.swipeLiveRecording.findMany({
      where: { status: 'READY' },
      select: { id: true, streamId: true },
    });
  }

  /** The ids and streams of every row: the sweep of files that no row points to. */
  allKeys(): Promise<{ id: string; streamId: string; status: string }[]> {
    return this.prisma.swipeLiveRecording.findMany({
      select: { id: true, streamId: true, status: true },
    });
  }

  /** Deleted rows that nobody holds, 30 minutes after their Live ended. */
  deletable(now: Date): Promise<SwipeLiveRecording[]> {
    return this.prisma.swipeLiveRecording.findMany({
      where: {
        deletedAt: { not: null },
        heldAt: null,
        status: { not: 'RECORDING' },
        endedAt: { lte: new Date(now.getTime() - LIVE_REC_DELETE_AFTER_END_MS) },
      },
    });
  }

  /** The daily job: READY rows past their expiry, and JOINING rows older than seven days, not held. */
  expired(now: Date): Promise<SwipeLiveRecording[]> {
    return this.prisma.swipeLiveRecording.findMany({
      where: {
        heldAt: null,
        OR: [
          { status: 'READY', expiresAt: { lte: now } },
          {
            status: 'JOINING',
            endedAt: { lte: new Date(now.getTime() - LIVE_REC_JOINING_MAX_MS) },
          },
        ],
      },
    });
  }

  /** Deletes the row, unless it is held (the team's own deletion deletes it held too); whether it went. */
  async deleteRow(id: string, teamDeletes = false): Promise<boolean> {
    const { count } = await this.prisma.swipeLiveRecording.deleteMany({
      where: { id, ...(teamDeletes ? {} : { heldAt: null }) },
    });
    return count > 0;
  }

  // ---- The host's archive ------------------------------------------------------------------------

  /** The recordings the host may see: theirs, not deleted, not held, not expired. */
  async listForHost(hostId: string, now: Date, after: string | null, limit: number) {
    const rows = await this.prisma.swipeLiveRecording.findMany({
      where: {
        hostId,
        deletedAt: null,
        heldAt: null,
        status: { in: ['JOINING', 'READY'] },
        OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
        ...(after ? { id: { lt: after } } : {}),
      },
      orderBy: { id: 'desc' },
      take: limit + 1,
    });
    return rows;
  }

  async titlesOf(streamIds: string[]): Promise<Map<string, string>> {
    if (streamIds.length === 0) return new Map();
    const rows = await this.prisma.swipeLiveStream.findMany({
      where: { id: { in: streamIds } },
      select: { id: true, title: true },
    });
    return new Map(rows.map((row) => [row.id, row.title]));
  }

  /** The host's delete: hidden at once (the sweep removes it later). */
  async markDeleted(id: string, hostId: string, now: Date): Promise<boolean> {
    const { count } = await this.prisma.swipeLiveRecording.updateMany({
      where: { id, hostId, deletedAt: null },
      data: { deletedAt: now },
    });
    return count > 0;
  }

  // ---- The team ----------------------------------------------------------------------------------

  /** Held recordings, the oldest hold first. */
  async held(): Promise<SwipeLiveRecording[]> {
    return this.prisma.swipeLiveRecording.findMany({
      where: { heldAt: { not: null } },
      orderBy: { heldAt: 'asc' },
    });
  }

  heldCount(): Promise<number> {
    return this.prisma.swipeLiveRecording.count({ where: { heldAt: { not: null } } });
  }

  /** Releases a held recording: the host gets at least seven days (a deleted one is then deleted by the sweep). */
  release(id: string, now: Date): Promise<SwipeLiveRecording | null> {
    return this.prisma.$transaction((tx) => releaseLocked(tx, 'id', id, now, false));
  }

  /**
   * A report of a Live was dismissed: the hold goes only when no other serious report of that Live
   * (comments left out) is still standing, whether open or already confirmed, and the Live was not
   * ended by the team. The count and the release are one transaction under the row's lock, so a
   * report that holds it meanwhile is never undone.
   */
  releaseAfterDismissal(streamId: string, now: Date): Promise<boolean> {
    return this.prisma
      .$transaction((tx) => releaseLocked(tx, 'stream_id', streamId, now, true))
      .then((row) => row !== null);
  }
}

async function releaseLocked(
  tx: Db,
  by: 'id' | 'stream_id',
  key: string,
  now: Date,
  afterDismissal: boolean,
): Promise<SwipeLiveRecording | null> {
  const rows =
    by === 'id'
      ? await tx.$queryRaw<{ id: string; stream_id: string }[]>`
          SELECT id, stream_id FROM swipe_live_recordings WHERE id = ${key}::uuid FOR UPDATE
        `
      : await tx.$queryRaw<{ id: string; stream_id: string }[]>`
          SELECT id, stream_id FROM swipe_live_recordings WHERE stream_id = ${key}::uuid FOR UPDATE
        `;
  const locked = rows[0];
  if (!locked) return null;
  const row = await tx.swipeLiveRecording.findUnique({ where: { id: locked.id } });
  if (!row?.heldAt) return null;
  if (afterDismissal) {
    const stream = await tx.swipeLiveStream.findUnique({
      where: { id: row.streamId },
      select: { status: true },
    });
    if (stream?.status === 'ENDED_BY_TEAM') return null;
    const standing = await tx.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM swipe_reports
      WHERE about = 'LIVE' AND status <> 'DISMISSED'
        AND reason = ANY(${HOLDING_REASON_LIST}::"SwipeReportReason"[])
        AND live_snapshot ->> 'streamId' = ${row.streamId}
        AND NOT (live_snapshot ? 'commentId')
    `;
    if ((standing[0]?.n ?? 0) > 0) return null;
  }
  const least = new Date(now.getTime() + LIVE_REC_RELEASE_KEEP_MS);
  const expiresAt = row.expiresAt && row.expiresAt > least ? row.expiresAt : least;
  return tx.swipeLiveRecording.update({ where: { id: row.id }, data: { heldAt: null, expiresAt } });
}

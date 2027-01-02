import { Injectable } from '@nestjs/common';
import type { Prisma, SwipeLiveRole, SwipeLiveSfuPhase } from '../../generated/prisma/client.js';
import type { SfuEvent } from '../../common/sfu/sfu-event.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { withDeadlockRetry } from '../adult/pair-lock.js';
import { LIVE_ENDED_STATUSES, LIVE_OPEN_STATUSES, isOpenStatus } from './swipe-live.rules.js';
import {
  isSfuRoomName,
  type SfuAttendanceState,
  type SfuDecision,
  type SfuStreamState,
} from './swipe-live-sfu.rules.js';

/** `joinedAt` of someone who left the room or moved to another Live (the epoch). */
const RELEASED = new Date(0);

/** Undoes an admission the capacity budget has no room for. */
class BudgetFull extends Error {}

const STREAM_STATE = {
  status: true,
  sfuRoom: true,
  sfuSid: true,
  sfuSidAt: true,
  hostIdentity: true,
  sfuPhase: true,
  sfuPhaseAt: true,
  sfuEventAt: true,
} as const;

const toState = (row: {
  status: SfuStreamState['status'];
  sfuRoom: string | null;
  sfuSid: string | null;
  sfuSidAt: Date | null;
  hostIdentity: string | null;
  sfuPhase: SwipeLiveSfuPhase | null;
  sfuPhaseAt: Date | null;
  sfuEventAt: Date | null;
}): SfuStreamState => ({
  status: row.status,
  sfuRoom: row.sfuRoom,
  sfuSid: row.sfuSid,
  sfuSidAt: row.sfuSidAt,
  hostIdentity: row.hostIdentity,
  phase: row.sfuPhase,
  phaseAt: row.sfuPhaseAt,
  eventAt: row.sfuEventAt,
});

/** A Live on the SFU that is on air, for the sweep and the reconcile. */
export interface ActiveSfuStream extends SfuStreamState {
  id: string;
  hostId: string;
  startedAt: Date;
  /** When its start was announced to the host's matches; null: not yet. */
  startNotifiedAt: Date | null;
}

export type AdmitResult =
  | { ok: true; previous: { streamId: string; identity: string }[]; firstJoin: boolean }
  | { full: true }
  | { kicked: true }
  | { gone: true };

export interface AttendanceView {
  userId: string;
  identity: string;
  connected: boolean;
  kickedAt: Date | null;
}

/** The SFU's tables: attendance, webhook events and the room fields of `SwipeLiveStream`. */
@Injectable()
export class SwipeLiveSfuRepository {
  constructor(private readonly prisma: PrismaService) {}

  // ---- Webhook -----------------------------------------------------------------------------------

  /** Whose identity it is and which host, to decide whether the person may still be there. */
  async identityOwner(
    room: string,
    identity: string,
  ): Promise<{ userId: string; hostId: string; role: SwipeLiveRole } | null> {
    if (!isSfuRoomName(room)) return null;
    const row = await this.prisma.swipeLiveAttendance.findUnique({
      where: { streamId_identity: { streamId: room, identity } },
      select: { userId: true, role: true, stream: { select: { hostId: true } } },
    });
    return row ? { userId: row.userId, hostId: row.stream.hostId, role: row.role } : null;
  }

  /**
   * Applies one webhook event, once: records its id (a repeat does nothing), locks the stream row,
   * reads the state again inside the lock, decides with `decide` and writes the decision. The
   * side effects on the SFU (removing an identity, deleting a room) are the caller's, after the
   * commit: a lost one is repeated by the reconcile.
   */
  applyEvent(
    event: SfuEvent,
    now: Date,
    decide: (stream: SfuStreamState | null, attendance: SfuAttendanceState | null) => SfuDecision,
  ): Promise<{ duplicate: true } | { duplicate: false; decision: SfuDecision }> {
    return withDeadlockRetry(() =>
      this.prisma.$transaction(async (tx) => {
        const inserted = await tx.swipeLiveSfuEvent.createMany({
          data: [{ id: event.id }],
          skipDuplicates: true,
        });
        if (inserted.count === 0) return { duplicate: true as const };
        if (!isSfuRoomName(event.room)) {
          return { duplicate: false as const, decision: decide(null, null) };
        }

        await tx.$queryRaw`SELECT 1 FROM swipe_live_streams WHERE id = ${event.room}::uuid FOR UPDATE`;
        const row = await tx.swipeLiveStream.findUnique({
          where: { id: event.room },
          select: STREAM_STATE,
        });
        const attendance =
          row && event.identity
            ? await tx.swipeLiveAttendance.findUnique({
                where: { streamId_identity: { streamId: event.room, identity: event.identity } },
                select: { kickedAt: true, eventAt: true, role: true },
              })
            : null;
        const decision = decide(row ? toState(row) : null, attendance);
        if (!row || decision.ignored) return { duplicate: false as const, decision };

        const data: Prisma.SwipeLiveStreamUpdateInput = {};
        if (decision.adopt) {
          data.sfuSid = decision.adopt.sid;
          data.sfuSidAt = decision.adopt.at;
        }
        if (decision.phase) {
          data.sfuPhase = decision.phase;
          data.sfuPhaseAt = now;
        }
        if (decision.stampStream) data.sfuEventAt = event.at;
        if (Object.keys(data).length > 0) {
          await tx.swipeLiveStream.update({ where: { id: event.room }, data });
        }
        if (decision.disconnectAll || decision.adopt?.reset) {
          await tx.swipeLiveAttendance.updateMany({
            where: { streamId: event.room },
            data: { connected: false },
          });
        }
        if (decision.attendance && event.identity) {
          await tx.swipeLiveAttendance.updateMany({
            where: { streamId: event.room, identity: event.identity },
            data: {
              connected: decision.attendance.connected,
              // Gone: not in this Live any more, for the next ticket's look at the others.
              ...(decision.attendance.connected ? {} : { joinedAt: RELEASED }),
              ...(decision.stampIdentity ? { eventAt: event.at } : {}),
            },
          });
        }
        return { duplicate: false as const, decision };
      }),
    );
  }

  // ---- Tokens ------------------------------------------------------------------------------------

  /** Whether the Live is a row on the SFU (any status). */
  async isSfu(streamId: string): Promise<boolean> {
    if (!isSfuRoomName(streamId)) return false;
    return (
      (await this.prisma.swipeLiveStream.count({
        where: { id: streamId, sfuRoom: { not: null } },
      })) > 0
    );
  }

  /**
   * Stores the host's identity (the same one every time); returns another one that was there, to
   * remove from the room, or null; `false` when the Live is not on air.
   */
  claimHostIdentity(streamId: string, identity: string): Promise<string | null | false> {
    return withDeadlockRetry(() =>
      this.prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT 1 FROM swipe_live_streams WHERE id = ${streamId}::uuid FOR UPDATE`;
        const row = await tx.swipeLiveStream.findUnique({
          where: { id: streamId },
          select: { hostIdentity: true, status: true },
        });
        if (!row || !isOpenStatus(row.status)) return false as const;
        await tx.swipeLiveStream.update({
          where: { id: streamId },
          data: { hostIdentity: identity },
        });
        return row.hostIdentity && row.hostIdentity !== identity ? row.hostIdentity : null;
      }),
    );
  }

  /**
   * A viewer's ticket (K5 to K8) in one transaction, one at a time per person: not kicked, out of any
   * other Live they were in (its seat is released first: they are moving), a seat in this one, then
   * the attendance row. `seats.reserve` runs on this transaction and takes the capacity lock last;
   * when the budget is full everything is undone, so the person stays where they were. Returns the
   * identities to remove from their rooms.
   */
  async admitViewer(
    input: { streamId: string; userId: string; identity: string; now: Date },
    seats: {
      release: (room: string, identity: string, db: Prisma.TransactionClient) => Promise<void>;
      reserve: (db: Prisma.TransactionClient) => Promise<boolean>;
    },
  ): Promise<AdmitResult> {
    try {
      return await withDeadlockRetry(() =>
        this.prisma.$transaction(async (tx) => {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`neoqlick:live-viewer:${input.userId}`}, 0))`;
          const stream = await tx.swipeLiveStream.findFirst({
            where: { id: input.streamId, status: 'LIVE', sfuRoom: { not: null } },
            select: { id: true },
          });
          if (!stream) return { gone: true as const };
          const mine = await tx.swipeLiveAttendance.findUnique({
            where: { streamId_userId: { streamId: input.streamId, userId: input.userId } },
          });
          if (mine?.kickedAt) return { kicked: true as const };

          // The other Lives on air they are in, or hold a token for that they may still use.
          const elsewhere = await tx.swipeLiveAttendance.findMany({
            where: {
              userId: input.userId,
              streamId: { not: input.streamId },
              stream: { status: 'LIVE', sfuRoom: { not: null } },
              OR: [{ connected: true }, { joinedAt: { gt: RELEASED } }],
            },
            select: { streamId: true, identity: true },
            orderBy: { streamId: 'asc' },
          });
          if (elsewhere.length > 0) {
            await tx.swipeLiveAttendance.updateMany({
              where: { userId: input.userId, streamId: { in: elsewhere.map((e) => e.streamId) } },
              data: { connected: false, joinedAt: RELEASED },
            });
          }
          await tx.swipeLiveAttendance.upsert({
            where: { streamId_userId: { streamId: input.streamId, userId: input.userId } },
            create: {
              streamId: input.streamId,
              userId: input.userId,
              identity: input.identity,
              joinedAt: input.now,
            },
            // `connected` and `eventAt` stay: the identity is the same, and its session may be on.
            update: { identity: input.identity, joinedAt: input.now },
          });
          for (const row of elsewhere) await seats.release(row.streamId, row.identity, tx);
          if (!(await seats.reserve(tx))) throw new BudgetFull();
          // The first row of this person in this Live is their first admission to it.
          return { ok: true as const, previous: elsewhere, firstJoin: mine === null };
        }),
      );
    } catch (error) {
      if (error instanceof BudgetFull) return { full: true };
      throw error;
    }
  }

  /** The person was removed by the host: they cannot get a token again. The identity to remove. */
  async kick(streamId: string, userId: string, now: Date): Promise<string | null> {
    const row = await this.prisma.swipeLiveAttendance.findUnique({
      where: { streamId_userId: { streamId, userId } },
      select: { identity: true },
    });
    if (!row) return null;
    await this.prisma.swipeLiveAttendance.update({
      where: { streamId_userId: { streamId, userId } },
      // A removed person is no moderator: the role goes in the same write.
      data: { kickedAt: now, connected: false, moderatorAt: null },
    });
    return row.identity;
  }

  /** The people the host named moderators of this Live, who were not removed. */
  async moderatorsOf(streamId: string): Promise<string[]> {
    const rows = await this.prisma.swipeLiveAttendance.findMany({
      where: { streamId, moderatorAt: { not: null }, kickedAt: null },
      select: { userId: true },
    });
    return rows.map((row) => row.userId);
  }

  /**
   * The naming: one conditional write, for a person who was not removed from a Live that is on air.
   * False when nothing changed (removed, no row, over).
   */
  async nameModerator(streamId: string, userId: string, now: Date): Promise<boolean> {
    const { count } = await this.prisma.swipeLiveAttendance.updateMany({
      where: { streamId, userId, kickedAt: null, stream: { status: 'LIVE' } },
      data: { moderatorAt: now },
    });
    return count > 0;
  }

  /** The unnaming (also the undoing of a naming that did not take effect). */
  async unnameModerator(streamId: string, userId: string): Promise<void> {
    await this.prisma.swipeLiveAttendance.updateMany({
      where: { streamId, userId, moderatorAt: { not: null } },
      data: { moderatorAt: null },
    });
  }

  /** A block between the host and a person: the person is a moderator of none of the host's Lives. */
  async clearModeratorsWithHost(hostId: string, userId: string): Promise<void> {
    await this.prisma.swipeLiveAttendance.updateMany({
      where: { userId, moderatorAt: { not: null }, stream: { hostId } },
      data: { moderatorAt: null },
    });
  }

  /** A person who lost their standing is a moderator of no Live. */
  async clearModeratorsOfUser(userId: string): Promise<void> {
    await this.prisma.swipeLiveAttendance.updateMany({
      where: { userId, moderatorAt: { not: null } },
      data: { moderatorAt: null },
    });
  }

  /** Whether the person was removed from this Live. */
  async wasKicked(streamId: string, userId: string): Promise<boolean> {
    const row = await this.prisma.swipeLiveAttendance.findUnique({
      where: { streamId_userId: { streamId, userId } },
      select: { kickedAt: true },
    });
    return row?.kickedAt != null;
  }

  /** Which of these Lives removed the person: one query for a page of cards. */
  async kickedAmong(userId: string, streamIds: string[]): Promise<Set<string>> {
    if (streamIds.length === 0) return new Set();
    const rows = await this.prisma.swipeLiveAttendance.findMany({
      where: { userId, streamId: { in: streamIds }, kickedAt: { not: null } },
      select: { streamId: true },
    });
    return new Set(rows.map((row) => row.streamId));
  }

  /** Whether the person has an attendance row (they were in, or about to be): for the reports. */
  async attended(streamId: string, userId: string): Promise<boolean> {
    return (await this.prisma.swipeLiveAttendance.count({ where: { streamId, userId } })) > 0;
  }

  /** The identities of a person in Lives on the SFU that are on air (they leave in every role). */
  attendanceOfUser(userId: string): Promise<{ streamId: string; identity: string }[]> {
    return this.prisma.swipeLiveAttendance.findMany({
      where: { userId, stream: { status: 'LIVE', sfuRoom: { not: null } } },
      select: { streamId: true, identity: true },
    });
  }

  /** The identity of `userId` in the Lives hosted by `hostId` that are on air (a block). */
  attendanceWithHost(
    hostId: string,
    userId: string,
  ): Promise<{ streamId: string; identity: string }[]> {
    return this.prisma.swipeLiveAttendance.findMany({
      where: { userId, stream: { hostId, status: 'LIVE', sfuRoom: { not: null } } },
      select: { streamId: true, identity: true },
    });
  }

  // ---- Reconcile and sweep ------------------------------------------------------------------------

  async activeSfuStreams(): Promise<ActiveSfuStream[]> {
    const rows = await this.prisma.swipeLiveStream.findMany({
      where: { status: { in: [...LIVE_OPEN_STATUSES] }, sfuRoom: { not: null } },
      select: { id: true, hostId: true, startedAt: true, startNotifiedAt: true, ...STREAM_STATE },
      take: 1000,
    });
    return rows.map((row) => ({
      ...toState(row),
      id: row.id,
      hostId: row.hostId,
      startedAt: row.startedAt,
      startNotifiedAt: row.startNotifiedAt,
    }));
  }

  /** Which of these rooms are of a Live or a practice that is open: each holds its host's seat. */
  async openAmong(ids: string[]): Promise<Set<string>> {
    const rows = await this.prisma.swipeLiveStream.findMany({
      where: { id: { in: ids }, status: { in: [...LIVE_OPEN_STATUSES] } },
      select: { id: true },
    });
    return new Set(rows.map((row) => row.id));
  }

  /** One Live on air, read again (a host token may have replaced the identity since the list). */
  async activeSfuStream(id: string): Promise<ActiveSfuStream | null> {
    const row = await this.prisma.swipeLiveStream.findFirst({
      where: { id, status: { in: [...LIVE_OPEN_STATUSES] }, sfuRoom: { not: null } },
      select: { id: true, hostId: true, startedAt: true, startNotifiedAt: true, ...STREAM_STATE },
    });
    return row
      ? {
          ...toState(row),
          id: row.id,
          hostId: row.hostId,
          startedAt: row.startedAt,
          startNotifiedAt: row.startNotifiedAt,
        }
      : null;
  }

  attendanceOfStream(streamId: string): Promise<AttendanceView[]> {
    return this.prisma.swipeLiveAttendance.findMany({
      where: { streamId },
      select: { userId: true, identity: true, connected: true, kickedAt: true },
    });
  }

  /** The room's truth as listed by the SFU: who is connected, and the room's `sid`. */
  async syncRoom(
    streamId: string,
    room: { sid: string; createdAt: Date } | null,
    connectedIdentities: ReadonlySet<string> | null,
    phase: { to: SwipeLiveSfuPhase; now: Date } | null,
  ): Promise<void> {
    await withDeadlockRetry(() =>
      this.prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT 1 FROM swipe_live_streams WHERE id = ${streamId}::uuid FOR UPDATE`;
        const row = await tx.swipeLiveStream.findUnique({
          where: { id: streamId },
          select: { status: true, sfuSid: true, sfuSidAt: true },
        });
        if (!row || !isOpenStatus(row.status)) return;
        const data: Prisma.SwipeLiveStreamUpdateInput = {};
        if (room && room.sid !== row.sfuSid) {
          const newer = !row.sfuSidAt || room.createdAt.getTime() > row.sfuSidAt.getTime();
          if (newer) {
            data.sfuSid = room.sid;
            data.sfuSidAt = room.createdAt;
          }
        }
        if (phase) {
          data.sfuPhase = phase.to;
          data.sfuPhaseAt = phase.now;
        }
        if (Object.keys(data).length > 0) {
          await tx.swipeLiveStream.update({ where: { id: streamId }, data });
        }
        if (!connectedIdentities) return;
        await tx.swipeLiveAttendance.updateMany({
          where: { streamId, connected: true, identity: { notIn: [...connectedIdentities] } },
          data: { connected: false },
        });
        if (connectedIdentities.size > 0) {
          await tx.swipeLiveAttendance.updateMany({
            where: { streamId, kickedAt: null, identity: { in: [...connectedIdentities] } },
            data: { connected: true },
          });
        }
      }),
    );
  }

  /** The row ended or was lost with its room: the host has the grace to come back. */
  async markHostAway(streamId: string, now: Date): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await tx.swipeLiveStream.updateMany({
        where: {
          id: streamId,
          status: { in: [...LIVE_OPEN_STATUSES] },
          sfuRoom: { not: null },
          sfuPhase: { not: 'HOST_AWAY' },
        },
        data: { sfuPhase: 'HOST_AWAY', sfuPhaseAt: now },
      });
      await tx.swipeLiveAttendance.updateMany({
        where: { streamId },
        data: { connected: false },
      });
    });
  }

  /** The host is in the room and publishing again (or still): ON_AIR. */
  async markOnAir(streamId: string, now: Date): Promise<void> {
    await this.prisma.swipeLiveStream.updateMany({
      where: {
        id: streamId,
        status: { in: [...LIVE_OPEN_STATUSES] },
        sfuRoom: { not: null },
        sfuPhase: { not: 'ON_AIR' },
      },
      data: { sfuPhase: 'ON_AIR', sfuPhaseAt: now },
    });
  }

  // ---- Cleanup ------------------------------------------------------------------------------------

  /** Attendance of Lives that ended before `before`, and event ids older than `eventsBefore`. */
  async cleanup(before: Date, eventsBefore: Date): Promise<void> {
    await this.prisma.swipeLiveAttendance.deleteMany({
      where: { stream: { status: { in: [...LIVE_ENDED_STATUSES] }, endedAt: { lte: before } } },
    });
    await this.prisma.swipeLiveSfuEvent.deleteMany({
      where: { receivedAt: { lte: eventsBefore } },
    });
  }
}

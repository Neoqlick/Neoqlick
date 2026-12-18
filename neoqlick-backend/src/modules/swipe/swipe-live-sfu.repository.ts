import { Injectable } from '@nestjs/common';
import type { Prisma, SwipeLiveSfuPhase } from '../../generated/prisma/client.js';
import type { SfuEvent } from '../../common/sfu/sfu-event.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { withDeadlockRetry } from '../adult/pair-lock.js';
import {
  isSfuRoomName,
  SFU_PENDING_JOIN_MS,
  sfuHasRoom,
  type SfuAttendanceState,
  type SfuDecision,
  type SfuStreamState,
} from './swipe-live-sfu.rules.js';

/** `joinedAt` of a row that no longer counts for capacity (the epoch: older than any pending window). */
const RELEASED = new Date(0);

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
}

export type AdmitResult =
  | { ok: true; previous: { streamId: string; identity: string }[] }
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
  ): Promise<{ userId: string; hostId: string } | null> {
    if (!isSfuRoomName(room)) return null;
    const row = await this.prisma.swipeLiveAttendance.findUnique({
      where: { streamId_identity: { streamId: room, identity } },
      select: { userId: true, stream: { select: { hostId: true } } },
    });
    return row ? { userId: row.userId, hostId: row.stream.hostId } : null;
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
                select: { kickedAt: true, eventAt: true },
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
              // Gone: the pending window of its token is over with it.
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
   * Stores the host's new identity; returns the previous one (to remove from the room) or null,
   * or `false` when the Live is not on air.
   */
  claimHostIdentity(streamId: string, identity: string): Promise<string | null | false> {
    return withDeadlockRetry(() =>
      this.prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT 1 FROM swipe_live_streams WHERE id = ${streamId}::uuid FOR UPDATE`;
        const row = await tx.swipeLiveStream.findUnique({
          where: { id: streamId },
          select: { hostIdentity: true, status: true },
        });
        if (!row || row.status !== 'LIVE') return false as const;
        await tx.swipeLiveStream.update({
          where: { id: streamId },
          data: { hostIdentity: identity },
        });
        return row.hostIdentity && row.hostIdentity !== identity ? row.hostIdentity : null;
      }),
    );
  }

  /**
   * A viewer's ticket (K5 to K8), under one advisory lock so two tickets never both take the last
   * slot: not kicked, a slot free (the others' joined or still-pending tokens count, the person's
   * own do not: they are moving), then the new identity replaces the old one and any identity in
   * another Live. Returns the identities to remove from their rooms.
   */
  admitViewer(input: {
    streamId: string;
    userId: string;
    identity: string;
    cap: number;
    now: Date;
  }): Promise<AdmitResult> {
    const pendingSince = new Date(input.now.getTime() - SFU_PENDING_JOIN_MS);
    return withDeadlockRetry(() =>
      this.prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('neoqlick:live-sfu-capacity', 0))`;
        const stream = await tx.swipeLiveStream.findFirst({
          where: { id: input.streamId, status: 'LIVE', sfuRoom: { not: null } },
          select: { id: true },
        });
        if (!stream) return { gone: true as const };
        const mine = await tx.swipeLiveAttendance.findUnique({
          where: { streamId_userId: { streamId: input.streamId, userId: input.userId } },
        });
        if (mine?.kickedAt) return { kicked: true as const };

        const others = await tx.swipeLiveAttendance.count({
          where: {
            userId: { not: input.userId },
            kickedAt: null,
            stream: { status: 'LIVE', sfuRoom: { not: null } },
            OR: [{ connected: true }, { joinedAt: { gt: pendingSince } }],
          },
        });
        if (!sfuHasRoom(others, input.cap)) return { full: true as const };

        const elsewhere = await tx.swipeLiveAttendance.findMany({
          where: {
            userId: input.userId,
            streamId: { not: input.streamId },
            stream: { status: 'LIVE', sfuRoom: { not: null } },
            OR: [{ connected: true }, { joinedAt: { gt: pendingSince } }],
          },
          select: { streamId: true, identity: true },
        });
        const previous = [...elsewhere];
        if (mine && mine.identity !== input.identity) {
          previous.push({ streamId: mine.streamId, identity: mine.identity });
        }
        if (elsewhere.length > 0) {
          await tx.swipeLiveAttendance.updateMany({
            where: {
              userId: input.userId,
              identity: { in: elsewhere.map((row) => row.identity) },
            },
            // Released: a row the person leaves no longer counts as pending either (one account
            // hopping between Lives holds one slot, not one per Live for 120 s).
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
          update: {
            identity: input.identity,
            joinedAt: input.now,
            connected: false,
            eventAt: null,
          },
        });
        return { ok: true as const, previous };
      }),
    );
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
      data: { kickedAt: now, connected: false },
    });
    return row.identity;
  }

  /** Whether the person was removed from this Live. */
  async wasKicked(streamId: string, userId: string): Promise<boolean> {
    const row = await this.prisma.swipeLiveAttendance.findUnique({
      where: { streamId_userId: { streamId, userId } },
      select: { kickedAt: true },
    });
    return row?.kickedAt != null;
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
      where: { status: 'LIVE', sfuRoom: { not: null } },
      select: { id: true, hostId: true, startedAt: true, ...STREAM_STATE },
      take: 1000,
    });
    return rows.map((row) => ({
      ...toState(row),
      id: row.id,
      hostId: row.hostId,
      startedAt: row.startedAt,
    }));
  }

  /** One Live on air, read again (a host token may have replaced the identity since the list). */
  async activeSfuStream(id: string): Promise<ActiveSfuStream | null> {
    const row = await this.prisma.swipeLiveStream.findFirst({
      where: { id, status: 'LIVE', sfuRoom: { not: null } },
      select: { id: true, hostId: true, startedAt: true, ...STREAM_STATE },
    });
    return row
      ? { ...toState(row), id: row.id, hostId: row.hostId, startedAt: row.startedAt }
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
        if (!row || row.status !== 'LIVE') return;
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
          status: 'LIVE',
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
      where: { id: streamId, status: 'LIVE', sfuRoom: { not: null }, sfuPhase: { not: 'ON_AIR' } },
      data: { sfuPhase: 'ON_AIR', sfuPhaseAt: now },
    });
  }

  // ---- Cleanup ------------------------------------------------------------------------------------

  /** Attendance of Lives that ended before `before`, and event ids older than `eventsBefore`. */
  async cleanup(before: Date, eventsBefore: Date): Promise<void> {
    await this.prisma.swipeLiveAttendance.deleteMany({
      where: { stream: { status: { not: 'LIVE' }, endedAt: { lte: before } } },
    });
    await this.prisma.swipeLiveSfuEvent.deleteMany({
      where: { receivedAt: { lte: eventsBefore } },
    });
  }
}

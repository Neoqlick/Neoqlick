import { Injectable } from '@nestjs/common';
import type { Prisma, SwipeLiveGuestCause, SwipeLiveRole } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { withDeadlockRetry } from '../adult/pair-lock.js';
import { SwipeFlashRepository, type AuthorState } from './swipe-flash.repository.js';
import {
  freeSlot,
  goHasPlace,
  goRefusal,
  type GuestCause,
  type GoFacts,
} from './swipe-live-guest.rules.js';

/** A person on camera now, as the room and the team see it. */
export interface OpenGuest {
  /** The open row: the host names a turn by it, exact even if its place is taken by somebody else. */
  id: string;
  userId: string;
  slot: number;
  startedAt: Date;
  nickname: string;
  verified: boolean;
}

const fromCause = (cause: GuestCause): SwipeLiveGuestCause =>
  cause.toUpperCase() as SwipeLiveGuestCause;

const OPEN_SELECT = {
  id: true,
  userId: true,
  slot: true,
  startedAt: true,
  user: {
    select: {
      swipeProfile: { select: { nickname: true } },
      adultVerification: { select: { status: true } },
    },
  },
} as const;

const toOpen = (row: {
  id: string;
  userId: string;
  slot: number;
  startedAt: Date;
  user: {
    swipeProfile: { nickname: string | null } | null;
    adultVerification: { status: string } | null;
  };
}): OpenGuest => ({
  id: row.id,
  userId: row.userId,
  slot: row.slot,
  startedAt: row.startedAt,
  nickname: row.user.swipeProfile?.nickname ?? '—',
  verified: row.user.adultVerification?.status === 'APPROVED',
});

/** Undoes a promotion the capacity budget has no room for. */
class BudgetFull extends Error {}

export type PromoteResult =
  | {
      ok: true;
      /** The row of the turn, to read it again after the SFU was told. */
      turnId: string;
      slot: number;
      nickname: string;
      hostId: string;
      hostIdentity: string | null;
      hostNickname: string;
      /** How many are on camera now, this person included. */
      onCamera: number;
    }
  | { refused: 'expired' | 'refused' }
  | { full: true };

export type CloseResult =
  { closed: false } | { closed: true; slot: number; nickname: string; hostId: string };

/**
 * Closes the open turns of a Live in the transaction that ends it (the cause `ended`), and gives their
 * people their viewer role back. The caller holds the stream row (the end's own write).
 */
export async function closeGuestsForEnd(
  tx: Prisma.TransactionClient,
  streamId: string,
  now: Date,
): Promise<void> {
  const closed = await tx.swipeLiveGuest.updateMany({
    where: { streamId, endedAt: null },
    data: { endedAt: now, endCause: 'ENDED' },
  });
  if (closed.count > 0) {
    await tx.swipeLiveAttendance.updateMany({
      where: { streamId, role: 'GUEST' },
      data: { role: 'VIEWER' },
    });
  }
}

/** The people on camera at `now` and in the 30 minutes before, for a report's snapshot. */
export async function guestsForSnapshot(
  db: Prisma.TransactionClient,
  streamId: string,
  now: Date,
  windowMs: number,
): Promise<{ userId: string; nickname: string; from: string; to: string | null }[]> {
  const rows = await db.swipeLiveGuest.findMany({
    where: {
      streamId,
      // A turn that was refused never reached the screen. (An open turn has no cause, and in SQL a
      // null is not "different from REFUSED": the open ones are asked for apart.)
      OR: [
        { endedAt: null },
        {
          endedAt: { gte: new Date(now.getTime() - windowMs) },
          endCause: { not: 'REFUSED' },
        },
      ],
    },
    orderBy: [{ startedAt: 'asc' }, { slot: 'asc' }],
    select: { ...OPEN_SELECT, endedAt: true },
  });
  return rows.map((row) => ({
    userId: row.userId,
    nickname: toOpen(row).nickname,
    from: row.startedAt.toISOString(),
    to: row.endedAt?.toISOString() ?? null,
  }));
}

/**
 * The turns of guests: the only place that reads or writes `swipe_live_guests`, besides the end of a
 * Live and a report (the two functions above, which run in their transactions).
 *
 * LOCK ORDER, the same in every writer: the stream row (`FOR UPDATE`), then rows of this table and
 * the attendance row, then the capacity's advisory lock, always last (`SfuSeatRepository`). The
 * webhook takes the stream row and then the attendance row; a viewer's admission takes the person's
 * advisory lock, the attendance row and the capacity lock last; the end writes the stream row and then
 * these rows. Nobody holds the capacity lock while waiting for another, so none of them can wait in a
 * circle.
 */
@Injectable()
export class SwipeLiveGuestRepository {
  constructor(
    private readonly prisma: PrismaService,
    private readonly flash: SwipeFlashRepository,
  ) {}

  /** The people on camera now, by slot. */
  async open(streamId: string): Promise<OpenGuest[]> {
    const rows = await this.prisma.swipeLiveGuest.findMany({
      where: { streamId, endedAt: null },
      orderBy: { slot: 'asc' },
      select: OPEN_SELECT,
    });
    return rows.map(toOpen);
  }

  async openOf(streamId: string, userId: string): Promise<OpenGuest | null> {
    const row = await this.prisma.swipeLiveGuest.findFirst({
      where: { streamId, userId, endedAt: null },
      select: OPEN_SELECT,
    });
    return row ? toOpen(row) : null;
  }

  /** Whether this very turn is still open (its row, not the person's). */
  async isOpen(turnId: string): Promise<boolean> {
    const row = await this.prisma.swipeLiveGuest.findUnique({
      where: { id: turnId },
      select: { endedAt: true },
    });
    return row !== null && row.endedAt === null;
  }

  /** Whether the host removed the person from the Live (the attendance row's kick). */
  async isKicked(streamId: string, userId: string): Promise<boolean> {
    const row = await this.prisma.swipeLiveAttendance.findUnique({
      where: { streamId_userId: { streamId, userId } },
      select: { kickedAt: true },
    });
    return row?.kickedAt != null;
  }

  /** The host of a Live as the SFU knows them: who, how they are named and their identity. */
  async hostOf(
    streamId: string,
  ): Promise<{ hostId: string; nickname: string; identity: string | null } | null> {
    // A Live on air only: a practice has no guests.
    const row = await this.prisma.swipeLiveStream.findFirst({
      where: { id: streamId, status: 'LIVE' },
      select: {
        hostId: true,
        hostIdentity: true,
        host: { select: { swipeProfile: { select: { nickname: true } } } },
      },
    });
    return row
      ? {
          hostId: row.hostId,
          nickname: row.host.swipeProfile?.nickname ?? '—',
          identity: row.hostIdentity,
        }
      : null;
  }

  /** The Lives where either person is on camera now, with each Live's host and every guest of it. */
  async streamsWhereOnCamera(
    userIds: string[],
  ): Promise<{ streamId: string; hostId: string; guestIds: string[] }[]> {
    const mine = await this.prisma.swipeLiveGuest.findMany({
      where: { userId: { in: userIds }, endedAt: null },
      select: { streamId: true, stream: { select: { hostId: true } } },
    });
    const streams = new Map(mine.map((row) => [row.streamId, row.stream.hostId]));
    if (streams.size === 0) return [];
    const all = await this.prisma.swipeLiveGuest.findMany({
      where: { streamId: { in: [...streams.keys()] }, endedAt: null },
      select: { streamId: true, userId: true },
    });
    return [...streams].map(([streamId, hostId]) => ({
      streamId,
      hostId,
      guestIds: all.filter((row) => row.streamId === streamId).map((row) => row.userId),
    }));
  }

  /** People whose media is in the room now (their attendance row says so): for the check of blocks. */
  async connectedUserIds(streamId: string): Promise<string[]> {
    const rows = await this.prisma.swipeLiveAttendance.findMany({
      where: { streamId, connected: true },
      select: { userId: true },
    });
    return rows.map((row) => row.userId);
  }

  /**
   * "Go live", in one transaction. In this order: the offer (the caller's memory), then under the
   * stream row's lock and read there: the person's attendance, their standing for publishing (`judge`),
   * the blocks with the host, the guests and everyone connected to the room, the Live on the SFU, the
   * count of open turns; then the lowest free slot, the role, the row and, last, the seat in the
   * shared capacity code (`seat`, run on this transaction, which takes the capacity lock last). A
   * place with no room in the budget undoes everything: the person stays a viewer.
   */
  async promote(
    input: {
      streamId: string;
      userId: string;
      offer: GoFacts['offer'];
      /** The people with a socket in the room (the host and the viewers): the memory has them too. */
      roomUserIds: readonly string[];
      now: Date;
    },
    judge: (state: AuthorState, now: Date) => boolean,
    seat: (db: Prisma.TransactionClient) => Promise<boolean>,
  ): Promise<PromoteResult> {
    // The cheapest check first, and no transaction for an offer that is gone.
    const early = goRefusal({
      offer: input.offer,
      attendance: { connected: true, kicked: false },
      standingOk: true,
      blockedWithRoom: false,
      onAirOnSfu: true,
      alreadyGuest: false,
    });
    if (early) return { refused: early };

    try {
      return await withDeadlockRetry(() =>
        this.prisma.$transaction(async (tx): Promise<PromoteResult> => {
          await tx.$queryRaw`SELECT 1 FROM swipe_live_streams WHERE id = ${input.streamId}::uuid FOR UPDATE`;
          const stream = await tx.swipeLiveStream.findUnique({
            where: { id: input.streamId },
            select: {
              status: true,
              sfuRoom: true,
              hostId: true,
              hostIdentity: true,
              host: { select: { swipeProfile: { select: { nickname: true } } } },
            },
          });
          const attendance = await tx.swipeLiveAttendance.findUnique({
            where: { streamId_userId: { streamId: input.streamId, userId: input.userId } },
            select: { connected: true, kickedAt: true },
          });
          const open = await tx.swipeLiveGuest.findMany({
            where: { streamId: input.streamId, endedAt: null },
            select: { userId: true, slot: true },
          });
          const state = await this.flash.authorStateWith(tx, input.userId, input.now);
          const connected = await tx.swipeLiveAttendance.findMany({
            where: { streamId: input.streamId, connected: true },
            select: { userId: true },
          });
          const others = new Set<string>([
            ...input.roomUserIds,
            ...connected.map((row) => row.userId),
            ...open.map((row) => row.userId),
          ]);
          if (stream) others.add(stream.hostId);
          others.delete(input.userId);
          const blocks =
            others.size === 0
              ? 0
              : await tx.swipeBlock.count({
                  where: {
                    OR: [
                      { blockerId: input.userId, blockedId: { in: [...others] } },
                      { blockedId: input.userId, blockerId: { in: [...others] } },
                    ],
                  },
                });
          const refusal = goRefusal({
            offer: input.offer,
            attendance: attendance
              ? { connected: attendance.connected, kicked: attendance.kickedAt !== null }
              : null,
            standingOk: judge(state, input.now),
            blockedWithRoom: blocks > 0,
            onAirOnSfu: stream?.status === 'LIVE' && stream.sfuRoom !== null,
            alreadyGuest: open.some((row) => row.userId === input.userId),
          });
          if (refusal) return { refused: refusal };
          if (!goHasPlace(open.length) || !stream) return { full: true };
          const slot = freeSlot(open.map((row) => row.slot));
          if (slot === null) return { full: true };

          await tx.swipeLiveAttendance.update({
            where: { streamId_userId: { streamId: input.streamId, userId: input.userId } },
            data: { role: 'GUEST' satisfies SwipeLiveRole },
          });
          const turn = await tx.swipeLiveGuest.create({
            data: { streamId: input.streamId, userId: input.userId, slot, startedAt: input.now },
            select: { id: true },
          });
          // The capacity lock, last.
          if (!(await seat(tx))) throw new BudgetFull();
          const nickname = await tx.swipeProfile.findUnique({
            where: { userId: input.userId },
            select: { nickname: true },
          });
          return {
            ok: true,
            turnId: turn.id,
            slot,
            nickname: nickname?.nickname ?? '—',
            hostId: stream.hostId,
            hostIdentity: stream.hostIdentity,
            hostNickname: stream.host.swipeProfile?.nickname ?? '—',
            onCamera: open.length + 1,
          };
        }),
      );
    } catch (error) {
      if (error instanceof BudgetFull) return { full: true };
      throw error;
    }
  }

  /**
   * The one place a turn ends (before the Live does): under the stream row's lock, the open row is
   * read again and closed with its cause, the attendance role goes back to `VIEWER` and `seat` runs
   * last on this transaction (the capacity lock). Whoever closes the row first does the rest; the
   * others find it closed and do nothing, so the seat and the permission change exactly once.
   * `onlyIfAbsent`: the turn goes on when the person's media is back (the wait of 30 seconds).
   */
  async closeTurn(
    input: {
      streamId: string;
      userId: string;
      cause: GuestCause;
      now: Date;
      onlyIfAbsent?: boolean;
      /** Close this row only (the host's "Off camera" names it), not whatever the person has open. */
      turnId?: string;
    },
    seat: (db: Prisma.TransactionClient) => Promise<void>,
  ): Promise<CloseResult> {
    return withDeadlockRetry(() =>
      this.prisma.$transaction(async (tx): Promise<CloseResult> => {
        await tx.$queryRaw`SELECT 1 FROM swipe_live_streams WHERE id = ${input.streamId}::uuid FOR UPDATE`;
        const row = await tx.swipeLiveGuest.findFirst({
          where: {
            streamId: input.streamId,
            userId: input.userId,
            endedAt: null,
            ...(input.turnId ? { id: input.turnId } : {}),
          },
          select: { id: true, slot: true, stream: { select: { hostId: true } } },
        });
        if (!row) return { closed: false };
        if (input.onlyIfAbsent) {
          const attendance = await tx.swipeLiveAttendance.findUnique({
            where: { streamId_userId: { streamId: input.streamId, userId: input.userId } },
            select: { connected: true },
          });
          if (attendance?.connected) return { closed: false };
        }
        await tx.swipeLiveGuest.update({
          where: { id: row.id },
          data: { endedAt: input.now, endCause: fromCause(input.cause) },
        });
        await tx.swipeLiveAttendance.updateMany({
          where: { streamId: input.streamId, userId: input.userId },
          data: { role: 'VIEWER' },
        });
        const profile = await tx.swipeProfile.findUnique({
          where: { userId: input.userId },
          select: { nickname: true },
        });
        // The capacity lock, last.
        await seat(tx);
        return {
          closed: true,
          slot: row.slot,
          nickname: profile?.nickname ?? '—',
          hostId: row.stream.hostId,
        };
      }),
    );
  }
}

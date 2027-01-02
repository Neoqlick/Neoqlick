import { Injectable } from '@nestjs/common';
import type { AdultApp, AdultCallEnd, AdultCallState } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import type { Db } from '../adult/adult-app-store.js';
import { withDeadlockRetry } from '../adult/pair-lock.js';
import {
  CALL_LOG_RETENTION_DAYS,
  type CallApp,
  type CallPatch,
  type PersonEntry,
} from './calls.rules.js';

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/** The columns of a call (everything the table holds: who, when and how long, nothing else). */
const CALL_SELECT = {
  id: true,
  app: true,
  callerId: true,
  calleeId: true,
  tieId: true,
  state: true,
  endReason: true,
  endedBy: true,
  createdAt: true,
  ringExpiresAt: true,
  answeredAt: true,
  endedAt: true,
  callerClosedAt: true,
  expiresAt: true,
} as const;

/**
 * A call that ended without being answered and still rings for its caller (see `callerView`):
 * declined, never rung, or ended silently by the callee's block or standing during the ring.
 */
const HIDDEN_END = {
  answeredAt: null,
  endReason: {
    in: ['DECLINED', 'NOT_RUNG', 'BLOCKED', 'SUSPENDED', 'TIE_ENDED'] as AdultCallEnd[],
  },
  callerClosedAt: null,
};

export interface NewCall {
  id: string;
  app: AdultApp;
  callerId: string;
  calleeId: string;
  tieId: string;
  createdAt: Date;
  ringExpiresAt: Date;
  expiresAt: Date;
  /** A call that is never rung is written ended at once. */
  notRung: boolean;
}

/** The log of the video calls (`adult_calls`). Only this class touches the table. */
@Injectable()
export class CallsRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** Runs `work` in one transaction. */
  transaction<T>(work: (db: Db) => Promise<T>): Promise<T> {
    return withDeadlockRetry(() => this.prisma.$transaction(work, { timeout: 15_000 }));
  }

  /**
   * One lock per person, taken in id order, so two calls to one person (or from one person) are
   * decided one after the other. Held until the transaction ends. The order of a transaction is
   * always: `lockPair`, `lockAccounts`, this, the block and standing read again, and last
   * `lockRow`. An account's deletion holds its `users` row and then cascades into `adult_calls`, so
   * the call row must never be held while waiting for an account.
   */
  async lockPersons(db: Db, a: string, b: string): Promise<void> {
    for (const id of a === b ? [a] : [a, b].toSorted()) {
      await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`neoqlick:call:${id}`}, 0))`;
    }
  }

  /**
   * Locks the call's row (`FOR UPDATE`) and returns it as it is now; null when it does not exist.
   * The last lock of a transaction (see `lockPersons`), and `id` is a uuid the route has checked.
   */
  async lockRow(db: Db, id: string) {
    const locked = await db.$queryRaw<
      { id: string }[]
    >`SELECT id FROM adult_calls WHERE id = ${id}::uuid FOR UPDATE`;
    if (locked.length === 0) return null;
    return db.adultCall.findUnique({ where: { id }, select: CALL_SELECT });
  }

  find(id: string) {
    return this.prisma.adultCall.findUnique({ where: { id }, select: CALL_SELECT });
  }

  /** Writes a call. A call that is not rung is already `ENDED` (`NOT_RUNG`, by the system). */
  create(db: Db, call: NewCall) {
    return db.adultCall.create({
      data: {
        id: call.id,
        app: call.app,
        callerId: call.callerId,
        calleeId: call.calleeId,
        tieId: call.tieId,
        createdAt: call.createdAt,
        ringExpiresAt: call.ringExpiresAt,
        expiresAt: call.expiresAt,
        ...(call.notRung
          ? {
              state: 'ENDED' as const,
              endReason: 'NOT_RUNG' as const,
              endedBy: 'SYSTEM' as const,
              endedAt: call.createdAt,
            }
          : {}),
      },
      select: CALL_SELECT,
    });
  }

  /** Applies a decided change, only while the row is still in the state the decision was made on. */
  async applyPatch(db: Db, id: string, from: AdultCallState, patch: CallPatch): Promise<boolean> {
    const result = await db.adultCall.updateMany({
      where: { id, state: from },
      data: {
        state: patch.state,
        endReason: patch.endReason,
        endedBy: patch.endedBy,
        answeredAt: patch.answeredAt,
        endedAt: patch.endedAt,
        callerClosedAt: patch.callerClosedAt,
      },
    });
    return result.count === 1;
  }

  /** Ends the caller's view of a call that was never rung (its cancel, or the timer). */
  async closeCallerView(db: Db, id: string, at: Date): Promise<boolean> {
    const result = await db.adultCall.updateMany({
      where: { id, callerClosedAt: null },
      data: { callerClosedAt: at },
    });
    return result.count === 1;
  }

  /**
   * The calls of a person that may count as open or be shown to them now: the real RINGING and
   * ACTIVE ones and the never-rung ones that still ring for their caller. The rules (`countsAsOpen`,
   * `callerView`, `calleeView`) make the final choice, so this only keeps the read small.
   */
  openCallsOf(db: Db | PrismaService, userId: string, now: Date, app?: AdultApp) {
    return db.adultCall.findMany({
      where: {
        ...(app ? { app } : {}),
        AND: [
          { OR: [{ callerId: userId }, { calleeId: userId }] },
          {
            OR: [
              { state: { in: ['RINGING', 'ACTIVE'] } },
              { ...HIDDEN_END, ringExpiresAt: { gt: now } },
            ],
          },
        ],
      },
      select: CALL_SELECT,
      orderBy: { createdAt: 'desc' },
    });
  }

  /** What `decideStart` and `decideRing` read: counts from the table itself, no counter column. */
  async countsFor(db: Db, callerId: string, calleeId: string, now: Date) {
    // Refused, missed, cancelled and never rung count alike, so the answer tells none from another. A
    // call the server could not connect (FAILED) is nobody's insistence.
    const unansweredHourToCallee = await db.adultCall.count({
      where: {
        callerId,
        calleeId,
        createdAt: { gt: new Date(now.getTime() - HOUR_MS) },
        answeredAt: null,
        OR: [{ endReason: null }, { endReason: { not: 'FAILED' } }],
      },
    });
    return { unansweredHourToCallee };
  }

  // ---- Reads of the apps' own rows (never written here) ------------------------------------------

  /**
   * The tie of a call: the two people of a living Swipe match or Cruising conversation, null when it
   * is gone (a match ended, a conversation left: the rows are deleted).
   */
  async tieOf(
    db: Db | PrismaService,
    app: CallApp,
    tieId: string,
  ): Promise<{ a: string; b: string } | null> {
    const row =
      app === 'SWIPE'
        ? await db.swipeMatch.findUnique({
            where: { id: tieId },
            select: { userAId: true, userBId: true },
          })
        : await db.cruisingConversation.findUnique({
            where: { id: tieId },
            select: { userAId: true, userBId: true },
          });
    return row ? { a: row.userAId, b: row.userBId } : null;
  }

  /** The people who have sent at least one message in the tie. */
  async writersOf(db: Db | PrismaService, app: CallApp, tieId: string): Promise<Set<string>> {
    const rows =
      app === 'SWIPE'
        ? await db.swipeMessage.findMany({
            // A shared Live is a card, not something written.
            where: { matchId: tieId, liveShare: false },
            distinct: ['senderId'],
            select: { senderId: true },
          })
        : await db.cruisingMessage.findMany({
            where: { conversationId: tieId },
            distinct: ['senderId'],
            select: { senderId: true },
          });
    return new Set(rows.map((row) => row.senderId));
  }

  /**
   * What an account and its app profile say now: active, the rules accepted, the name there, a
   * suspension in force (own or shared: a shared one is written into each profile), and the person's
   * own switch for calls. `account: null`: the account is gone.
   */
  async personOf(
    db: Db | PrismaService,
    app: CallApp,
    userId: string,
    now: Date,
  ): Promise<(PersonEntry & { callsOn: boolean }) | null> {
    const user = await db.user.findUnique({ where: { id: userId }, select: { isActive: true } });
    if (!user) return null;
    const select = {
      termsVersion: true,
      nickname: true,
      callsOn: true,
      suspendedAt: true,
      suspendedUntil: true,
    } as const;
    const profile =
      app === 'SWIPE'
        ? await db.swipeProfile.findUnique({ where: { userId }, select })
        : await db.cruisingProfile.findUnique({ where: { userId }, select });
    return {
      active: user.isActive,
      callsOn: profile?.callsOn ?? true,
      profile: profile
        ? {
            termsVersion: profile.termsVersion,
            name: profile.nickname,
            suspended:
              profile.suspendedAt !== null &&
              (profile.suspendedUntil === null || profile.suspendedUntil > now),
          }
        : null,
    };
  }

  /** The tie as it is now, outside any transaction (the caller re-reads it under the locks). */
  tieNow(app: CallApp, tieId: string) {
    return this.tieOf(this.prisma, app, tieId);
  }

  /** A person's gate facts as they are now, outside any transaction. */
  personNow(app: CallApp, userId: string, now: Date) {
    return this.personOf(this.prisma, app, userId, now);
  }

  /** A person's open calls as they are now (outside any transaction). */
  openCalls(userId: string, now: Date, app?: AdultApp) {
    return this.openCallsOf(this.prisma, userId, now, app);
  }

  /** The names of people in an app, only for those who have one there (null names are left out). */
  async namesIn(app: CallApp, userIds: string[]): Promise<Map<string, string>> {
    if (userIds.length === 0) return new Map();
    const where = { userId: { in: userIds }, nickname: { not: null } };
    const select = { userId: true, nickname: true } as const;
    const rows =
      app === 'SWIPE'
        ? await this.prisma.swipeProfile.findMany({ where, select })
        : await this.prisma.cruisingProfile.findMany({ where, select });
    const names = new Map<string, string>();
    for (const row of rows) if (row.nickname) names.set(row.userId, row.nickname);
    return names;
  }

  /** Whether a session (a refresh-token family) is still live: a stream ends with its session. */
  async sessionLive(familyId: string, userId: string, now: Date): Promise<boolean> {
    const row = await this.prisma.session.findFirst({
      where: { familyId, userId, revokedAt: null, expiresAt: { gt: now } },
      select: { id: true },
    });
    return row !== null;
  }

  /** The rings still running (the timer is armed again for them after a restart). */
  ringsRunning(now: Date) {
    return this.prisma.adultCall.findMany({
      where: {
        ringExpiresAt: { gt: now },
        OR: [{ state: 'RINGING' }, HIDDEN_END],
      },
      select: CALL_SELECT,
    });
  }

  /** Rows whose ring is over and that have not been closed: the timer's work, and the sweep's. */
  ringOverBefore(now: Date, limit: number) {
    return this.prisma.adultCall.findMany({
      where: {
        ringExpiresAt: { lte: now },
        OR: [{ state: 'RINGING' }, HIDDEN_END],
      },
      select: CALL_SELECT,
      orderBy: { ringExpiresAt: 'asc' },
      take: limit,
    });
  }

  /** The open calls on one tie (a match or a conversation), as either side sees them. */
  openCallsOfTie(app: AdultApp, tieId: string, now: Date) {
    return this.prisma.adultCall.findMany({
      where: {
        app,
        tieId,
        OR: [
          { state: { in: ['RINGING', 'ACTIVE'] } },
          { ...HIDDEN_END, ringExpiresAt: { gt: now } },
        ],
      },
      select: CALL_SELECT,
    });
  }

  /**
   * Which side blocked the other, in any app: the caller's when the caller did (or both did), the
   * callee's when only they did, null when there is no block. Read under the pair lock.
   */
  async blockerOf(db: Db, callerId: string, calleeId: string): Promise<'CALLER' | 'CALLEE' | null> {
    const byCaller = { blockerId: callerId, blockedId: calleeId };
    const byCallee = { blockerId: calleeId, blockedId: callerId };
    const counts = await Promise.all([
      db.cruisingBlock.count({ where: byCaller }),
      db.swipeBlock.count({ where: byCaller }),
      db.videochatBlock.count({ where: byCaller }),
      db.cruisingBlock.count({ where: byCallee }),
      db.swipeBlock.count({ where: byCallee }),
      db.videochatBlock.count({ where: byCallee }),
    ]);
    if (counts[0]! + counts[1]! + counts[2]! > 0) return 'CALLER';
    return counts[3]! + counts[4]! + counts[5]! > 0 ? 'CALLEE' : null;
  }

  /** The calls that are running, for the sweep. */
  activeCalls(limit: number, after?: string) {
    return this.prisma.adultCall.findMany({
      where: { state: 'ACTIVE', ...(after ? { id: { gt: after } } : {}) },
      select: CALL_SELECT,
      orderBy: { id: 'asc' },
      take: limit,
    });
  }

  /** A person's own calls of the retention window (the team's read through a case, and the export). */
  callsOf(userId: string, now: Date) {
    return this.prisma.adultCall.findMany({
      where: {
        OR: [{ callerId: userId }, { calleeId: userId }],
        createdAt: { gt: new Date(now.getTime() - CALL_LOG_RETENTION_DAYS * DAY_MS) },
      },
      select: CALL_SELECT,
      orderBy: { createdAt: 'desc' },
    });
  }

  /** The calls between two people in the retention window (a report's page). */
  callsBetween(a: string, b: string, now: Date) {
    return this.prisma.adultCall.findMany({
      where: {
        OR: [
          { callerId: a, calleeId: b },
          { callerId: b, calleeId: a },
        ],
        createdAt: { gt: new Date(now.getTime() - CALL_LOG_RETENTION_DAYS * DAY_MS) },
      },
      select: CALL_SELECT,
      orderBy: { createdAt: 'desc' },
    });
  }

  /** Deletes up to `limit` rows past their retention; the number deleted (the cleanup loops until 0). */
  async deleteExpired(now: Date, limit: number): Promise<number> {
    const ids = await this.prisma.adultCall.findMany({
      // A call has no longest length: one still running goes once it ends.
      where: { expiresAt: { lte: now }, state: { not: 'ACTIVE' } },
      select: { id: true },
      take: limit,
    });
    if (ids.length === 0) return 0;
    const result = await this.prisma.adultCall.deleteMany({
      where: {
        id: { in: ids.map((row) => row.id) },
        expiresAt: { lte: now },
        state: { not: 'ACTIVE' },
      },
    });
    return result.count;
  }
}

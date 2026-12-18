import { Injectable } from '@nestjs/common';
import type { AdultApp, AdultCallEnd, AdultCallState } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import type { Db } from '../adult/adult-app-store.js';
import { withDeadlockRetry } from '../adult/pair-lock.js';
import { CALL_LOG_RETENTION_DAYS, type CallPatch } from './calls.rules.js';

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

/** The ends a caller must not tell from a ring (see `callerView`). */
const HIDDEN_ENDS: AdultCallEnd[] = ['DECLINED', 'NOT_RUNG'];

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
              { endReason: { in: HIDDEN_ENDS }, callerClosedAt: null, ringExpiresAt: { gt: now } },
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
    const day = new Date(now.getTime() - DAY_MS);
    const hour = new Date(now.getTime() - HOUR_MS);
    const [startedDay, startedHour, startedHourToCallee] = await Promise.all([
      db.adultCall.count({ where: { callerId, createdAt: { gt: day } } }),
      db.adultCall.count({ where: { callerId, createdAt: { gt: hour } } }),
      db.adultCall.count({ where: { callerId, calleeId, createdAt: { gt: hour } } }),
    ]);
    return { startedDay, startedHour, startedHourToCallee };
  }

  /** Rows whose ring is over and that have not been closed: the timer's work, and the sweep's. */
  ringOverBefore(now: Date, limit: number) {
    return this.prisma.adultCall.findMany({
      where: {
        ringExpiresAt: { lte: now },
        OR: [{ state: 'RINGING' }, { endReason: { in: HIDDEN_ENDS }, callerClosedAt: null }],
      },
      select: CALL_SELECT,
      orderBy: { ringExpiresAt: 'asc' },
      take: limit,
    });
  }

  /** The calls that are running, for the sweep. */
  activeCalls(limit: number) {
    return this.prisma.adultCall.findMany({
      where: { state: 'ACTIVE' },
      select: CALL_SELECT,
      orderBy: { answeredAt: 'asc' },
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
      where: { expiresAt: { lte: now } },
      select: { id: true },
      take: limit,
    });
    if (ids.length === 0) return 0;
    const result = await this.prisma.adultCall.deleteMany({
      where: { id: { in: ids.map((row) => row.id) }, expiresAt: { lte: now } },
    });
    return result.count;
  }
}

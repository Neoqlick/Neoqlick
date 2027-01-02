import { Injectable } from '@nestjs/common';
import type { Prisma, SfuSeatKind } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import {
  decideAdmission,
  decideKindChange,
  SFU_SEAT_SHARE,
  SFU_SEAT_UNITS,
  type SfuShare,
} from './sfu-capacity.rules.js';

export interface SeatRequest {
  room: string;
  identity: string;
  kind: SfuSeatKind;
  /** When the seat stops counting if the join is never confirmed. */
  expiresAt: Date;
  now: Date;
  budget: number;
}

/** The SFU's seats. The only place that reads or writes `sfu_seats`. */
@Injectable()
export class SfuSeatRepository {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * C1 to C8 in one transaction under one fixed advisory lock, so two tokens never both take the
   * last place. A rejoin only moves the expiry later; a new admission (or the reuse of a released
   * or expired row) writes the seat.
   */
  async admit(req: SeatRequest): Promise<'rejoin' | 'admit' | 'full'> {
    const decisions = await this.admitAll([req]);
    return decisions === 'full' ? 'full' : decisions[0]!;
  }

  /**
   * Several seats in one admission (a call's two people, 6 units): one transaction under the same
   * lock, each seat decided on the usage the ones before it left, and all or none written. A seat
   * that does not fit makes the whole admission `full` and nothing is written. With `db` (the
   * transaction of the caller) it runs on that connection and takes the capacity lock there, so a
   * caller that holds other locks never waits for a second connection; the lock is then held until
   * that transaction ends and is the last one it takes.
   */
  async admitAll(
    reqs: SeatRequest[],
    db?: Prisma.TransactionClient,
  ): Promise<Array<'rejoin' | 'admit'> | 'full'> {
    if (reqs.length === 0) return [];
    const now = reqs[0]!.now;
    const run = async (tx: Prisma.TransactionClient) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('neoqlick:sfu-capacity', 0))`;
      const held = await tx.sfuSeat.groupBy({
        by: ['kind'],
        where: { releasedAt: null, expiresAt: { gt: now } },
        _sum: { units: true },
      });
      const usage: Record<SfuShare, number> = { LIVE: 0, VIDEOCHAT: 0 };
      let total = 0;
      for (const row of held) {
        const units = row._sum.units ?? 0;
        usage[SFU_SEAT_SHARE[row.kind]] += units;
        total += units;
      }
      const decisions: Array<'rejoin' | 'admit'> = [];
      for (const req of reqs) {
        const existing = await tx.sfuSeat.findUnique({
          where: { room_identity: { room: req.room, identity: req.identity } },
          select: { releasedAt: true, expiresAt: true },
        });
        const decision = decideAdmission({ existing, usage, total }, req.kind, req.budget, req.now);
        if (decision === 'full') return 'full' as const;
        const where = { room_identity: { room: req.room, identity: req.identity } };
        if (decision === 'rejoin') {
          await tx.sfuSeat.update({
            where,
            data: {
              expiresAt: new Date(Math.max(existing!.expiresAt.getTime(), req.expiresAt.getTime())),
            },
          });
        } else {
          const fresh = {
            kind: req.kind,
            units: SFU_SEAT_UNITS[req.kind],
            issuedAt: req.now,
            expiresAt: req.expiresAt,
            joinedAt: null,
            releasedAt: null,
          };
          await tx.sfuSeat.upsert({
            where,
            create: { room: req.room, identity: req.identity, ...fresh },
            update: fresh,
          });
          usage[SFU_SEAT_SHARE[req.kind]] += fresh.units;
          total += fresh.units;
        }
        decisions.push(decision);
      }
      return decisions;
    };
    return db ? run(db) : this.prisma.$transaction(run);
  }

  /**
   * A live seat changes kind and units in place (a viewer goes on camera: 1 unit to 4; a guest goes
   * back: 4 to 1), decided on the whole budget under the one advisory lock, so two people asking for
   * the last room are decided by the lock. A seat that is not live (released, expired or never made)
   * is taken new with `createIfMissing`, else left alone (`missing`). With `db` (the caller's
   * transaction) it takes the lock there and holds it until that transaction ends: it is the last
   * lock the caller takes, as for `admitAll`.
   */
  async changeKind(
    req: SeatRequest,
    options: { createIfMissing: boolean },
    db?: Prisma.TransactionClient,
  ): Promise<'same' | 'change' | 'full' | 'missing'> {
    const run = async (tx: Prisma.TransactionClient) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('neoqlick:sfu-capacity', 0))`;
      const where = { room_identity: { room: req.room, identity: req.identity } };
      const existing = await tx.sfuSeat.findUnique({ where });
      const live =
        existing !== null &&
        existing.releasedAt === null &&
        existing.expiresAt.getTime() > req.now.getTime();
      const held = await tx.sfuSeat.groupBy({
        by: ['kind'],
        where: { releasedAt: null, expiresAt: { gt: req.now } },
        _sum: { units: true },
      });
      const usage: Record<SfuShare, number> = { LIVE: 0, VIDEOCHAT: 0 };
      let total = 0;
      for (const row of held) {
        const units = row._sum.units ?? 0;
        usage[SFU_SEAT_SHARE[row.kind]] += units;
        total += units;
      }
      if (!live || !existing) {
        if (!options.createIfMissing) return 'missing' as const;
        const decision = decideAdmission(
          {
            existing: existing
              ? { releasedAt: existing.releasedAt, expiresAt: existing.expiresAt }
              : null,
            usage,
            total,
          },
          req.kind,
          req.budget,
          req.now,
        );
        if (decision === 'full') return 'full' as const;
        const fresh = {
          kind: req.kind,
          units: SFU_SEAT_UNITS[req.kind],
          issuedAt: req.now,
          expiresAt: req.expiresAt,
          joinedAt: null,
          releasedAt: null,
        };
        await tx.sfuSeat.upsert({
          where,
          create: { room: req.room, identity: req.identity, ...fresh },
          update: fresh,
        });
        return 'change' as const;
      }
      const decision = decideKindChange(
        { current: { kind: existing.kind }, usage, total },
        req.kind,
        req.budget,
      );
      if (decision === 'change') {
        await tx.sfuSeat.update({
          where,
          data: { kind: req.kind, units: SFU_SEAT_UNITS[req.kind] },
        });
      }
      return decision;
    };
    return db ? run(db) : this.prisma.$transaction(run);
  }

  /**
   * The join is confirmed (`participant_joined`): the seat lasts until the room's end. A seat that
   * already expired is not revived by a late webhook: the next token asks for a seat again.
   */
  async confirmJoined(room: string, identity: string, roomEndsAt: Date, now: Date): Promise<void> {
    await this.prisma.sfuSeat.updateMany({
      where: { room, identity, releasedAt: null, expiresAt: { gt: now } },
      data: { joinedAt: now, expiresAt: roomEndsAt },
    });
  }

  /** How many people of the room ever confirmed a join (kept after they leave). */
  joinedCount(room: string): Promise<number> {
    return this.prisma.sfuSeat.count({ where: { room, joinedAt: { not: null } } });
  }

  /** The person left, was removed or the token went unused. */
  async release(
    room: string,
    identity: string,
    now: Date,
    db: Prisma.TransactionClient = this.prisma,
  ): Promise<void> {
    await db.sfuSeat.updateMany({
      where: { room, identity, releasedAt: null },
      data: { releasedAt: now },
    });
  }

  /** The room ended: every seat in it. */
  async releaseRoom(room: string, now: Date): Promise<void> {
    await this.prisma.sfuSeat.updateMany({
      where: { room, releasedAt: null },
      data: { releasedAt: now },
    });
  }

  /** The rooms with a seat of these kinds that still counts. */
  async roomsHeld(kinds: SfuSeatKind[], now: Date): Promise<string[]> {
    const rows = await this.prisma.sfuSeat.findMany({
      where: { kind: { in: kinds }, releasedAt: null, expiresAt: { gt: now } },
      distinct: ['room'],
      select: { room: true },
    });
    return rows.map((row) => row.room);
  }

  /** Seats of the room past their expiry whose identity is not in the SFU's list of participants. */
  async releaseAbsent(room: string, present: string[], now: Date): Promise<number> {
    const result = await this.prisma.sfuSeat.updateMany({
      where: { room, releasedAt: null, expiresAt: { lte: now }, identity: { notIn: present } },
      data: { releasedAt: now },
    });
    return result.count;
  }

  /**
   * The room's truth as the SFU lists it, for seats of `kind`: who is in the room and never
   * confirmed is confirmed (a lost `participant_joined`), and who had joined before `listedAt` and is
   * not there any more is released (a lost `participant_left`), so a seat never stays taken until
   * the room's end by someone who is gone.
   */
  async syncRoom(input: {
    room: string;
    kind: SfuSeatKind;
    present: string[];
    listedAt: Date;
    roomEndsAt: Date;
    now: Date;
  }): Promise<void> {
    const seats = { room: input.room, kind: input.kind, releasedAt: null };
    await this.prisma.sfuSeat.updateMany({
      where: { ...seats, joinedAt: null, identity: { in: input.present } },
      data: { joinedAt: input.now, expiresAt: input.roomEndsAt },
    });
    await this.prisma.sfuSeat.updateMany({
      where: { ...seats, joinedAt: { lt: input.listedAt }, identity: { notIn: input.present } },
      data: { releasedAt: input.now },
    });
  }

  /**
   * The seats of the people who are in the room count until `until`. For rooms without an end of
   * their own: called on every reconcile, it never shortens a seat nor brings back a released one.
   * Returns who has no seat: a leave and a join that crossed, or rows pruned in a long failure.
   */
  async renew(room: string, present: string[], until: Date): Promise<string[]> {
    if (present.length === 0) return [];
    await this.prisma.sfuSeat.updateMany({
      where: { room, releasedAt: null, identity: { in: present }, expiresAt: { lt: until } },
      data: { expiresAt: until },
    });
    const seated = await this.prisma.sfuSeat.findMany({
      where: { room, releasedAt: null, identity: { in: present } },
      select: { identity: true },
    });
    const held = new Set(seated.map((seat) => seat.identity));
    return present.filter((identity) => !held.has(identity));
  }

  /** Rows that stopped counting before `before` (released or expired). */
  async prune(before: Date): Promise<number> {
    const result = await this.prisma.sfuSeat.deleteMany({
      where: { OR: [{ releasedAt: { lt: before } }, { expiresAt: { lt: before } }] },
    });
    return result.count;
  }
}

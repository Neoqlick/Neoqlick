import { Injectable } from '@nestjs/common';
import type { SfuSeatKind } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import {
  decideAdmission,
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
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('neoqlick:sfu-capacity', 0))`;
      const existing = await tx.sfuSeat.findUnique({
        where: { room_identity: { room: req.room, identity: req.identity } },
        select: { releasedAt: true, expiresAt: true },
      });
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
      const decision = decideAdmission({ existing, usage, total }, req.kind, req.budget, req.now);
      const where = { room_identity: { room: req.room, identity: req.identity } };
      if (decision === 'rejoin') {
        await tx.sfuSeat.update({
          where,
          data: {
            expiresAt: new Date(Math.max(existing!.expiresAt.getTime(), req.expiresAt.getTime())),
          },
        });
      } else if (decision === 'admit') {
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
      }
      return decision;
    });
  }

  /** The join is confirmed (`participant_joined`): the seat lasts until the room's end. */
  async confirmJoined(room: string, identity: string, roomEndsAt: Date, now: Date): Promise<void> {
    await this.prisma.sfuSeat.updateMany({
      where: { room, identity, releasedAt: null },
      data: { joinedAt: now, expiresAt: roomEndsAt },
    });
  }

  /** The person left, was removed or the token went unused. */
  async release(room: string, identity: string, now: Date): Promise<void> {
    await this.prisma.sfuSeat.updateMany({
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

  /** Seats of the room past their expiry whose identity is not in the SFU's list of participants. */
  async releaseAbsent(room: string, present: string[], now: Date): Promise<number> {
    const result = await this.prisma.sfuSeat.updateMany({
      where: { room, releasedAt: null, expiresAt: { lte: now }, identity: { notIn: present } },
      data: { releasedAt: now },
    });
    return result.count;
  }

  /** Rows that stopped counting before `before` (released or expired). */
  async prune(before: Date): Promise<number> {
    const result = await this.prisma.sfuSeat.deleteMany({
      where: { OR: [{ releasedAt: { lt: before } }, { expiresAt: { lt: before } }] },
    });
    return result.count;
  }

  /** The units held by live seats now, by kind (for the admin card, later). */
  async usage(now: Date): Promise<Record<SfuSeatKind, number>> {
    const held = await this.prisma.sfuSeat.groupBy({
      by: ['kind'],
      where: { releasedAt: null, expiresAt: { gt: now } },
      _sum: { units: true },
    });
    const out: Record<SfuSeatKind, number> = { VIDEOCHAT: 0, LIVE_VIEWER: 0, LIVE_PUBLISHER: 0 };
    for (const row of held) out[row.kind] = row._sum.units ?? 0;
    return out;
  }
}

import { Injectable } from '@nestjs/common';
import type { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';

/** Identities removed by force from a room. The only place that reads or writes `sfu_revocations`. */
@Injectable()
export class SfuRevocationRepository {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Records the identities, idempotently. Pass the transaction of the cause (a block, a suspension)
   * so the two commit together.
   */
  async revoke(
    entries: { room: string; identity: string }[],
    expiresAt: Date,
    now: Date,
    db: Prisma.TransactionClient | PrismaService = this.prisma,
  ): Promise<void> {
    for (const { room, identity } of entries) {
      await db.sfuRevocation.upsert({
        where: { room_identity: { room, identity } },
        create: { room, identity, revokedAt: now, expiresAt },
        update: { revokedAt: now, expiresAt },
      });
    }
  }

  async isRevoked(room: string, identity: string, now: Date): Promise<boolean> {
    const row = await this.prisma.sfuRevocation.findUnique({
      where: { room_identity: { room, identity } },
      select: { expiresAt: true },
    });
    return row !== null && row.expiresAt.getTime() > now.getTime();
  }

  /** Lifts a revocation (idempotent): a person invited back after the cause left. */
  async clear(room: string, identity: string): Promise<void> {
    await this.prisma.sfuRevocation.deleteMany({ where: { room, identity } });
  }

  async prune(now: Date): Promise<number> {
    const result = await this.prisma.sfuRevocation.deleteMany({
      where: { expiresAt: { lte: now } },
    });
    return result.count;
  }
}

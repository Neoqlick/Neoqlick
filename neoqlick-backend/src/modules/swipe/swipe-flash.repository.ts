import { Injectable } from '@nestjs/common';
import type { SwipeFlash } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import type { FlashLimitReached, FlashLimits } from './swipe-flash.rules.js';

export interface NewFlash {
  ref: string;
  ownerId: string;
  storageKey: string;
  width: number;
  height: number;
  hash: string;
  viewMode: 'WINDOW' | 'ONCE';
  audience: 'DECK' | 'MATCHES';
  createdAt: Date;
  expiresAt: Date;
}

export type CreateResult = { flash: SwipeFlash } | { reached: FlashLimitReached };

/** Flash's table and what publishing reads around it. */
@Injectable()
export class SwipeFlashRepository {
  constructor(private readonly prisma: PrismaService) {}

  async isActive(userId: string): Promise<boolean> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { isActive: true },
    });
    return user?.isActive === true;
  }

  /** A LIVE photo in the public part of the profile (not the private album). */
  async hasLivePublicPhoto(ownerId: string): Promise<boolean> {
    const count = await this.prisma.swipePhoto.count({
      where: { ownerId, status: 'LIVE', inAlbum: false },
      take: 1,
    });
    return count > 0;
  }

  /** An open MINOR report about the person, made since `since`. */
  async hasOpenMinorReportSince(userId: string, since: Date): Promise<boolean> {
    const count = await this.prisma.swipeReport.count({
      where: { reportedId: userId, reason: 'MINOR', status: 'OPEN', createdAt: { gt: since } },
      take: 1,
    });
    return count > 0;
  }

  /** When the oldest LIVE Flash that nobody has reviewed was published. */
  async oldestUnreviewedLive(now: Date): Promise<Date | null> {
    const row = await this.prisma.swipeFlash.findFirst({
      where: { status: 'LIVE', reviewedAt: null, expiresAt: { gt: now } },
      orderBy: { createdAt: 'asc' },
      select: { createdAt: true },
    });
    return row?.createdAt ?? null;
  }

  /** The dHash of every Flash that is hidden, held or removed while its row exists (O4). */
  async unavailableFlashHashes(): Promise<string[]> {
    const rows = await this.prisma.swipeFlash.findMany({
      where: { status: { in: ['HIDDEN', 'HELD', 'REMOVED'] } },
      select: { hash: true },
    });
    return rows.map((row) => row.hash);
  }

  /** The hashes of the person's own photos that are pending, hidden or rejected. */
  async ownPhotoHashes(ownerId: string): Promise<string[]> {
    const rows = await this.prisma.swipePhoto.findMany({
      where: { ownerId, status: { in: ['PENDING', 'HIDDEN', 'REJECTED'] } },
      select: { hash: true },
    });
    return rows.map((row) => row.hash);
  }

  /** The limits' counters, read outside the lock to refuse early; the insert counts again. */
  async counts(ownerId: string, now: Date, dayStart: Date) {
    const [live, day, server] = await Promise.all([
      this.prisma.swipeFlash.count({ where: { ownerId, status: 'LIVE', expiresAt: { gt: now } } }),
      this.prisma.swipeFlash.count({ where: { ownerId, createdAt: { gte: dayStart } } }),
      this.prisma.swipeFlash.count({ where: { status: 'LIVE', expiresAt: { gt: now } } }),
    ]);
    return { live, day, server };
  }

  /**
   * Inserts the Flash if the limits hold. The author's profile row is locked first, so two
   * publishes made together are counted one after the other and cannot both pass (6.2.1.5).
   */
  async createWithinLimits(
    data: NewFlash,
    limits: FlashLimits,
    now: Date,
    dayStart: Date,
  ): Promise<CreateResult> {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM swipe_profiles WHERE user_id = ${data.ownerId}::uuid FOR UPDATE`;
      const live = await tx.swipeFlash.count({
        where: { ownerId: data.ownerId, status: 'LIVE', expiresAt: { gt: now } },
      });
      if (live >= limits.live) return { reached: 'LIVE' as const };
      const day = await tx.swipeFlash.count({
        where: { ownerId: data.ownerId, createdAt: { gte: dayStart } },
      });
      if (day >= limits.perDay) return { reached: 'DAY' as const };
      const server = await tx.swipeFlash.count({
        where: { status: 'LIVE', expiresAt: { gt: now } },
      });
      if (server >= limits.serverCap) return { reached: 'SERVER' as const };
      const flash = await tx.swipeFlash.create({
        data: { ...data, status: 'LIVE', watermarked: true },
      });
      return { flash };
    });
  }
}

import { Injectable } from '@nestjs/common';
import type { Prisma, SwipeFlash, SwipeProfile } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { activeWhere } from '../adult/adult.repository.js';
import { FLASH_LIFETIME_MS, MINOR_BLOCK_MS } from './swipe-flash.rules.js';
import type { FlashLimitReached, FlashLimits } from './swipe-flash.rules.js';

type Db = PrismaService | Prisma.TransactionClient;

/** A MINOR report about a person that is open and was made in the last 24 hours (O7). */
export function minorOpenWhere(now: Date): Prisma.SwipeReportWhereInput {
  return {
    reason: 'MINOR',
    status: 'OPEN',
    createdAt: { gt: new Date(now.getTime() - MINOR_BLOCK_MS) },
  };
}

export interface NewFlash {
  ref: string;
  ownerId: string;
  storageKey: string;
  width: number;
  height: number;
  hash: string;
  viewMode: 'WINDOW' | 'ONCE';
  audience: 'DECK' | 'MATCHES';
}

/** Everything that says whether a person may publish, read at one moment. */
export interface AuthorState {
  /** False when the account is gone. */
  exists: boolean;
  active: boolean;
  profile: SwipeProfile | null;
  /** A shared 18+ suspension in force. */
  sharedSuspension: boolean;
  verified: boolean;
  livePublicPhoto: boolean;
  /** An open MINOR report made in the last 24 hours (O7). */
  openMinorReport: boolean;
}

/** `refusal` is what the caller's `judge` said about the author's state inside the lock. */
export type CreateResult<R> =
  { flash: SwipeFlash } | { reached: FlashLimitReached } | { refusal: R } | { gone: true };

/** Flash's table and what publishing reads around it. */
@Injectable()
export class SwipeFlashRepository {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * The author's standing, read with `db` (the pool, or the transaction that holds the lock). One
   * query after another: a transaction has a single connection, so asking together gains nothing.
   */
  async authorStateWith(db: Db, userId: string, now: Date): Promise<AuthorState> {
    const user = await db.user.findUnique({ where: { id: userId }, select: { isActive: true } });
    const profile = await db.swipeProfile.findUnique({ where: { userId } });
    const shared = await db.adultSuspension.count({ where: { userId, ...activeWhere(now) } });
    const verification = await db.adultVerification.findUnique({
      where: { userId },
      select: { status: true },
    });
    const photo = await db.swipePhoto.count({
      where: { ownerId: userId, status: 'LIVE', inAlbum: false },
      take: 1,
    });
    const minor = await db.swipeReport.count({
      where: { reportedId: userId, ...minorOpenWhere(now) },
    });
    return {
      exists: !!user,
      active: user?.isActive === true,
      profile,
      sharedSuspension: shared > 0,
      verified: verification?.status === 'APPROVED',
      livePublicPhoto: photo > 0,
      openMinorReport: minor > 0,
    };
  }

  authorState(userId: string, now: Date): Promise<AuthorState> {
    return this.authorStateWith(this.prisma, userId, now);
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
   * Inserts the Flash if the author may still publish and the limits hold, all under the author's
   * locks and with the time of the lock. The account row is locked first (`FOR KEY SHARE`, the
   * lock the foreign key takes anyway), then the profile row: the order of an account's deletion
   * and of a username change, so the three never wait on each other. Two publishes made together
   * are counted one after the other (6.2.1.5). A suspension, a deletion or a MINOR report that
   * landed since the first checks is seen here: `judge` says what to refuse.
   */
  async createWithinLimits<R>(
    data: NewFlash,
    limits: FlashLimits,
    judge: (state: AuthorState, now: Date) => R | null,
  ): Promise<CreateResult<R>> {
    return this.prisma.$transaction(async (tx) => {
      const account = await tx.$queryRaw<
        { id: string }[]
      >`SELECT id FROM users WHERE id = ${data.ownerId}::uuid FOR KEY SHARE`;
      if (account.length === 0) return { gone: true as const };
      await tx.$queryRaw`SELECT 1 FROM swipe_profiles WHERE user_id = ${data.ownerId}::uuid FOR UPDATE`;
      const now = new Date();
      const refusal = judge(await this.authorStateWith(tx, data.ownerId, now), now);
      if (refusal !== null) return { refusal };
      const dayStart = new Date(now.getTime() - 24 * 60 * 60 * 1000);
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
        data: {
          ...data,
          status: 'LIVE',
          watermarked: true,
          createdAt: now,
          expiresAt: new Date(now.getTime() + FLASH_LIFETIME_MS),
        },
      });
      return { flash };
    });
  }
}

import { Injectable } from '@nestjs/common';
import { Prisma, type SwipeFlash, type SwipeProfile } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { activeWhere } from '../adult/adult.repository.js';
import { lockPair } from '../adult/pair-lock.js';
import { matchedWith, visibleOwner } from './swipe-flash.viewable.js';
import type { StoredSticker } from './swipe-flash-stickers.rules.js';
import { FLASH_LIFETIME_MS, MINOR_BLOCK_MS } from './swipe-flash.rules.js';
import type { PlaceToStore } from './swipe-places.rules.js';
import { refusedImage } from './swipe-refused-image.js';
import type { FlashLimitReached, FlashLimits } from './swipe-flash.rules.js';

type Db = PrismaService | Prisma.TransactionClient;

/**
 * A MINOR report about a person that is open and either made in the last 24 hours or confirmed
 * by the team to stay in force until decided.
 */
export function minorOpenWhere(now: Date): Prisma.SwipeReportWhereInput {
  return {
    reason: 'MINOR',
    status: 'OPEN',
    OR: [
      { createdAt: { gt: new Date(now.getTime() - MINOR_BLOCK_MS) } },
      { confirmedAt: { not: null } },
    ],
  };
}

export interface NewFlash {
  ref: string;
  ownerId: string;
  storageKey: string;
  width: number;
  height: number;
  hash: string;
  /** The size of the stored file: the archive's capacity counts it. */
  fileBytes?: number;
  viewMode: 'WINDOW' | 'ONCE';
  audience: 'DECK' | 'MATCHES';
  /** The location sticker, from the server's own reading of it (never the client's fields). */
  place?: PlaceToStore;
  /** The interactive stickers and mentions as stored (a mention holds the person's id). */
  stickers?: StoredSticker[] | null;
  altText?: string | null;
  /**
   * The other fingerprints of the final picture the refused-image rule reads with `hash`: never
   * stored, never written anywhere.
   */
  checkHashes?: string[];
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
  /** An open MINOR report made in the last 24 hours. */
  openMinorReport: boolean;
}

/** `refusal` is what the caller's `judge` said about the author's state inside the lock. */
export type CreateResult<R> =
  | { flash: SwipeFlash }
  | { reached: FlashLimitReached }
  | { refusal: R }
  /** The image is refused by the one rule, read again under the author's locks. */
  | { image: true }
  /** A mentioned person is gone, is no longer a match, is blocked or is out of standing. */
  | { mention: true }
  | { gone: true };

/** Flash's table and what publishing reads around it. */
@Injectable()
export class SwipeFlashRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** The pool, for a read that is not inside a transaction. */
  get pool(): PrismaService {
    return this.prisma;
  }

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

  /** The one rule of the refused image, read with the pool for an early refusal. */
  refusedImage(ownerId: string, hash: string | readonly string[]): Promise<boolean> {
    return refusedImage(this.prisma, ownerId, hash);
  }

  /**
   * The people among `where` whom the author may mention now: a match, no block either way, active,
   * entered, with a name and not suspended (the visible owner of the tray). Read with `db`.
   */
  async mentionable(
    db: Db,
    authorId: string,
    where: { usernames: string[] } | { ids: string[] },
    now: Date,
  ): Promise<{ id: string; username: string | null }[]> {
    return db.user.findMany({
      where: {
        AND: [
          'usernames' in where ? { username: { in: where.usernames } } : { id: { in: where.ids } },
          visibleOwner(authorId, now),
          matchedWith(authorId),
          { id: { not: authorId } },
        ],
      },
      select: { id: true, username: true },
    });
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
   * are counted one after the other. A suspension, a deletion or a MINOR report that
   * landed since the first checks is seen here: `judge` says what to refuse.
   */
  async createWithinLimits<R>(
    data: NewFlash,
    limits: FlashLimits,
    judge: (state: AuthorState, now: Date) => R | null,
  ): Promise<CreateResult<R>> {
    return this.prisma.$transaction(async (tx) => {
      // The lock order of every Flash path: the pairs (one per mentioned person), the accounts' rows
      // in id order in one statement (the author's and every mentioned person's), then the profile.
      const mentioned = [
        ...new Set(
          (data.stickers ?? []).flatMap((sticker) =>
            sticker.type === 'MENTION' ? [sticker.userId] : [],
          ),
        ),
      ].toSorted();
      for (const id of mentioned) await lockPair(tx, data.ownerId, id);
      const accounts = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM users
        WHERE id IN (${Prisma.join([data.ownerId, ...mentioned].map((id) => Prisma.sql`${id}::uuid`))})
        ORDER BY id FOR KEY SHARE`;
      if (!accounts.some((row) => row.id === data.ownerId)) return { gone: true as const };
      if (accounts.length !== 1 + mentioned.length) return { mention: true as const };
      await tx.$queryRaw`SELECT 1 FROM swipe_profiles WHERE user_id = ${data.ownerId}::uuid FOR UPDATE`;
      const now = new Date();
      const refusal = judge(await this.authorStateWith(tx, data.ownerId, now), now);
      if (refusal !== null) return { refusal };
      // Read again under the locks: a report about the author's own images that landed since the
      // early check is seen here, and one that comes after waits for this transaction (it takes the
      // author's profile lock too). A case about somebody else's image has no such order: it is read
      // as committed at this moment.
      if (await refusedImage(tx, data.ownerId, [data.hash, ...(data.checkHashes ?? [])])) {
        return { image: true as const };
      }
      if (mentioned.length > 0) {
        const still = await this.mentionable(tx, data.ownerId, { ids: mentioned }, now);
        if (still.length !== mentioned.length) return { mention: true as const };
      }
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
      const { place, stickers, altText, checkHashes: _checked, ...columns } = data;
      const flash = await tx.swipeFlash.create({
        data: {
          ...columns,
          ...place,
          stickers: stickers && stickers.length > 0 ? stickers : Prisma.DbNull,
          altText: altText ?? null,
          status: 'LIVE',
          createdAt: now,
          expiresAt: new Date(now.getTime() + FLASH_LIFETIME_MS),
        },
      });
      return { flash };
    });
  }
}

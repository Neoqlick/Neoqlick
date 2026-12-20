import { Injectable } from '@nestjs/common';
import type {
  AdultApp,
  AdultSuspension,
  AdultSuspensionCategory,
  AdultVerification,
  Prisma,
} from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import type { Db } from './adult-app-store.js';
import { VERIFICATIONS_PER_DAY } from './adult.rules.js';
import { withDeadlockRetry } from './pair-lock.js';

const DAY_MS = 24 * 60 * 60 * 1000;

const personSelect = { id: true, name: true, email: true } as const;

/** Active at `now`: not lifted, and permanent or not over yet. */
export function activeWhere(now: Date): Prisma.AdultSuspensionWhereInput {
  return { liftedAt: null, OR: [{ until: null }, { until: { gt: now } }] };
}

const keys = (rows: { userId: string; verificationKey: string | null }[]) =>
  new Map(rows.map((row) => [row.userId, row.verificationKey as string]));

/**
 * The shared safety's own tables: the account's verification, the shared
 * suspensions, the banned email hashes and the suspensions listed for review. The apps' tables are
 * reached through their repositories (`AdultAppStore`), inside `transaction`.
 */
@Injectable()
export class AdultRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** Runs `work` in one transaction; the app repositories take the `db` it is given. */
  transaction<T>(work: (db: Db) => Promise<T>): Promise<T> {
    return withDeadlockRetry(() => this.prisma.$transaction(work, { timeout: 15_000 }));
  }

  // ---- Accounts ----------------------------------------------------------------------------------

  findUser(id: string) {
    return this.prisma.user.findUnique({
      where: { id },
      select: { id: true, name: true, email: true, locale: true, username: true },
    });
  }

  /** The account's adult names: its username and its Cruising nickname. */
  async namesOf(userId: string): Promise<{ username: string | null; cruising: string | null }> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { username: true, cruisingProfile: { select: { nickname: true } } },
    });
    return { username: user?.username ?? null, cruising: user?.cruisingProfile?.nickname ?? null };
  }

  // ---- Verification ------------------------------------------------------------------------------

  findVerification(userId: string): Promise<AdultVerification | null> {
    return this.prisma.adultVerification.findUnique({ where: { userId } });
  }

  saveVerification(
    userId: string,
    data: Omit<Prisma.AdultVerificationUncheckedCreateInput, 'userId'>,
  ): Promise<AdultVerification> {
    return this.prisma.adultVerification.upsert({
      where: { userId },
      create: { userId, ...data },
      update: data,
    });
  }

  /**
   * Takes the photo off the row of a possible minor: only while the row is still PENDING or
   * APPROVED and still points to `key` (so a withdrawal that came first, or a second run, changes
   * nothing).
   */
  async detachPhotoIf(userId: string, key: string, now: Date): Promise<boolean> {
    const { count } = await this.prisma.adultVerification.updateMany({
      where: { userId, status: { in: ['PENDING', 'APPROVED'] }, photoKey: key },
      data: {
        status: 'NONE',
        photoKey: null,
        photoHash: null,
        consentVersion: null,
        accessUntil: null,
        note: null,
        withdrawnAt: now,
        withdrawnReason: 'Possible minor',
      },
    });
    return count > 0;
  }

  /** Updates the verification only while it is in `status` (a decision races nothing). */
  async updateVerificationIf(
    userId: string,
    status: AdultVerification['status'],
    data: Prisma.AdultVerificationUncheckedUpdateInput,
  ): Promise<boolean> {
    const { count } = await this.prisma.adultVerification.updateMany({
      where: { userId, status },
      data,
    });
    return count > 0;
  }

  /** The approved accounts among `userIds` (the "Verified" badge in the three apps). */
  async verifiedAmong(userIds: string[]): Promise<Set<string>> {
    if (userIds.length === 0) return new Set();
    const rows = await this.prisma.adultVerification.findMany({
      where: { userId: { in: userIds }, status: 'APPROVED' },
      select: { userId: true },
    });
    return new Set(rows.map((row) => row.userId));
  }

  /**
   * Uses one of the day's attempts, atomically (never read-then-write): creates the row as NONE
   * when there is none, then either starts a new day (the window is over) or counts one more while
   * the day has room. False: the day's attempts are used up.
   */
  async useAttempt(userId: string, now: Date): Promise<boolean> {
    // `ON CONFLICT DO NOTHING`: attempts that arrive at once all find the row, none fails creating it.
    await this.prisma.adultVerification.createMany({ data: [{ userId }], skipDuplicates: true });
    const dayAgo = new Date(now.getTime() - DAY_MS);
    const fresh = await this.prisma.adultVerification.updateMany({
      where: { userId, OR: [{ triesSince: null }, { triesSince: { lte: dayAgo } }] },
      data: { tries: 1, triesSince: now },
    });
    if (fresh.count > 0) return true;
    const more = await this.prisma.adultVerification.updateMany({
      where: { userId, tries: { lt: VERIFICATIONS_PER_DAY }, triesSince: { gt: dayAgo } },
      data: { tries: { increment: 1 } },
    });
    return more.count > 0;
  }

  /**
   * Saves the new photo as PENDING under the row's lock. `conflict` carries the status found when
   * the person already has a photo waiting or approved (two uploads at once: the second loses);
   * otherwise the key of the file the row pointed to, which the caller deletes.
   */
  savePending(
    userId: string,
    data: Omit<Prisma.AdultVerificationUncheckedUpdateInput, 'userId'>,
  ): Promise<{ conflict: AdultVerification['status'] } | { previousKey: string | null }> {
    return this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<
        Array<{ status: AdultVerification['status']; photo_key: string | null }>
      >`
        SELECT status::text AS status, photo_key FROM adult_verifications WHERE user_id = ${userId}::uuid FOR UPDATE`;
      const row = rows[0];
      if (row && (row.status === 'PENDING' || row.status === 'APPROVED')) {
        return { conflict: row.status };
      }
      await tx.adultVerification.update({ where: { userId }, data });
      return { previousKey: row?.photo_key ?? null };
    });
  }

  /** Sets `openedAt` the first time a team member opens the photo. */
  async markOpened(userId: string, key: string, now: Date): Promise<void> {
    await this.prisma.adultVerification.updateMany({
      where: { userId, photoKey: key, openedAt: null },
      data: { openedAt: now },
    });
  }

  /** The member may see their own approved photo until `until` (only while a photo exists). */
  async grantAccess(userId: string, until: Date): Promise<boolean> {
    const { count } = await this.prisma.adultVerification.updateMany({
      where: { userId, status: 'APPROVED', photoKey: { not: null } },
      data: { accessUntil: until },
    });
    return count > 0;
  }

  /** The fingerprints of every other account's photo that waits or is approved. */
  async otherVerificationHashes(userId: string): Promise<string[]> {
    const rows = await this.prisma.adultVerification.findMany({
      where: {
        userId: { not: userId },
        status: { in: ['PENDING', 'APPROVED'] },
        photoHash: { not: null },
      },
      select: { photoHash: true },
    });
    return rows.map((row) => row.photoHash as string);
  }

  /** The one queue: photos waiting, oldest first, with the account's names. */
  pendingVerifications() {
    return this.prisma.adultVerification.findMany({
      where: { status: 'PENDING' },
      orderBy: { sentAt: 'asc' },
      take: 200,
      include: {
        user: {
          select: {
            ...personSelect,
            username: true,
            createdAt: true,
            cruisingProfile: { select: { nickname: true } },
          },
        },
      },
    });
  }

  countPendingVerifications(): Promise<number> {
    return this.prisma.adultVerification.count({ where: { status: 'PENDING' } });
  }

  async newestVerificationAt(): Promise<Date | null> {
    const row = await this.prisma.adultVerification.findFirst({
      where: { status: 'PENDING' },
      orderBy: { sentAt: 'desc' },
      select: { sentAt: true },
    });
    return row?.sentAt ?? null;
  }

  /** Every verification photo still pointed to (the orphan cleanup keeps them). */
  async photoKeys(): Promise<Set<string>> {
    const rows = await this.prisma.adultVerification.findMany({
      where: { photoKey: { not: null } },
      select: { photoKey: true },
    });
    return new Set(rows.map((row) => row.photoKey as string));
  }

  /** The team's past decisions and withdrawals of an account's verification (activity log). */
  verificationHistory(userId: string) {
    return this.prisma.activityLog.findMany({
      where: {
        targetType: 'adult',
        targetId: userId,
        action: { in: ['adult.verification_decided', 'adult.verification_withdrawn'] },
      },
      orderBy: { createdAt: 'desc' },
      take: 50,
      select: { action: true, actorName: true, details: true, createdAt: true },
    });
  }

  // ---- Shared suspensions ------------------------------------------------------------------------

  activeSuspension(userId: string, now: Date): Promise<AdultSuspension | null> {
    return this.prisma.adultSuspension.findFirst({
      where: { userId, ...activeWhere(now) },
      orderBy: { createdAt: 'desc' },
    });
  }

  /** Active shared suspensions among `userIds`. */
  async suspendedAmong(userIds: string[], now: Date): Promise<Set<string>> {
    if (userIds.length === 0) return new Set();
    const rows = await this.prisma.adultSuspension.findMany({
      where: { userId: { in: userIds }, ...activeWhere(now) },
      select: { userId: true },
    });
    return new Set(rows.map((row) => row.userId));
  }

  createSuspension(db: Db, data: Prisma.AdultSuspensionUncheckedCreateInput) {
    return db.adultSuspension.create({ data });
  }

  /** Ends every active shared suspension of the account (one is active at a time). */
  async liftSuspensions(
    db: Db,
    userId: string,
    now: Date,
    data: { liftedById: string | null; liftReason: string },
  ): Promise<AdultSuspension[]> {
    const active = await db.adultSuspension.findMany({ where: { userId, ...activeWhere(now) } });
    if (active.length > 0) {
      await db.adultSuspension.updateMany({
        where: { id: { in: active.map((row) => row.id) } },
        data: { liftedAt: now, ...data },
      });
    }
    return active;
  }

  suspensionsOf(userId: string) {
    return this.prisma.adultSuspension.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
      include: {
        by: { select: { id: true, name: true } },
        liftedBy: { select: { id: true, name: true } },
      },
    });
  }

  // ---- Banned emails --------------------------------------------------------------

  createBannedEmail(data: {
    emailHash: string;
    category: AdultSuspensionCategory;
    expiresAt: Date;
  }) {
    return this.prisma.adultBannedEmail.create({ data });
  }

  async isBannedHash(emailHash: string, now: Date): Promise<boolean> {
    const row = await this.prisma.adultBannedEmail.findFirst({
      where: { emailHash, expiresAt: { gt: now } },
      select: { id: true },
    });
    return !!row;
  }

  async deleteBannedHash(emailHash: string): Promise<number> {
    const { count } = await this.prisma.adultBannedEmail.deleteMany({ where: { emailHash } });
    return count;
  }

  async deleteExpiredBans(now: Date): Promise<number> {
    const { count } = await this.prisma.adultBannedEmail.deleteMany({
      where: { expiresAt: { lte: now } },
    });
    return count;
  }

  // ---- Per-app suspensions to review (migration) ---------------------------------------

  pendingReviews() {
    return this.prisma.adultSuspensionReview.findMany({
      where: { status: 'PENDING' },
      orderBy: { suspendedAt: 'asc' },
      include: { user: { select: personSelect } },
    });
  }

  findPendingReview(app: AdultApp, userId: string) {
    return this.prisma.adultSuspensionReview.findFirst({
      where: { app, userId, status: 'PENDING' },
      orderBy: { suspendedAt: 'desc' },
    });
  }

  async closeReview(
    app: AdultApp,
    userId: string,
    status: 'SHARED' | 'KEPT',
    decidedById: string,
    now: Date,
  ): Promise<void> {
    await this.prisma.adultSuspensionReview.updateMany({
      where: { app, userId, status: 'PENDING' },
      data: { status, decidedById, decidedAt: now },
    });
  }

  // ---- Export ------------------------------------------------------------------------------------

  async exportOf(userId: string) {
    const [verification, suspensions] = await Promise.all([
      this.prisma.adultVerification.findUnique({
        where: { userId },
        select: {
          status: true,
          sourceApp: true,
          sentAt: true,
          decidedAt: true,
          withdrawnAt: true,
          createdAt: true,
        },
      }),
      this.prisma.adultSuspension.findMany({
        where: { userId },
        orderBy: { createdAt: 'asc' },
        select: {
          category: true,
          sourceApp: true,
          reason: true,
          until: true,
          createdAt: true,
          liftedAt: true,
        },
      }),
    ]);
    return { verification, suspensions };
  }

  // ---- One-off task --------------------------------------------------------------------

  /** Verifications whose photo is still in an app's own folder (moved by the one-off task). */
  verificationsWithoutPhoto() {
    return this.prisma.adultVerification.findMany({
      where: { status: { in: ['PENDING', 'APPROVED'] }, photoKey: null, sourceApp: { not: null } },
      select: { userId: true, status: true, sourceApp: true },
    });
  }

  /** The per-app verification photos left (one column per app, dropped one release later). */
  async legacyVerificationKeys() {
    const [cruising, swipe, videochat] = await Promise.all([
      this.prisma.cruisingProfile.findMany({
        where: { verificationKey: { not: null } },
        select: { userId: true, verificationKey: true },
      }),
      this.prisma.swipeProfile.findMany({
        where: { verificationKey: { not: null } },
        select: { userId: true, verificationKey: true },
      }),
      this.prisma.videochatProfile.findMany({
        where: { verificationKey: { not: null } },
        select: { userId: true, verificationKey: true },
      }),
    ]);
    return { CRUISING: keys(cruising), SWIPE: keys(swipe), VIDEOCHAT: keys(videochat) };
  }

  /** Forgets an app's legacy verification photo of an account (its file is deleted after). */
  async clearLegacyVerificationKey(app: AdultApp, userId: string): Promise<void> {
    const data = { verificationKey: null };
    if (app === 'CRUISING')
      await this.prisma.cruisingProfile.updateMany({ where: { userId }, data });
    if (app === 'SWIPE') await this.prisma.swipeProfile.updateMany({ where: { userId }, data });
    if (app === 'VIDEOCHAT') {
      await this.prisma.videochatProfile.updateMany({ where: { userId }, data });
    }
  }

  setPhotoKey(userId: string, photoKey: string) {
    return this.prisma.adultVerification.update({ where: { userId }, data: { photoKey } });
  }
}

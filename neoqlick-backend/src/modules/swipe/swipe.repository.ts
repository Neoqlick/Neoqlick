import { Injectable } from '@nestjs/common';
import type {
  AdultApp,
  AdultVerificationStatus,
  Prisma,
  SwipeGender,
  SwipeMatch,
  SwipePhoto,
  SwipePhotoStatus,
  SwipeProfile,
  SwipeReportReason,
  SwipeReportStatus,
  SwipeTakedownStatus,
} from '../../generated/prisma/client.js';
import { isUniqueViolation } from '../../common/unique-violation.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import type { EntryData } from '../auth/account-profile.service.js';
import type {
  AdultAppStore,
  AppEntry,
  AppPersonOverview,
  Db,
  ProfileSuspension,
} from '../adult/adult-app-store.js';
import { lockPair } from '../adult/pair-lock.js';

const personSelect = { id: true, name: true, email: true } as const;

/** Not suspended at `now`: never suspended, or a timed suspension that ended. */
export function notSuspended(now: Date): Prisma.SwipeProfileWhereInput {
  return { OR: [{ suspendedAt: null }, { suspendedUntil: { lte: now } }] };
}

/** The account's verification (architecture 4.16): APPROVED shows the badge. */
type Verified = { adultVerification: { status: AdultVerificationStatus } | null };

export type MatchWithPeople = SwipeMatch & {
  userA: { id: string; swipeProfile: PartnerProfile | null } & Verified;
  userB: { id: string; swipeProfile: PartnerProfile | null } & Verified;
  messages: { text: string; senderId: string; createdAt: Date }[];
};

export interface PartnerProfile {
  nickname: string | null;
  gender: SwipeGender | null;
  interests: string[];
  bio: string | null;
}

const cardProfileSelect = {
  nickname: true,
  gender: true,
  interests: true,
  bio: true,
} as const;

const verifiedSelect = { adultVerification: { select: { status: true } } } as const;

const partnerSelect = {
  id: true,
  swipeProfile: { select: cardProfileSelect },
  ...verifiedSelect,
} as const;

/** What the deck filters on: whom they want to see, ages and country. */
export interface DeckFilter {
  seeking: SwipeGender[];
  /** Birth years allowed (inclusive); undefined: any age, also people who didn't give theirs. */
  birthYears?: { from: number; to: number };
  /** Only owners from this country. */
  country?: string;
}

/** A person to tell about something: their account's language and their Swipe switches. */
const recipientSelect = {
  id: true,
  email: true,
  locale: true,
  swipeProfile: { select: { emailAlerts: true, suspendedAt: true, suspendedUntil: true } },
} as const;

@Injectable()
export class SwipeRepository implements AdultAppStore {
  constructor(private readonly prisma: PrismaService) {}

  // ---- Profiles ----------------------------------------------------------------------------------

  findProfile(userId: string): Promise<SwipeProfile | null> {
    return this.prisma.swipeProfile.findUnique({ where: { userId } });
  }

  saveOnboarding(
    userId: string,
    termsVersion: string,
    account: EntryData,
    now: Date,
  ): Promise<SwipeProfile> {
    const { birthYear } = account;
    return this.prisma.swipeProfile.upsert({
      where: { userId },
      // A new profile starts from the account's name, gender and country.
      create: {
        userId,
        adultConfirmedAt: now,
        termsVersion,
        termsAcceptedAt: now,
        birthYear,
        nickname: account.username,
        gender: account.gender,
        country: account.country,
      },
      update: { adultConfirmedAt: now, termsVersion, termsAcceptedAt: now, birthYear },
    });
  }

  /** Who to tell about something, with their language and Swipe switches. */
  recipient(userId: string) {
    return this.prisma.user.findUnique({ where: { id: userId }, select: recipientSelect });
  }

  updateProfile(userId: string, data: Prisma.SwipeProfileUpdateInput): Promise<SwipeProfile> {
    return this.prisma.swipeProfile.update({ where: { userId }, data });
  }

  /**
   * Swipe's own suspension starts: the profile is written and the person's availability ends in
   * the same transaction (Now, 6.2.1.4). One the team hid is left as it is.
   */
  suspendProfile(userId: string, data: Prisma.SwipeProfileUpdateInput): Promise<void> {
    return this.prisma.$transaction(async (tx) => {
      // The account first, as every transaction of 6.2.1.5: its deletion takes the same rows.
      await tx.$queryRaw`SELECT id FROM users WHERE id = ${userId}::uuid FOR KEY SHARE`;
      await tx.swipeProfile.update({ where: { userId }, data });
      await tx.swipeAvailability.deleteMany({ where: { userId, hiddenAt: null } });
    });
  }

  findUser(id: string) {
    return this.prisma.user.findUnique({ where: { id }, select: personSelect });
  }

  // ---- Photos ------------------------------------------------------------------------------------

  createPhoto(data: Prisma.SwipePhotoUncheckedCreateInput): Promise<SwipePhoto> {
    return this.prisma.swipePhoto.create({ data });
  }

  findPhoto(id: string) {
    return this.prisma.swipePhoto.findUnique({
      where: { id },
      include: { owner: { select: { id: true, swipeProfile: true } } },
    });
  }

  findPhotoByRef(ref: string): Promise<SwipePhoto | null> {
    return this.prisma.swipePhoto.findUnique({ where: { ref } });
  }

  photosOf(ownerId: string): Promise<SwipePhoto[]> {
    return this.prisma.swipePhoto.findMany({ where: { ownerId }, orderBy: { createdAt: 'desc' } });
  }

  /** Photos that count towards a limit (public or album): pending or live. */
  countActivePhotos(ownerId: string, inAlbum = false): Promise<number> {
    return this.prisma.swipePhoto.count({
      where: { ownerId, inAlbum, status: { in: ['PENDING', 'LIVE'] } },
    });
  }

  /** A person's live album photos, oldest first. */
  albumOf(ownerId: string): Promise<SwipePhoto[]> {
    return this.prisma.swipePhoto.findMany({
      where: { ownerId, inAlbum: true, status: 'LIVE' },
      orderBy: { createdAt: 'asc' },
    });
  }

  /** Live album photos per person. */
  async albumCounts(ownerIds: string[]): Promise<Map<string, number>> {
    if (ownerIds.length === 0) return new Map();
    const rows = await this.prisma.swipePhoto.groupBy({
      by: ['ownerId'],
      where: { ownerId: { in: ownerIds }, inAlbum: true, status: 'LIVE' },
      _count: { _all: true },
    });
    return new Map(rows.map((row) => [row.ownerId, row._count._all]));
  }

  countPhotosSince(ownerId: string, since: Date): Promise<number> {
    return this.prisma.swipePhoto.count({ where: { ownerId, createdAt: { gte: since } } });
  }

  updatePhoto(id: string, data: Prisma.SwipePhotoUncheckedUpdateInput): Promise<SwipePhoto> {
    return this.prisma.swipePhoto.update({ where: { id }, data });
  }

  /**
   * Hides a photo only if it is still in one of `from`: one conditional update, so a photo that was
   * rejected, deleted or published in the meantime is left as it is. True when it was hidden.
   */
  async hidePhotoIf(
    id: string,
    from: SwipePhotoStatus[],
    review?: { byId: string; at: Date },
  ): Promise<boolean> {
    const { count } = await this.prisma.swipePhoto.updateMany({
      where: { id, status: { in: from } },
      data: {
        status: 'HIDDEN',
        ...(review ? { reviewedById: review.byId, reviewedAt: review.at } : {}),
      },
    });
    return count > 0;
  }

  /**
   * A person approves a photo that is PENDING or HIDDEN, once: the update only applies while it is
   * still in the status and review state they looked at. True when it was published.
   */
  async publishPhoto(
    photo: { id: string; status: SwipePhotoStatus; reviewedAt: Date | null },
    reviewedById: string,
    now: Date,
  ): Promise<boolean> {
    const { count } = await this.prisma.swipePhoto.updateMany({
      where: { id: photo.id, status: photo.status, reviewedAt: photo.reviewedAt },
      data: { status: 'LIVE', rejectReason: null, reviewedById, reviewedAt: now },
    });
    return count > 0;
  }

  /**
   * The one place a hidden photo comes back (a report dismissed, a removal request closed): only
   * when no report and no removal request about it is open, and to the status it had earned. LIVE
   * only if a person approved it before (`reviewedAt`); otherwise PENDING, back in the review
   * queue, because HIDDEN does not remember it was never reviewed (architecture 6.2). One
   * statement, so two closings at once, an approval or a deletion in between cannot slip through.
   * Returns the new status, or null when nothing changed.
   */
  async restoreHiddenPhoto(id: string): Promise<SwipePhotoStatus | null> {
    const rows = await this.prisma.$queryRaw<{ status: SwipePhotoStatus }[]>`
      UPDATE swipe_photos AS p
      SET status = CASE WHEN p.reviewed_at IS NOT NULL THEN 'LIVE' ELSE 'PENDING' END::"SwipePhotoStatus"
      WHERE p.id = ${id}::uuid
        AND p.status = 'HIDDEN'
        AND NOT EXISTS (SELECT 1 FROM swipe_reports r WHERE r.photo_id = p.id AND r.status = 'OPEN')
        AND NOT EXISTS (SELECT 1 FROM swipe_takedowns t WHERE t.photo_id = p.id AND t.status = 'OPEN')
      RETURNING p.status::text AS status`;
    return rows[0]?.status ?? null;
  }

  deletePhoto(id: string): Promise<SwipePhoto> {
    return this.prisma.swipePhoto.delete({ where: { id } });
  }

  photosByStatus(status: SwipePhotoStatus) {
    return this.prisma.swipePhoto.findMany({
      where: { status },
      // Oldest first while waiting, newest first otherwise.
      orderBy: { createdAt: status === 'PENDING' ? 'asc' : 'desc' },
      take: 200,
      include: {
        owner: {
          select: {
            ...personSelect,
            createdAt: true,
            swipeProfile: { select: { nickname: true, gender: true } },
            // The kept verification photo, to compare uploads with it (decision 113).
            adultVerification: { select: { status: true, decidedAt: true, photoKey: true } },
          },
        },
        reviewedBy: { select: { id: true, name: true } },
      },
    });
  }

  /** Every storage key still in use (photos and verification photos). */
  async storageKeys(): Promise<Set<string>> {
    const [photos, profiles] = await Promise.all([
      this.prisma.swipePhoto.findMany({ select: { storageKey: true } }),
      this.prisma.swipeProfile.findMany({
        where: { verificationKey: { not: null } },
        select: { verificationKey: true },
      }),
    ]);
    return new Set([
      ...photos.map((photo) => photo.storageKey),
      ...profiles.map((profile) => profile.verificationKey as string),
    ]);
  }

  /** The cards for `viewerId`: live photos they haven't voted on, of people they can see. */
  /**
   * Live photos for the deck: not mine, not voted, no block either way, owner not suspended and
   * within the filter. With `lovedBy`, only photos of people who loved one of mine.
   */
  deck(viewerId: string, filter: DeckFilter, now: Date, take: number, lovedBy: boolean) {
    const profile: Prisma.SwipeProfileWhereInput[] = [notSuspended(now)];
    if (filter.seeking.length > 0) profile.push({ gender: { in: filter.seeking } });
    if (filter.birthYears) {
      profile.push({ birthYear: { gte: filter.birthYears.from, lte: filter.birthYears.to } });
    }
    if (filter.country) profile.push({ country: filter.country });
    return this.prisma.swipePhoto.findMany({
      where: {
        status: 'LIVE',
        inAlbum: false,
        ownerId: { not: viewerId },
        votes: { none: { voterId: viewerId } },
        owner: {
          swipeBlocksMade: { none: { blockedId: viewerId } },
          swipeBlocksGot: { none: { blockerId: viewerId } },
          swipeProfile: { is: { AND: profile } },
          ...(lovedBy ? { swipeVotes: { some: { ownerId: viewerId, superLike: true } } } : {}),
        },
      },
      orderBy: { createdAt: 'desc' },
      take,
      include: {
        owner: { select: { swipeProfile: { select: cardProfileSelect }, ...verifiedSelect } },
      },
    });
  }

  /** Whether either blocked the other; inside a transaction when `db` is given. */
  async isBlockedEitherWay(a: string, b: string, db: Pick<Db, 'swipeBlock'> = this.prisma) {
    const count = await db.swipeBlock.count({
      where: {
        OR: [
          { blockerId: a, blockedId: b },
          { blockerId: b, blockedId: a },
        ],
      },
    });
    return count > 0;
  }

  // ---- Votes and matches -------------------------------------------------------------------------

  /** Records a vote once; returns false when this person had already voted on the photo. */
  async vote(
    voterId: string,
    photo: SwipePhoto,
    like: boolean,
    superLike = false,
    now = new Date(),
  ): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.swipeVote.findUnique({
        where: { voterId_photoId: { voterId, photoId: photo.id } },
      });
      if (existing) return false;
      await tx.swipeVote.create({
        data: {
          voterId,
          photoId: photo.id,
          ownerId: photo.ownerId,
          like,
          superLike: like && superLike,
          createdAt: now,
        },
      });
      if (like) {
        await tx.swipePhoto.update({ where: { id: photo.id }, data: { likes: { increment: 1 } } });
      }
      return true;
    });
  }

  /** What happened to a person's photos in [from, to): views (any vote), likes, loves, matches. */
  async activityBetween(
    userId: string,
    from: Date,
    to: Date,
  ): Promise<{ views: number; likes: number; loves: number; matches: number }> {
    const createdAt = { gte: from, lt: to };
    const [views, likes, loves, matches] = await this.prisma.$transaction([
      this.prisma.swipeVote.count({ where: { ownerId: userId, createdAt } }),
      this.prisma.swipeVote.count({ where: { ownerId: userId, like: true, createdAt } }),
      this.prisma.swipeVote.count({ where: { ownerId: userId, superLike: true, createdAt } }),
      this.prisma.swipeMatch.count({
        where: { OR: [{ userAId: userId }, { userBId: userId }], createdAt },
      }),
    ]);
    return { views, likes, loves, matches };
  }

  countSuperLikesSince(voterId: string, since: Date): Promise<number> {
    return this.prisma.swipeVote.count({
      where: { voterId, superLike: true, createdAt: { gte: since } },
    });
  }

  lastVote(voterId: string) {
    return this.prisma.swipeVote.findFirst({
      where: { voterId },
      orderBy: { createdAt: 'desc' },
      include: {
        photo: {
          include: { owner: { select: partnerSelect } },
        },
      },
    });
  }

  /** Removes a vote (and its like from the photo's count). */
  async undoVote(voterId: string, photoId: string, like: boolean): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.swipeVote.deleteMany({ where: { voterId, photoId } });
      if (count > 0 && like) {
        await tx.swipePhoto.update({ where: { id: photoId }, data: { likes: { decrement: 1 } } });
      }
    });
  }

  hasMatch(a: string, b: string): Promise<boolean> {
    const [userAId, userBId] = a < b ? [a, b] : [b, a];
    return this.prisma.swipeMatch.count({ where: { userAId, userBId } }).then((count) => count > 0);
  }

  lovesSomePhotoOf(voterId: string, ownerId: string): Promise<boolean> {
    return this.prisma.swipeVote
      .count({ where: { voterId, ownerId, superLike: true } })
      .then((count) => count > 0);
  }

  hasLikedSomePhotoOf(voterId: string, ownerId: string): Promise<boolean> {
    return this.prisma.swipeVote
      .count({ where: { voterId, ownerId, like: true } })
      .then((count) => count > 0);
  }

  /**
   * Creates the match of two people; returns null when they already had one or one blocked the
   * other. It excludes a block of the same two (the pair's lock, architecture 7) and re-reads the
   * block inside, so a match never outlives a block, in any order of events.
   */
  async createMatch(a: string, b: string): Promise<SwipeMatch | null> {
    const [userAId, userBId] = a < b ? [a, b] : [b, a];
    try {
      return await this.prisma.$transaction(async (tx) => {
        await lockPair(tx, a, b);
        if (await this.isBlockedEitherWay(a, b, tx)) return null;
        const existing = await tx.swipeMatch.findUnique({
          where: { userAId_userBId: { userAId, userBId } },
        });
        if (existing) return null;
        return tx.swipeMatch.create({ data: { userAId, userBId } });
      });
    } catch (error) {
      // Only the unique violation (the same match made at the same moment) is not an error.
      if (isUniqueViolation(error)) return null;
      throw error;
    }
  }

  /** The people who blocked `userId` or whom they blocked (the matches with them are unusable). */
  async blockedPeople(userId: string): Promise<Set<string>> {
    const rows = await this.prisma.swipeBlock.findMany({
      where: { OR: [{ blockerId: userId }, { blockedId: userId }] },
      select: { blockerId: true, blockedId: true },
    });
    return new Set(rows.map((row) => (row.blockerId === userId ? row.blockedId : row.blockerId)));
  }

  matchesOf(userId: string): Promise<MatchWithPeople[]> {
    return this.prisma.swipeMatch.findMany({
      where: { OR: [{ userAId: userId }, { userBId: userId }] },
      orderBy: [{ lastMessageAt: { sort: 'desc', nulls: 'last' } }, { createdAt: 'desc' }],
      take: 200,
      include: {
        userA: { select: partnerSelect },
        userB: { select: partnerSelect },
        messages: {
          orderBy: { createdAt: 'desc' },
          take: 1,
          select: { text: true, senderId: true, createdAt: true },
        },
      },
    });
  }

  findMatch(id: string): Promise<SwipeMatch | null> {
    return this.prisma.swipeMatch.findUnique({ where: { id } });
  }

  /** Ends a match under the pair's lock, so a message sent meanwhile is a 404, not a FK error. */
  async deleteMatch(match: SwipeMatch): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await lockPair(tx, match.userAId, match.userBId);
      await tx.swipeMatch.deleteMany({ where: { id: match.id } });
    });
  }

  /** Messages from `senderId` in a match after `since` (unread ones). */
  countMessagesFrom(matchId: string, senderId: string, since: Date | null): Promise<number> {
    return this.prisma.swipeMessage.count({
      where: { matchId, senderId, ...(since ? { createdAt: { gt: since } } : {}) },
    });
  }

  /** The last 100 messages, or those after `after`, oldest first. */
  async messages(matchId: string, after: Date | undefined) {
    if (after) {
      return this.prisma.swipeMessage.findMany({
        where: { matchId, createdAt: { gt: after } },
        orderBy: { createdAt: 'asc' },
        take: 100,
      });
    }
    const last = await this.prisma.swipeMessage.findMany({
      where: { matchId },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
    return last.toReversed();
  }

  lastMessages(matchId: string, take: number) {
    return this.prisma.swipeMessage
      .findMany({ where: { matchId }, orderBy: { createdAt: 'desc' }, take })
      .then((items) => items.toReversed());
  }

  /**
   * Adds a message; null when the match is gone or one of the two blocked the other, checked under
   * the pair's lock so a message never lands after a block (architecture 7).
   */
  async addMessage(match: SwipeMatch, senderId: string, text: string, now: Date) {
    const readField = match.userAId === senderId ? { readAAt: now } : { readBAt: now };
    return this.prisma.$transaction(async (tx) => {
      await lockPair(tx, match.userAId, match.userBId);
      if (await this.isBlockedEitherWay(match.userAId, match.userBId, tx)) return null;
      const alive = await tx.swipeMatch.count({ where: { id: match.id } });
      if (alive === 0) return null;
      const message = await tx.swipeMessage.create({
        data: { matchId: match.id, senderId, text, createdAt: now },
      });
      await tx.swipeMatch.update({
        where: { id: match.id },
        data: { lastMessageAt: now, ...readField },
      });
      return message;
    });
  }

  /** Messages each person has sent in a match. */
  async messageCounts(matchId: string): Promise<Map<string, number>> {
    const rows = await this.prisma.swipeMessage.groupBy({
      by: ['senderId'],
      where: { matchId },
      _count: { _all: true },
    });
    return new Map(rows.map((row) => [row.senderId, row._count._all]));
  }

  /** Matches whose last message is between `from` and `to` old, with that message's sender. */
  recentlyActiveMatches(from: Date, to: Date) {
    return this.prisma.swipeMatch.findMany({
      where: { lastMessageAt: { gte: from, lte: to } },
      take: 500,
      include: {
        messages: { orderBy: { createdAt: 'desc' }, take: 1, select: { senderId: true } },
      },
    });
  }

  markNotified(match: SwipeMatch, userId: string, now: Date): Promise<SwipeMatch> {
    return this.prisma.swipeMatch.update({
      where: { id: match.id },
      data: match.userAId === userId ? { notifiedAAt: now } : { notifiedBAt: now },
    });
  }

  markRead(match: SwipeMatch, userId: string, now: Date): Promise<SwipeMatch> {
    return this.prisma.swipeMatch.update({
      where: { id: match.id },
      data: match.userAId === userId ? { readAAt: now } : { readBAt: now },
    });
  }

  // ---- The shared safety's view of Swipe (AdultAppStore, architecture 4.16) -----------------------

  readonly app = 'SWIPE' as const;

  /** A block (shared in the three 18+ apps), which also ends any match between them. */
  async applyBlock(db: Db, blockerId: string, blockedId: string, sourceApp: AdultApp) {
    await db.swipeBlock.upsert({
      where: { blockerId_blockedId: { blockerId, blockedId } },
      create: { blockerId, blockedId, sourceApp },
      update: {},
    });
    await this.clearBetween(db, blockerId, blockedId);
  }

  /** The match between two people goes, with its chat. */
  async clearBetween(db: Db, a: string, b: string): Promise<void> {
    const [userAId, userBId] = a < b ? [a, b] : [b, a];
    await db.swipeMatch.deleteMany({ where: { userAId, userBId } });
  }

  async removeBlock(db: Db, blockerId: string, blockedId: string): Promise<boolean> {
    const { count } = await db.swipeBlock.deleteMany({ where: { blockerId, blockedId } });
    return count > 0;
  }

  suspensionState(db: Db, userId: string) {
    return db.swipeProfile.findUnique({
      where: { userId },
      select: { suspendedAt: true, suspendedUntil: true },
    });
  }

  async setSuspension(db: Db, userId: string, suspension: ProfileSuspension): Promise<void> {
    await db.swipeProfile.update({
      where: { userId },
      data: {
        suspendedAt: suspension.at,
        suspendedUntil: suspension.until,
        suspensionReason: suspension.reason,
        suspensionCategory: suspension.category,
      },
    });
    // A suspension, shared or Swipe's, ends the availability with it, in the same transaction;
    // lifting it restores nothing. One the team hid is left as it is (6.2.1.4).
    await db.swipeAvailability.deleteMany({ where: { userId, hiddenAt: null } });
  }

  async clearSuspensionAt(db: Db, userId: string, at: Date): Promise<void> {
    await db.swipeProfile.updateMany({
      where: { userId, suspendedAt: at },
      data: {
        suspendedAt: null,
        suspendedUntil: null,
        suspensionReason: null,
        suspensionCategory: null,
      },
    });
  }

  /** Swipe's name is the account's username (the profile's nickname mirrors it). */
  async entryOf(userId: string): Promise<AppEntry | null> {
    const profile = await this.prisma.swipeProfile.findUnique({
      where: { userId },
      select: { termsVersion: true, suspendedAt: true, suspendedUntil: true, nickname: true },
    });
    return profile
      ? {
          termsVersion: profile.termsVersion,
          suspendedAt: profile.suspendedAt,
          suspendedUntil: profile.suspendedUntil,
          name: profile.nickname,
        }
      : null;
  }

  async namesOf(userIds: string[]): Promise<Map<string, string>> {
    if (userIds.length === 0) return new Map();
    const rows = await this.prisma.swipeProfile.findMany({
      where: { userId: { in: userIds }, nickname: { not: null } },
      select: { userId: true, nickname: true },
    });
    return new Map(rows.map((row) => [row.userId, row.nickname as string]));
  }

  async overviewOf(userId: string): Promise<AppPersonOverview> {
    const [profile, received, reportsMade] = await Promise.all([
      this.prisma.swipeProfile.findUnique({
        where: { userId },
        select: {
          createdAt: true,
          nickname: true,
          suspendedAt: true,
          suspendedUntil: true,
          suspensionReason: true,
          suspensionCategory: true,
        },
      }),
      this.prisma.swipeReport.groupBy({
        by: ['status', 'reason'],
        where: { reportedId: userId },
        _count: { _all: true },
      }),
      this.prisma.swipeReport.count({ where: { reporterId: userId } }),
    ]);
    return {
      enteredAt: profile?.createdAt ?? null,
      name: profile?.nickname ?? null,
      reportsReceived: received.map((row) => ({
        status: row.status,
        reason: row.reason,
        count: row._count._all,
      })),
      reportsMade,
      suspension: profile?.suspendedAt
        ? {
            since: profile.suspendedAt,
            until: profile.suspendedUntil,
            reason: profile.suspensionReason,
            category: profile.suspensionCategory,
          }
        : null,
    };
  }

  async reportCountsOf(userIds: string[]) {
    const counts = new Map<string, { open: number; total: number }>();
    if (userIds.length === 0) return counts;
    const rows = await this.prisma.swipeReport.groupBy({
      by: ['reportedId', 'status'],
      where: { reportedId: { in: userIds } },
      _count: { _all: true },
    });
    for (const row of rows) {
      const entry = counts.get(row.reportedId) ?? { open: 0, total: 0 };
      entry.total += row._count._all;
      if (row.status === 'OPEN') entry.open += row._count._all;
      counts.set(row.reportedId, entry);
    }
    return counts;
  }

  blocksMadeBy(userId: string) {
    return this.prisma.swipeBlock.findMany({
      where: { blockerId: userId },
      orderBy: { createdAt: 'desc' },
      select: { blockedId: true, sourceApp: true, createdAt: true },
    });
  }

  async blockersOf(userId: string): Promise<string[]> {
    const rows = await this.prisma.swipeBlock.findMany({
      where: { blockedId: userId },
      select: { blockerId: true },
    });
    return rows.map((row) => row.blockerId);
  }

  async digestCounts(): Promise<Array<[string, number]>> {
    const overview = await this.overview(new Date());
    return [
      ['Photos', overview.pendingPhotos],
      ['Reports', overview.openReports],
      ['Removal requests', overview.openTakedowns],
    ];
  }

  /** The first live photo of each person, for the matches list. */
  async firstLivePhotos(ownerIds: string[]): Promise<Map<string, string>> {
    if (ownerIds.length === 0) return new Map();
    const photos = await this.prisma.swipePhoto.findMany({
      where: { ownerId: { in: ownerIds }, status: 'LIVE', inAlbum: false },
      orderBy: { createdAt: 'asc' },
      select: { id: true, ownerId: true },
    });
    const first = new Map<string, string>();
    for (const photo of photos) if (!first.has(photo.ownerId)) first.set(photo.ownerId, photo.id);
    return first;
  }

  // ---- Reports, removal requests, blocked images --------------------------------------------------

  countReportsSince(reporterId: string, since: Date): Promise<number> {
    return this.prisma.swipeReport.count({ where: { reporterId, createdAt: { gte: since } } });
  }

  createReport(data: Prisma.SwipeReportUncheckedCreateInput) {
    return this.prisma.swipeReport.create({ data });
  }

  findReport(id: string) {
    return this.prisma.swipeReport.findUnique({ where: { id }, include: { photo: true } });
  }

  reports(status: SwipeReportStatus) {
    return this.prisma.swipeReport.findMany({
      where: { status },
      orderBy: { createdAt: status === 'OPEN' ? 'asc' : 'desc' },
      take: 200,
      include: {
        reporter: { select: { ...personSelect, swipeProfile: { select: { nickname: true } } } },
        reported: { select: { ...personSelect, swipeProfile: true } },
        reviewedBy: { select: { id: true, name: true } },
        photo: { select: { id: true, ref: true, status: true } },
      },
    });
  }

  /** Reports against each person, by status. */
  async reportCounts(reportedIds: string[]): Promise<Map<string, number>> {
    if (reportedIds.length === 0) return new Map();
    const rows = await this.prisma.swipeReport.groupBy({
      by: ['reportedId'],
      where: { reportedId: { in: reportedIds } },
      _count: { _all: true },
    });
    return new Map(rows.map((row) => [row.reportedId, row._count._all]));
  }

  closeReport(id: string, status: SwipeReportStatus, reviewedById: string, now: Date) {
    return this.prisma.swipeReport.update({
      where: { id },
      data: { status, reviewedById, reviewedAt: now },
    });
  }

  createTakedown(data: Prisma.SwipeTakedownUncheckedCreateInput) {
    return this.prisma.swipeTakedown.create({ data });
  }

  findTakedown(id: string) {
    return this.prisma.swipeTakedown.findUnique({ where: { id }, include: { photo: true } });
  }

  takedowns(status: SwipeTakedownStatus) {
    return this.prisma.swipeTakedown.findMany({
      where: { status },
      orderBy: { createdAt: status === 'OPEN' ? 'asc' : 'desc' },
      take: 200,
      include: {
        photo: {
          select: {
            id: true,
            ref: true,
            status: true,
            owner: { select: { ...personSelect, swipeProfile: { select: { nickname: true } } } },
          },
        },
        reviewedBy: { select: { id: true, name: true } },
      },
    });
  }

  closeTakedown(
    id: string,
    status: SwipeTakedownStatus,
    response: string | null,
    reviewedById: string,
    now: Date,
  ) {
    return this.prisma.swipeTakedown.update({
      where: { id },
      data: { status, response, reviewedById, reviewedAt: now },
    });
  }

  async blockedHashes(): Promise<string[]> {
    const rows = await this.prisma.swipeBlockedHash.findMany({ select: { hash: true } });
    return rows.map((row) => row.hash);
  }

  async blockHash(hash: string, reason: SwipeReportReason): Promise<void> {
    await this.prisma.swipeBlockedHash.upsert({
      where: { hash },
      create: { hash, reason },
      update: {},
    });
  }

  // ---- Admin -------------------------------------------------------------------------------------

  suspendedProfiles(now: Date) {
    return this.prisma.swipeProfile.findMany({
      where: {
        suspendedAt: { not: null },
        OR: [{ suspendedUntil: null }, { suspendedUntil: { gt: now } }],
      },
      orderBy: { suspendedAt: 'desc' },
      take: 200,
      include: { user: { select: personSelect } },
    });
  }

  // ---- Watermarks and notifications --------------------------------------------------------------

  /** Photos still stored without the burnt-in watermark (rejected ones have no file). */
  photosToWatermark(take: number) {
    return this.prisma.swipePhoto.findMany({
      where: { watermarked: false, status: { not: 'REJECTED' } },
      take,
      include: { owner: { select: { swipeProfile: { select: { nickname: true } } } } },
    });
  }

  /** When the newest thing waiting for the team arrived (null: nothing waiting). */
  async newestPendingAt(): Promise<Date | null> {
    const [photo, report, takedown] = await Promise.all([
      this.prisma.swipePhoto.findFirst({
        where: { status: 'PENDING' },
        orderBy: { createdAt: 'desc' },
        select: { createdAt: true },
      }),
      this.prisma.swipeReport.findFirst({
        where: { status: 'OPEN' },
        orderBy: { createdAt: 'desc' },
        select: { createdAt: true },
      }),
      this.prisma.swipeTakedown.findFirst({
        where: { status: 'OPEN' },
        orderBy: { createdAt: 'desc' },
        select: { createdAt: true },
      }),
    ]);
    const times = [photo?.createdAt, report?.createdAt, takedown?.createdAt].filter(
      (time): time is Date => !!time,
    );
    return times.length ? new Date(Math.max(...times.map((time) => time.getTime()))) : null;
  }

  async savePushSubscription(
    userId: string,
    data: { endpoint: string; p256dh: string; auth: string; locale: string },
  ): Promise<void> {
    await this.prisma.swipePushSubscription.upsert({
      where: { endpoint: data.endpoint },
      create: { userId, ...data },
      update: { userId, p256dh: data.p256dh, auth: data.auth, locale: data.locale },
    });
    // At most 10 browsers per account: the oldest go.
    const extra = await this.prisma.swipePushSubscription.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
      skip: 10,
      select: { id: true },
    });
    if (extra.length > 0) {
      await this.prisma.swipePushSubscription.deleteMany({
        where: { id: { in: extra.map((row) => row.id) } },
      });
    }
  }

  async deletePushSubscription(endpoint: string, userId?: string): Promise<void> {
    await this.prisma.swipePushSubscription.deleteMany({
      where: userId ? { endpoint, userId } : { endpoint },
    });
  }

  pushSubscriptionsOf(userId: string) {
    return this.prisma.swipePushSubscription.findMany({ where: { userId } });
  }

  async overview(now: Date) {
    const [
      members,
      uploaders,
      pendingVerifications,
      pendingPhotos,
      livePhotos,
      openReports,
      openTakedowns,
      matches,
    ] = await Promise.all([
      this.prisma.swipeProfile.count(),
      // The account's verification (architecture 4.16): Swipe members who may upload…
      this.prisma.swipeProfile.count({
        where: { user: { adultVerification: { is: { status: 'APPROVED' } } } },
      }),
      // …and the one queue of the 18+ apps.
      this.prisma.adultVerification.count({ where: { status: 'PENDING' } }),
      this.prisma.swipePhoto.count({ where: { status: 'PENDING' } }),
      this.prisma.swipePhoto.count({ where: { status: 'LIVE' } }),
      this.prisma.swipeReport.count({ where: { status: 'OPEN' } }),
      this.prisma.swipeTakedown.count({ where: { status: 'OPEN' } }),
      this.prisma.swipeMatch.count(),
    ]);
    const suspended = await this.prisma.swipeProfile.count({
      where: {
        suspendedAt: { not: null },
        OR: [{ suspendedUntil: null }, { suspendedUntil: { gt: now } }],
      },
    });
    return {
      members,
      uploaders,
      pendingVerifications,
      pendingPhotos,
      livePhotos,
      openReports,
      openTakedowns,
      matches,
      suspended,
    };
  }
}

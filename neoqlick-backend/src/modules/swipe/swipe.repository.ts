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
import { lockAccounts, lockPair } from '../adult/pair-lock.js';
import { isSuspended } from './swipe-allowed.js';
import {
  countsAsVote,
  countsAsVoteRow,
  type CastVote,
  type PersonCard,
  type UndoVote,
  type VoteDone,
} from './swipe-vote.rules.js';
import { CARD_PHOTOS, PASS_RETURNS_MS, SWIPE_TERMS_VERSION } from './swipe.schemas.js';

const DAY_MS = 24 * 60 * 60 * 1000;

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

  /**
   * The people for the deck, newest live public photo first (grouped, so a person with many photos
   * is one row; the tie goes by id): not me, no vote of mine that counts, nobody who reported me,
   * no block either way, no match, an active account, not suspended,
   * and within the filter. With `lovedBy`, only people who gave me a love.
   */
  async deckPeople(
    viewerId: string,
    filter: DeckFilter,
    now: Date,
    take: number,
    lovedBy: boolean,
  ): Promise<string[]> {
    // The owner's terms are not asked: a new version must not empty the deck.
    const profile: Prisma.SwipeProfileWhereInput[] = [notSuspended(now)];
    if (filter.seeking.length > 0) profile.push({ gender: { in: filter.seeking } });
    if (filter.birthYears) {
      profile.push({ birthYear: { gte: filter.birthYears.from, lte: filter.birthYears.to } });
    }
    if (filter.country) profile.push({ country: filter.country });
    const rows = await this.prisma.swipePhoto.groupBy({
      by: ['ownerId'],
      where: {
        status: 'LIVE',
        inAlbum: false,
        ownerId: { not: viewerId },
        owner: {
          isActive: true,
          swipePersonVotesGot: { none: { voterId: viewerId, ...countsAsVote(now) } },
          AND: [
            // Nobody who reported me: its disappearing would look like an undo or a suspension.
            { swipePersonVotesMade: { none: { ownerId: viewerId, reportedAt: { not: null } } } },
            ...(lovedBy
              ? [{ swipePersonVotesMade: { some: { ownerId: viewerId, superLike: true } } }]
              : []),
          ],
          swipeBlocksMade: { none: { blockedId: viewerId } },
          swipeBlocksGot: { none: { blockerId: viewerId } },
          swipeMatchesA: { none: { userBId: viewerId } },
          swipeMatchesB: { none: { userAId: viewerId } },
          swipeProfile: { is: { AND: profile } },
        },
      },
      _max: { createdAt: true },
      orderBy: [{ _max: { createdAt: 'desc' } }, { ownerId: 'asc' }],
      take,
    });
    return rows.map((row) => row.ownerId);
  }

  /** The cards of these people, in this order: their live public photos (newest first, at most 10). */
  async cardsOf(ownerIds: string[]): Promise<PersonCard[]> {
    if (ownerIds.length === 0) return [];
    const [photos, owners] = await Promise.all([
      this.prisma.swipePhoto.findMany({
        where: { ownerId: { in: ownerIds }, status: 'LIVE', inAlbum: false },
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
        select: { id: true, ref: true, width: true, height: true, ownerId: true },
      }),
      this.prisma.user.findMany({
        where: { id: { in: ownerIds } },
        select: { id: true, swipeProfile: { select: cardProfileSelect }, ...verifiedSelect },
      }),
    ]);
    const byOwner = new Map<string, PersonCard['photos']>();
    for (const { ownerId, ...photo } of photos) {
      const list = byOwner.get(ownerId) ?? [];
      if (list.length < CARD_PHOTOS) list.push(photo);
      byOwner.set(ownerId, list);
    }
    const cards: PersonCard[] = [];
    for (const id of ownerIds) {
      const owner = owners.find((candidate) => candidate.id === id);
      const list = byOwner.get(id);
      if (owner && list?.length) cards.push({ ...owner, photos: list });
    }
    return cards;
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

  /**
   * One vote, in one transaction, in the order of architecture 6.2.1.5: the pair's lock, the two
   * accounts (`FOR KEY SHARE`), the voter's profile (`FOR UPDATE`, for a love: the daily limit is
   * counted under it), then the rows. Everything it decides on is read again inside: the blocks, the
   * owner's standing, the photo, the match, the existing vote (before the limit, so a repeat with
   * no loves left is `recorded: false` and never a refusal) and the other person's like. The match
   * is made in the same transaction. Nothing it refuses has written anything.
   */
  castVote(input: {
    voterId: string;
    photoId: string;
    like: boolean;
    love: boolean;
    now: Date;
    lovesPerDay: number;
  }): Promise<CastVote> {
    const { voterId, like, love, now } = input;
    return this.prisma.$transaction(async (tx): Promise<CastVote> => {
      // The owner is the photo's: read before the locks, and the photo again under them.
      const found = await tx.swipePhoto.findUnique({
        where: { id: input.photoId },
        select: { ownerId: true },
      });
      if (!found || found.ownerId === voterId) return { kind: 'gone' };
      const ownerId = found.ownerId;
      await lockPair(tx, voterId, ownerId);
      if (!(await lockAccounts(tx, voterId, ownerId))) return { kind: 'gone' };
      if (love) {
        await tx.$queryRaw`SELECT 1 FROM swipe_profiles WHERE user_id = ${voterId}::uuid FOR UPDATE`;
      }
      const voter = await tx.swipeProfile.findUnique({ where: { userId: voterId } });
      if (!voter || voter.termsVersion !== SWIPE_TERMS_VERSION || isSuspended(voter, now)) {
        return { kind: 'not-allowed', profile: voter };
      }
      if (await this.isBlockedEitherWay(voterId, ownerId, tx)) return { kind: 'gone' };
      const other = await tx.swipePersonVote.findUnique({
        where: { voterId_ownerId: { voterId: ownerId, ownerId: voterId } },
      });
      // They reported me: exactly as if they were gone, so that nothing tells me (architecture 6.2).
      if (other?.reportedAt) return { kind: 'gone' };
      const owner = await tx.swipeProfile.findUnique({ where: { userId: ownerId } });
      const active = await tx.user.findUnique({
        where: { id: ownerId },
        select: { isActive: true },
      });
      if (!active?.isActive || !owner || isSuspended(owner, now)) return { kind: 'gone' };
      // Any live public photo of the person addresses them; one that was moved or removed does not.
      const photo = await tx.swipePhoto.findUnique({ where: { id: input.photoId } });
      if (!photo || photo.ownerId !== ownerId || photo.status !== 'LIVE' || photo.inAlbum) {
        return { kind: 'gone' };
      }
      const [userAId, userBId] = voterId < ownerId ? [voterId, ownerId] : [ownerId, voterId];
      if ((await tx.swipeMatch.count({ where: { userAId, userBId } })) > 0) return { kind: 'gone' };

      const done = (recorded: boolean, extra: Partial<VoteDone> = {}): CastVote => ({
        kind: 'done',
        recorded,
        match: null,
        ownerId,
        ownerNickname: owner.nickname,
        tellOwner: false,
        ...extra,
      });
      const existing = await tx.swipePersonVote.findUnique({
        where: { voterId_ownerId: { voterId, ownerId } },
      });
      if (existing && countsAsVoteRow(existing, now)) return done(false);
      if (
        love &&
        like &&
        (await tx.swipePersonVote.count({
          where: { voterId, superLike: true, createdAt: { gt: new Date(now.getTime() - DAY_MS) } },
        })) >= input.lovesPerDay
      ) {
        return { kind: 'limit' };
      }
      const data = {
        like,
        superLike: like && love,
        returnsAt: like ? null : new Date(now.getTime() + PASS_RETURNS_MS),
        createdAt: now,
      };
      if (existing) {
        // A pass that came back: the new vote replaces it, once.
        const { count } = await tx.swipePersonVote.updateMany({
          where: {
            voterId,
            ownerId,
            like: false,
            reportedAt: null,
            matchedAt: null,
            returnsAt: { lte: now },
          },
          data,
        });
        if (count === 0) return done(false);
      } else {
        const { count } = await tx.swipePersonVote.createMany({
          data: [{ voterId, ownerId, ...data }],
          skipDuplicates: true,
        });
        if (count === 0) return done(false);
      }
      if (!like) return done(true);
      // Liked back (neither reported the other: both were checked above).
      if (other?.like === true) {
        const match = await this.insertMatch(tx, voterId, ownerId, now);
        return done(true, { match });
      }
      return done(true, { tellOwner: love });
    });
  }

  /**
   * The match of two people and `matchedAt` on both directions (rows made if missing, synthetic: no
   * real vote, left out of the numbers). Inside the pair's lock; `matchedAt` is never undone.
   */
  private async insertMatch(tx: Db, a: string, b: string, now: Date): Promise<SwipeMatch> {
    const [userAId, userBId] = a < b ? [a, b] : [b, a];
    const match = await tx.swipeMatch.create({ data: { userAId, userBId, createdAt: now } });
    for (const [voterId, ownerId] of [
      [a, b],
      [b, a],
    ] as const) {
      await tx.swipePersonVote.upsert({
        where: { voterId_ownerId: { voterId, ownerId } },
        create: { voterId, ownerId, like: false, synthetic: true, matchedAt: now, createdAt: now },
        update: { matchedAt: now },
      });
    }
    return match;
  }

  /** What happened to a person in [from, to): people who voted on them (any vote), likes, loves, matches. */
  async activityBetween(
    userId: string,
    from: Date,
    to: Date,
  ): Promise<{ views: number; likes: number; loves: number; matches: number }> {
    // Rows made only for a report or a match are no vote.
    const createdAt = { gte: from, lt: to };
    const real = { ownerId: userId, synthetic: false, createdAt };
    const [views, likes, loves, matches] = await this.prisma.$transaction([
      this.prisma.swipePersonVote.count({ where: real }),
      this.prisma.swipePersonVote.count({ where: { ...real, like: true } }),
      this.prisma.swipePersonVote.count({ where: { ...real, superLike: true } }),
      this.prisma.swipeMatch.count({
        where: { OR: [{ userAId: userId }, { userBId: userId }], createdAt },
      }),
    ]);
    return { views, likes, loves, matches };
  }

  /** Loves given since `since`: to people, not to photos. */
  countSuperLikesSince(voterId: string, since: Date): Promise<number> {
    return this.prisma.swipePersonVote.count({
      where: { voterId, superLike: true, createdAt: { gt: since } },
    });
  }

  /** My last real vote: never a row made for a report or a match. */
  lastRealVote(voterId: string) {
    return this.prisma.swipePersonVote.findFirst({
      where: { voterId, synthetic: false },
      orderBy: [{ createdAt: 'desc' }, { ownerId: 'asc' }],
    });
  }

  /**
   * Takes back my last real vote, in one transaction in the same order as `castVote`, if it is still
   * the one the caller saw (`seen`). The row is read again under the locks: a report keeps it
   * (404), a match, ended or not, too (409); a gone, blocked, suspended or photoless person, or one
   * past the window, is 404.
   */
  undoVote(
    voterId: string,
    seen: { ownerId: string; createdAt: Date },
    now: Date,
    windowMs: number,
  ): Promise<UndoVote> {
    const { ownerId } = seen;
    return this.prisma.$transaction(async (tx): Promise<UndoVote> => {
      await lockPair(tx, voterId, ownerId);
      if (!(await lockAccounts(tx, voterId, ownerId))) return { kind: 'gone' };
      const last = await tx.swipePersonVote.findFirst({
        where: { voterId, synthetic: false },
        orderBy: [{ createdAt: 'desc' }, { ownerId: 'asc' }],
      });
      if (
        !last ||
        last.ownerId !== ownerId ||
        last.createdAt.getTime() !== seen.createdAt.getTime()
      ) {
        return { kind: 'changed' };
      }
      if (last.reportedAt) return { kind: 'gone' };
      const [userAId, userBId] = voterId < ownerId ? [voterId, ownerId] : [ownerId, voterId];
      if (last.matchedAt || (await tx.swipeMatch.count({ where: { userAId, userBId } })) > 0) {
        return { kind: 'matched' };
      }
      if (now.getTime() - last.createdAt.getTime() > windowMs) return { kind: 'gone' };
      if (await this.isBlockedEitherWay(voterId, ownerId, tx)) return { kind: 'gone' };
      // They reported me: their card does not come back, as if they were gone.
      const reported = await tx.swipePersonVote.count({
        where: { voterId: ownerId, ownerId: voterId, reportedAt: { not: null } },
      });
      if (reported > 0) return { kind: 'gone' };
      const owner = await tx.swipeProfile.findUnique({ where: { userId: ownerId } });
      const active = await tx.user.findUnique({
        where: { id: ownerId },
        select: { isActive: true },
      });
      const photos = await tx.swipePhoto.count({
        where: { ownerId, status: 'LIVE', inAlbum: false },
      });
      if (!active?.isActive || !owner || isSuspended(owner, now) || photos === 0) {
        return { kind: 'gone' };
      }
      const { count } = await tx.swipePersonVote.deleteMany({
        where: { voterId, ownerId, synthetic: false, reportedAt: null, matchedAt: null },
      });
      return count > 0 ? { kind: 'done' } : { kind: 'gone' };
    });
  }

  /** `reporterId` reported `viewerId` from a card and they have no living match. */
  async isHiddenByReport(reporterId: string, viewerId: string): Promise<boolean> {
    const reported = await this.prisma.swipePersonVote.count({
      where: { voterId: reporterId, ownerId: viewerId, reportedAt: { not: null } },
    });
    return reported > 0 && !(await this.hasMatch(reporterId, viewerId));
  }

  hasMatch(a: string, b: string): Promise<boolean> {
    const [userAId, userBId] = a < b ? [a, b] : [b, a];
    return this.prisma.swipeMatch.count({ where: { userAId, userBId } }).then((count) => count > 0);
  }

  /** Whether `giverId` gave `receiverId` a love. */
  lovesPerson(giverId: string, receiverId: string): Promise<boolean> {
    return this.prisma.swipePersonVote
      .count({ where: { voterId: giverId, ownerId: receiverId, superLike: true } })
      .then((count) => count > 0);
  }

  /**
   * Creates the match of two people; returns null when they already had one, one blocked the other
   * or one of the accounts is gone. The pair's lock, then the accounts, and the block is read again
   * inside, so a match never outlives a block, in any order of events. It does not look at
   * `matchedAt`: the swipe vote does (an ended match is not made again by a vote), a later Now may.
   */
  async createMatch(a: string, b: string, now = new Date()): Promise<SwipeMatch | null> {
    const [userAId, userBId] = a < b ? [a, b] : [b, a];
    try {
      return await this.prisma.$transaction(async (tx) => {
        await lockPair(tx, a, b);
        if (!(await lockAccounts(tx, a, b))) return null;
        if (await this.isBlockedEitherWay(a, b, tx)) return null;
        const existing = await tx.swipeMatch.findUnique({
          where: { userAId_userBId: { userAId, userBId } },
        });
        if (existing) return null;
        return this.insertMatch(tx, a, b, now);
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

  /**
   * The report of a card, in one transaction in the order of `castVote`: the report and, on the
   * pair's row, `reportedAt` (a row made for it if there is none: a pass that counts, no vote).
   * Nothing else of the row moves, so the reported person's numbers, "loves you" and the love limit
   * stay as they were. Null when one of the accounts or the photo is gone.
   */
  reportPhoto(data: Prisma.SwipeReportUncheckedCreateInput) {
    const { reporterId: voterId, reportedId: ownerId } = data;
    const now = data.createdAt instanceof Date ? data.createdAt : new Date();
    return this.prisma.$transaction(async (tx) => {
      await lockPair(tx, voterId, ownerId);
      if (!(await lockAccounts(tx, voterId, ownerId))) return null;
      // The photo may have been deleted since the caller looked: a 404, not a foreign-key error.
      if (data.photoId && (await tx.swipePhoto.count({ where: { id: data.photoId } })) === 0) {
        return null;
      }
      const report = await tx.swipeReport.create({ data });
      await tx.swipePersonVote.createMany({
        data: [{ voterId, ownerId, like: false, synthetic: true, createdAt: now }],
        skipDuplicates: true,
      });
      await tx.swipePersonVote.updateMany({
        where: { voterId, ownerId, reportedAt: null },
        data: { reportedAt: now },
      });
      return report;
    });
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

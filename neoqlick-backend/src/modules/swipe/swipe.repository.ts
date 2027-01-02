import { Injectable } from '@nestjs/common';
import type {
  AdultApp,
  AdultVerificationStatus,
  Prisma,
  SwipeGender,
  SwipeMatch,
  SwipeMessage,
  SwipePhoto,
  SwipePhotoStatus,
  SwipeProfile,
  SwipeReportReason,
  SwipeReportStatus,
  SwipeTakedownStatus,
} from '../../generated/prisma/client.js';
import { isUniqueViolation } from '../../common/unique-violation.js';
import { writtenByBoth } from '../../common/written-by-both.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import type { EntryData } from '../auth/account-profile.service.js';
import type {
  AdultAppStore,
  AppEntry,
  AppPersonOverview,
  Db,
  ProfileSuspension,
} from '../adult/adult-app-store.js';
import { activeWhere } from '../adult/adult.repository.js';
import { isSeriousCategory } from '../adult/adult.rules.js';
import { lockAccounts, lockPair } from '../adult/pair-lock.js';
import { isSuspended } from './swipe-allowed.js';
import { detachAccountCases } from './swipe-held-cases.repository.js';
import { detachRecordings } from './swipe-live-recording.repository.js';
import type { PersonFacts } from './swipe-people.rules.js';
import {
  countsAsVote,
  countsAsVoteRow,
  type CastVote,
  type PersonCard,
  type UndoVote,
  type VoteDone,
} from './swipe-vote.rules.js';
import { CARD_PHOTOS, PASS_RETURNS_MS, SWIPE_TERMS_VERSION } from './swipe.schemas.js';
import { photoFiles } from './swipe-photo.rules.js';

const DAY_MS = 24 * 60 * 60 * 1000;

/** What the Flash half of a reply found under the locks (`SwipeFlashViewRepository.replyVerdict`). */
export type FlashVerdict = 'OK' | 'GONE' | 'UNAVAILABLE';

const personSelect = { id: true, name: true, email: true } as const;

/** Not suspended at `now`: never suspended, or a timed suspension that ended. */
export function notSuspended(now: Date): Prisma.SwipeProfileWhereInput {
  return { OR: [{ suspendedAt: null }, { suspendedUntil: { lte: now } }] };
}

/** The account's verification: APPROVED shows the badge. */
type Verified = { adultVerification: { status: AdultVerificationStatus } | null };

export type MatchWithPeople = SwipeMatch & {
  userA: { id: string; swipeProfile: PartnerProfile | null } & Verified;
  userB: { id: string; swipeProfile: PartnerProfile | null } & Verified;
  messages: { text: string; senderId: string; createdAt: Date; liveShare: boolean }[];
};

export interface PartnerProfile {
  nickname: string | null;
  gender: SwipeGender | null;
  interests: string[];
  bio: string | null;
  birthYear: number | null;
  country: string | null;
  termsVersion: string | null;
}

const cardProfileSelect = {
  nickname: true,
  gender: true,
  interests: true,
  bio: true,
  birthYear: true,
  country: true,
  termsVersion: true,
} as const;

/** No account has this id: the queries of a lookup that found nobody still run, on this. */
const NO_ACCOUNT = '00000000-0000-0000-0000-000000000000';

/** Whether the account's verification photo is kept: the panel shows it next to a case. */
const keptVerification = {
  adultVerification: { select: { photoKey: true } },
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

  /**
   * One section of the profile (`PATCH`) in one transaction, in the standard lock order: the
   * person's account row (`FOR NO KEY UPDATE`: the strength Now's lock needs, taken once and never
   * upgraded), then their profile `FOR UPDATE`, then `decide` on the row as read under both, then
   * the write of what it returns. `decide` throws to refuse (nothing is written) and returns an
   * empty object when nothing changes (no write: `updated_at` stays). `gone`: no account.
   */
  patchProfile(
    userId: string,
    decide: (
      row: SwipeProfile | null,
      tx: Prisma.TransactionClient,
    ) => Promise<Prisma.SwipeProfileUncheckedUpdateInput>,
  ): Promise<{ gone: true } | { profile: SwipeProfile }> {
    return this.prisma.$transaction(async (tx) => {
      const account = await tx.$queryRaw<
        { id: string }[]
      >`SELECT id FROM users WHERE id = ${userId}::uuid FOR NO KEY UPDATE`;
      if (account.length === 0) return { gone: true as const };
      await tx.$queryRaw`SELECT 1 FROM swipe_profiles WHERE user_id = ${userId}::uuid FOR UPDATE`;
      const row = await tx.swipeProfile.findUnique({ where: { userId } });
      const data = await decide(row, tx);
      if (Object.keys(data).length === 0) return { profile: row! };
      return { profile: await tx.swipeProfile.update({ where: { userId }, data }) };
    });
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
   * the same transaction (Now). One the team hid is left as it is.
   */
  /**
   * Suspends a Swipe profile, deletes any live Now availability (unless hidden by team), and hides
   * or holds the owner's Flashes in strict lock order (users -> profile -> flashes by id).
   */
  suspendProfile(
    userId: string,
    data: Prisma.SwipeProfileUpdateInput & { suspensionCategory?: string | null },
    now = new Date(),
  ): Promise<void> {
    return this.prisma.$transaction(async (tx) => {
      // The account first, as every locking transaction: its deletion takes the same rows.
      await tx.$queryRaw`SELECT id FROM users WHERE id = ${userId}::uuid FOR KEY SHARE`;
      await tx.swipeProfile.update({ where: { userId }, data });
      await tx.swipeAvailability.deleteMany({ where: { userId, hiddenAt: null } });
      await applyFlashSuspension(tx, userId, data.suspensionCategory ?? null, now);
    });
  }

  findUser(id: string) {
    return this.prisma.user.findUnique({ where: { id }, select: personSelect });
  }

  // ---- Photos ------------------------------------------------------------------------------------

  findPhoto(id: string) {
    return this.prisma.swipePhoto.findUnique({
      where: { id },
      include: { owner: { select: { id: true, swipeProfile: true } } },
    });
  }

  findPhotoByRef(ref: string): Promise<SwipePhoto | null> {
    // A video still in processing, or failed, is nobody's to report: a request about it matches nothing.
    return this.prisma.swipePhoto.findFirst({
      where: { ref, status: { notIn: ['PROCESSING', 'FAILED'] } },
    });
  }

  /** The owner's photos; one they deleted and the team keeps is not theirs to see. */
  photosOf(ownerId: string): Promise<SwipePhoto[]> {
    return this.prisma.swipePhoto.findMany({
      where: { ownerId, deletedAt: null },
      orderBy: { createdAt: 'desc' },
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

  updatePhoto(id: string, data: Prisma.SwipePhotoUncheckedUpdateInput): Promise<SwipePhoto> {
    return this.prisma.swipePhoto.update({ where: { id }, data });
  }

  photosByStatus(status: SwipePhotoStatus) {
    return this.prisma.swipePhoto.findMany({
      where: { status },
      // Oldest first while waiting (old photos only), newest first otherwise.
      orderBy: { createdAt: status === 'PENDING' ? 'asc' : 'desc' },
      take: 200,
      include: {
        owner: {
          select: {
            ...personSelect,
            createdAt: true,
            swipeProfile: { select: { nickname: true, gender: true } },
            // The kept verification photo, to compare uploads with it.
            adultVerification: { select: { status: true, decidedAt: true, photoKey: true } },
          },
        },
        reviewedBy: { select: { id: true, name: true } },
      },
    });
  }

  /**
   * Every storage key still in use (photos, the covers of videos, and verification photos). A rejected photo has no file:
   * one it still has (its removal failed after the commit) is an orphan like any other.
   */
  async storageKeys(): Promise<Set<string>> {
    const [photos, profiles] = await Promise.all([
      this.prisma.swipePhoto.findMany({
        where: { status: { not: 'REJECTED' } },
        select: { storageKey: true, posterKey: true },
      }),
      this.prisma.swipeProfile.findMany({
        where: { verificationKey: { not: null } },
        select: { verificationKey: true },
      }),
    ]);
    return new Set([
      ...photos.flatMap((photo) => photoFiles(photo)),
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
      // The 10 newest of each person, cut in the query: a person with hundreds of photos does not
      // make the deck read them all.
      this.prisma.$queryRaw<
        { id: string; ref: string; width: number; height: number; owner_id: string }[]
      >`SELECT id, ref, width, height, owner_id FROM (
          SELECT id, ref, width, height, owner_id,
            row_number() OVER (PARTITION BY owner_id ORDER BY created_at DESC, id ASC) AS place
          FROM swipe_photos
          WHERE owner_id = ANY(${ownerIds}::uuid[]) AND status = 'LIVE' AND in_album = false
        ) AS newest
        WHERE place <= ${CARD_PHOTOS}::int
        ORDER BY owner_id, place`,
      this.prisma.user.findMany({
        where: { id: { in: ownerIds } },
        select: { id: true, swipeProfile: { select: cardProfileSelect }, ...verifiedSelect },
      }),
    ]);
    const byOwner = new Map<string, PersonCard['photos']>();
    for (const { owner_id: ownerId, ...photo } of photos) {
      const list = byOwner.get(ownerId) ?? [];
      list.push(photo);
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

  // ---- A person's page ---------------------------------------------------------------------------

  /**
   * What the page of a person is decided on: found by name, or by id (blocking from a photo).
   * The same statements run for every answer, a name nobody has included (the queries after the
   * first ask about an account that does not exist), so a no costs what a yes costs. Reads only:
   * the page takes no lock.
   */
  async personFacts(
    viewerId: string,
    who: { username: string } | { id: string },
    now: Date,
  ): Promise<PersonFacts> {
    // Only the account first; everything else asks about its id (or about one that does not exist),
    // so each answer runs the same statements.
    const found = await this.prisma.user.findUnique({
      where: 'username' in who ? { username: who.username } : { id: who.id },
      select: { id: true, isActive: true },
    });
    const ownerId = found?.id ?? NO_ACCOUNT;
    const [profile, verification, blocked, shared, match, votes, photos, highlights] =
      await Promise.all([
        this.prisma.swipeProfile.findUnique({
          where: { userId: ownerId },
          select: { ...cardProfileSelect, suspendedAt: true, suspendedUntil: true },
        }),
        this.prisma.adultVerification.findUnique({
          where: { userId: ownerId },
          select: { status: true },
        }),
        this.isBlockedEitherWay(viewerId, ownerId),
        this.prisma.adultSuspension.count({ where: { userId: ownerId, ...activeWhere(now) } }),
        this.findPairMatch(viewerId, ownerId),
        this.prisma.swipePersonVote.findMany({
          where: {
            OR: [
              { voterId: viewerId, ownerId },
              {
                voterId: ownerId,
                ownerId: viewerId,
                OR: [
                  { reportedAt: { not: null } },
                  { superLike: true },
                  { matchedAt: { not: null } },
                ],
              },
            ],
          },
          select: {
            voterId: true,
            like: true,
            returnsAt: true,
            reportedAt: true,
            matchedAt: true,
            superLike: true,
          },
        }),
        this.prisma.swipePhoto.findMany({
          where: { ownerId, status: 'LIVE', inAlbum: false, deletedAt: null },
          orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
          select: { id: true, ref: true, width: true, height: true },
        }),
        this.prisma.swipePhoto.findMany({
          where: { ownerId, status: 'LIVE', inAlbum: true, highlight: true, deletedAt: null },
          orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
          select: { id: true, ref: true, width: true, height: true },
        }),
      ]);
    const mine = votes.find((vote) => vote.voterId === viewerId) ?? null;
    const theirs = votes.find((vote) => vote.voterId === ownerId) ?? null;
    return {
      owner: found
        ? {
            id: found.id,
            isActive: found.isActive,
            profile,
            verified: verification?.status === 'APPROVED',
          }
        : null,
      sharedSuspension: shared > 0,
      blocked,
      matchId: match?.id ?? null,
      iReported: mine?.reportedAt != null,
      theyReported: theirs?.reportedAt != null,
      loves: theirs?.superLike === true,
      myVote: mine
        ? {
            like: mine.like,
            returnsAt: mine.returnsAt,
            reportedAt: mine.reportedAt,
            matchedAt: mine.matchedAt,
          }
        : null,
      matched: votes.some((vote) => vote.matchedAt !== null),
      photos,
      highlights,
    };
  }

  private findPairMatch(a: string, b: string) {
    const [userAId, userBId] = a < b ? [a, b] : [b, a];
    return this.prisma.swipeMatch.findUnique({
      where: { userAId_userBId: { userAId, userBId } },
      select: { id: true },
    });
  }

  /** The account a photo belongs to, and whether it is a live public photo; null: no such photo. */
  async photoOwner(photoId: string): Promise<{ ownerId: string; publicLive: boolean } | null> {
    const photo = await this.prisma.swipePhoto.findUnique({
      where: { id: photoId },
      select: { ownerId: true, status: true, inAlbum: true, deletedAt: true },
    });
    return photo
      ? {
          ownerId: photo.ownerId,
          publicLive: photo.status === 'LIVE' && !photo.inAlbum && photo.deletedAt === null,
        }
      : null;
  }

  /** Whether `blockerId` blocked `blockedId` (their own block, in this direction). */
  async hasBlocked(blockerId: string, blockedId: string): Promise<boolean> {
    return (await this.prisma.swipeBlock.count({ where: { blockerId, blockedId } })) > 0;
  }

  /**
   * Counts one name that found nobody against the member's day: one conditional statement, so
   * parallel misses cannot pass the limit, and nothing is written about the name. False: the
   * day's misses were already spent (nothing was counted). Raw on purpose, as the upload counter:
   * `updated_at` must not say that someone looked for a name.
   */
  async countMiss(userId: string, now: Date, limit: number): Promise<boolean> {
    const before = new Date(now.getTime() - DAY_MS);
    const counted = await this.prisma.$executeRaw`UPDATE swipe_profiles
      SET profile_misses = CASE
            WHEN profile_misses_since IS NULL OR profile_misses_since <= ${before}::timestamptz THEN 1
            ELSE COALESCE(profile_misses, 0) + 1 END,
          profile_misses_since = CASE
            WHEN profile_misses_since IS NULL OR profile_misses_since <= ${before}::timestamptz
              THEN ${now}::timestamptz
            ELSE profile_misses_since END
      WHERE user_id = ${userId}::uuid
        AND (profile_misses_since IS NULL
          OR profile_misses_since <= ${before}::timestamptz
          OR COALESCE(profile_misses, 0) < ${limit})`;
    return counted > 0;
  }

  /** Nulls the miss counters that are over 24 hours old: a counter, not a history. */
  async clearOldMisses(before: Date): Promise<number> {
    return this.prisma.$executeRaw`UPDATE swipe_profiles
      SET profile_misses = NULL, profile_misses_since = NULL
      WHERE profile_misses_since < ${before}::timestamptz`;
  }

  // ---- Votes and matches -------------------------------------------------------------------------

  /**
   * One vote, in one transaction, in the order: the pair's lock, the two
   * accounts (`FOR KEY SHARE`), then the rows. Everything it decides on is read again inside: the
   * blocks, the owner's standing, the photo, the match, the existing vote and the other person's
   * like. The match is made in the same transaction. Nothing it refuses has written anything.
   */
  castVote(input: {
    voterId: string;
    photoId: string;
    like: boolean;
    love: boolean;
    now: Date;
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
      const voter = await tx.swipeProfile.findUnique({ where: { userId: voterId } });
      if (!voter || voter.termsVersion !== SWIPE_TERMS_VERSION || isSuspended(voter, now)) {
        return { kind: 'not-allowed', profile: voter };
      }
      if (await this.isBlockedEitherWay(voterId, ownerId, tx)) return { kind: 'gone' };
      const other = await tx.swipePersonVote.findUnique({
        where: { voterId_ownerId: { voterId: ownerId, ownerId: voterId } },
      });
      // They reported me: exactly as if they were gone, so that nothing tells me.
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
  private async insertMatch(
    tx: Db,
    a: string,
    b: string,
    now: Date,
    safetyUntil: Date | null = null,
  ): Promise<SwipeMatch> {
    const [userAId, userBId] = a < b ? [a, b] : [b, a];
    const match = await tx.swipeMatch.create({
      data: { userAId, userBId, createdAt: now, safetyUntil },
    });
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
   * (HTTP 404), a match, ended or not, too (HTTP 409); a gone, blocked, suspended or photoless person, or one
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
   * Creates or finds the match of two people; returns `{ match, created }` so concurrent callers
   * (e.g. simultaneous Now interest) both get the match while only the creator sends notifications.
   * Returns null when one blocked the other or one of the accounts is gone.
   */
  async createMatchWithMeta(
    a: string,
    b: string,
    options: { now?: Date; safetyUntil?: Date | null } = {},
  ): Promise<{ match: SwipeMatch; created: boolean } | null> {
    const now = options.now ?? new Date();
    const safetyUntil = options.safetyUntil ?? null;
    const [userAId, userBId] = a < b ? [a, b] : [b, a];
    try {
      return await this.prisma.$transaction(async (tx) => {
        await lockPair(tx, a, b);
        if (!(await lockAccounts(tx, a, b))) return null;
        if (await this.isBlockedEitherWay(a, b, tx)) return null;
        const existing = await tx.swipeMatch.findUnique({
          where: { userAId_userBId: { userAId, userBId } },
        });
        if (existing) return { match: existing, created: false };
        const match = await this.insertMatch(tx, a, b, now, safetyUntil);
        return { match, created: true };
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        const existing = await this.prisma.swipeMatch?.findUnique({
          where: { userAId_userBId: { userAId, userBId } },
        });
        return existing ? { match: existing, created: false } : null;
      }
      throw error;
    }
  }

  /**
   * Creates the match of two people; returns null when they already had one, one blocked the other
   * or one of the accounts is gone.
   */
  async createMatch(a: string, b: string, now = new Date()): Promise<SwipeMatch | null> {
    const result = await this.createMatchWithMeta(a, b, { now });
    return result?.created ? result.match : null;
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
          select: { text: true, senderId: true, createdAt: true, liveShare: true },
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

  /**
   * Which of these matches both people have written in (a shared Live is a card, not something
   * written): the ones a video call may start from.
   */
  async bothWrote(matchIds: string[]): Promise<Set<string>> {
    if (matchIds.length === 0) return new Set();
    const rows = await this.prisma.swipeMessage.groupBy({
      by: ['matchId', 'senderId'],
      where: { matchId: { in: matchIds }, liveShare: false },
    });
    return writtenByBoth(rows.map((row) => ({ tie: row.matchId, sender: row.senderId })));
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

  /** The Lives shared in the last 100 messages (oldest first): the cards are made for these. */
  async recentShares(matchId: string): Promise<{ id: string; liveId: string | null }[]> {
    const last = await this.prisma.swipeMessage.findMany({
      where: { matchId },
      orderBy: { createdAt: 'desc' },
      take: 100,
      select: { id: true, liveId: true, liveShare: true },
    });
    return last
      .filter((row) => row.liveShare)
      .map((row) => ({ id: row.id, liveId: row.liveId }))
      .toReversed();
  }

  lastMessages(matchId: string, take: number) {
    return this.prisma.swipeMessage
      .findMany({ where: { matchId }, orderBy: { createdAt: 'desc' }, take })
      .then((items) => items.toReversed());
  }

  /**
   * Adds a message; null when the match is gone or one of the two blocked the other, checked under
   * the pair's lock so a message never lands after a block.
   */
  async addMessage(
    match: SwipeMatch,
    senderId: string,
    text: string,
    now: Date,
    reply?: { flashId: string; check: (tx: Prisma.TransactionClient) => Promise<FlashVerdict> },
    liveId?: string,
  ): Promise<SwipeMessage | null | 'FLASH_UNAVAILABLE' | 'LIVE_GONE'> {
    const readField = match.userAId === senderId ? { readAAt: now } : { readBAt: now };
    return this.prisma.$transaction(
      async (tx) => {
        await lockPair(tx, match.userAId, match.userBId);
        // A reply to a Flash takes the rest of its locks (the accounts, the Flash) right after the
        // pair's, and everything below is read under them.
        const verdict = reply ? await reply.check(tx) : 'OK';
        if (verdict === 'GONE') return null;
        if (await this.isBlockedEitherWay(match.userAId, match.userBId, tx)) return null;
        const alive = await tx.swipeMatch.count({ where: { id: match.id } });
        if (alive === 0) return null;
        if (verdict === 'UNAVAILABLE') return 'FLASH_UNAVAILABLE';
        // A shared Live that ended its row meanwhile (its host's account went): no dangling id.
        if (liveId && (await tx.swipeLiveStream.count({ where: { id: liveId } })) === 0) {
          return 'LIVE_GONE';
        }
        const message = await tx.swipeMessage.create({
          data: {
            matchId: match.id,
            senderId,
            text,
            createdAt: now,
            ...(reply ? { flashId: reply.flashId, flashReply: true } : {}),
            ...(liveId ? { liveId, liveShare: true } : {}),
          },
        });
        await tx.swipeMatch.update({
          where: { id: match.id },
          data: { lastMessageAt: now, ...readField },
        });
        return message;
      },
      { maxWait: 10_000, timeout: 15_000 },
    );
  }

  /** Messages each person has written in a match: a shared Live is a card, not something written. */
  async messageCounts(matchId: string): Promise<Map<string, number>> {
    const rows = await this.prisma.swipeMessage.groupBy({
      by: ['senderId'],
      where: { matchId, liveShare: false },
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

  // ---- The shared safety's view of Swipe (AdultAppStore) -----------------------

  readonly app = 'SWIPE' as const;

  /** The name the person has in this app, for a block whose maker saw that one. */
  async nameIn(db: Db, userId: string): Promise<string | null> {
    const profile = await db.swipeProfile.findUnique({
      where: { userId },
      select: { nickname: true },
    });
    return profile?.nickname ?? null;
  }

  /** A block (shared in the three 18+ apps), which also ends any match between them. */
  async applyBlock(
    db: Db,
    blockerId: string,
    blockedId: string,
    sourceApp: AdultApp,
    nameAtBlock: string,
  ) {
    await db.swipeBlock.upsert({
      where: { blockerId_blockedId: { blockerId, blockedId } },
      create: { blockerId, blockedId, sourceApp, nameAtBlock },
      update: {},
    });
    await this.clearBetween(db, blockerId, blockedId);
    await this.clearFlashTies(db, blockerId, blockedId);
    await this.clearNowTies(db, blockerId, blockedId);
  }

  /** Removes Now choices between the two people's availabilities in deterministic order. */
  private async clearNowTies(db: Db, a: string, b: string): Promise<void> {
    const rows = await db.swipeAvailability.findMany({
      where: { userId: { in: [a, b] } },
      select: { id: true },
      orderBy: { id: 'asc' },
    });
    if (rows.length < 2) return;
    const [first, second] = [rows[0]!.id, rows[1]!.id];
    await db.$executeRaw`DELETE FROM swipe_now_choices
      WHERE (viewer_availability_id, target_availability_id) IN (
        SELECT viewer_availability_id, target_availability_id
        FROM swipe_now_choices
        WHERE (viewer_availability_id = ${first}::uuid AND target_availability_id = ${second}::uuid)
           OR (viewer_availability_id = ${second}::uuid AND target_availability_id = ${first}::uuid)
        ORDER BY viewer_availability_id ASC, target_availability_id ASC
        FOR UPDATE
      )`;
  }

  /**
   * What a block ends of the Flashes between two people, in both directions: their reactions and the openings whose file was never served go; the ones that were
   * served stay, out of the list and without a token (the row stays to the end of the Flash, so
   * an `ONCE` one stays seen). It lives in the block of every app: a block made in Cruising or
   * in the video chat takes a person off a Flash's list as well, whether or not Flash is on.
   */
  private async clearFlashTies(db: Db, a: string, b: string): Promise<void> {
    const pair = [
      { viewerId: a, flash: { ownerId: b } },
      { viewerId: b, flash: { ownerId: a } },
    ];
    // Views first, then reactions: the order a reaction takes its own rows in.
    await db.swipeFlashView.deleteMany({ where: { servedAt: null, OR: pair } });
    await db.swipeFlashView.updateMany({
      where: { servedAt: { not: null }, OR: pair },
      data: { listed: false, tokenHash: null, tokenExpiresAt: null },
    });
    await db.swipeFlashReaction.deleteMany({
      where: {
        OR: [
          { userId: a, flash: { ownerId: b } },
          { userId: b, flash: { ownerId: a } },
        ],
      },
    });
    // The answers between the two, both ways, in the same transaction: what someone said to a
    // question of a person they no longer share Neoqlick with goes with the block.
    await db.swipeFlashAnswer.deleteMany({
      where: {
        OR: [
          { viewerId: a, flash: { ownerId: b } },
          { viewerId: b, flash: { ownerId: a } },
        ],
      },
    });
  }

  /**
   * The author of a Flash whose file was served to the person (the one they may block from it):
   * null for a Flash that is not served to them, one of their own, or one that is gone.
   */
  async flashAuthorServedTo(
    viewerId: string,
    flashId: string,
  ): Promise<{ authorId: string; name: string | null } | null> {
    const view = await this.prisma.swipeFlashView.findFirst({
      where: { flashId, viewerId, servedAt: { not: null }, flash: { ownerId: { not: viewerId } } },
      select: { authorName: true, flash: { select: { ownerId: true } } },
    });
    return view ? { authorId: view.flash.ownerId, name: view.authorName } : null;
  }

  /**
   * A person of the author's list by their reference, among every row of their own Flash whose file
   * was served (the ones taken off the list included, so repeating a block finds them again), with
   * the name they opened it with. Null when the Flash is not the caller's or no row has that
   * reference. The reference is hashed in the database, so the whole list is never loaded.
   */
  async flashViewerByRef(
    ownerId: string,
    flashId: string,
    ref: string,
  ): Promise<{ viewerId: string; name: string | null } | null> {
    const rows = await this.prisma.$queryRaw<{ viewer_id: string; viewer_name: string | null }[]>`
      SELECT v.viewer_id, v.viewer_name
      FROM swipe_flash_views v
      JOIN swipe_flashes f ON f.id = v.flash_id
      WHERE v.flash_id = ${flashId}::uuid AND f.owner_id = ${ownerId}::uuid
        AND v.served_at IS NOT NULL AND v.viewer_id <> f.owner_id
        AND left(encode(sha256(convert_to('flash-viewer:' || v.flash_id::text || ':' || v.viewer_id::text, 'UTF8')), 'hex'), 24) = ${ref}
      LIMIT 1`;
    const row = rows[0];
    return row ? { viewerId: row.viewer_id, name: row.viewer_name } : null;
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
    // Lock account row first before updating profile and locking Flashes.
    await db.$queryRaw`SELECT id FROM users WHERE id = ${userId}::uuid FOR KEY SHARE`;
    await db.swipeProfile.update({
      where: { userId },
      data: {
        suspendedAt: suspension.at,
        suspendedUntil: suspension.until,
        suspensionReason: suspension.reason,
        suspensionCategory: suspension.category,
      },
    });
    // A suspension, shared or Swipe's, ends the availability with it, and hides/holds Flashes in
    // the same transaction; lifting it restores nothing.
    await db.swipeAvailability.deleteMany({ where: { userId, hiddenAt: null } });
    await applyFlashSuspension(db, userId, suspension.category, suspension.at);
  }

  async beforeAccountDeletion(db: Db, userId: string, now: Date): Promise<void> {
    await detachAccountCases(db, userId, now);
    // Their recordings are hidden at once and removed with the files by the minute sweep.
    await detachRecordings(db, userId, now);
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
      select: { blockedId: true, sourceApp: true, createdAt: true, nameAtBlock: true },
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
      ['Reports', overview.openReports],
      ['Removal requests', overview.openTakedowns],
      ['Hidden Flashes', overview.hiddenFlashes],
      ['Held Flashes', overview.heldFlashes],
      ['Now lines', overview.unreviewedNowLines],
      ['Appeals', overview.openAppeals],
      ['Held cases', overview.openHeldCases],
      ['Held Live recordings', overview.heldRecordings],
    ];
  }

  /** The first live photo of each person, for the matches list. */
  async firstLivePhotos(ownerIds: string[]): Promise<Map<string, string>> {
    if (ownerIds.length === 0) return new Map();
    // One row per person, never every photo.
    const photos = await this.prisma.$queryRaw<{ id: string; ownerId: string }[]>`
      SELECT DISTINCT ON (owner_id) id, owner_id AS "ownerId"
      FROM swipe_photos
      WHERE owner_id = ANY(${ownerIds}::uuid[]) AND status = 'LIVE' AND in_album = false
      ORDER BY owner_id, created_at ASC, id ASC`;
    return new Map(photos.map((photo) => [photo.ownerId, photo.id]));
  }

  // ---- Reports, removal requests, blocked images --------------------------------------------------

  countReportsSince(reporterId: string, since: Date): Promise<number> {
    return this.prisma.swipeReport.count({ where: { reporterId, createdAt: { gte: since } } });
  }

  createReport(data: Prisma.SwipeReportUncheckedCreateInput) {
    return this.prisma.swipeReport.create({ data });
  }

  findReport(id: string) {
    return this.prisma.swipeReport.findUnique({
      where: { id },
      include: { photo: true, flash: true },
    });
  }

  reports(status: SwipeReportStatus) {
    return this.prisma.swipeReport.findMany({
      where: { status },
      orderBy: { createdAt: status === 'OPEN' ? 'asc' : 'desc' },
      take: 200,
      include: {
        reporter: { select: { ...personSelect, swipeProfile: { select: { nickname: true } } } },
        reported: { select: { ...personSelect, swipeProfile: true, ...keptVerification } },
        reviewedBy: { select: { id: true, name: true } },
        photo: { select: { id: true, ref: true, status: true, deletedAt: true } },
        flash: {
          select: {
            id: true,
            ref: true,
            status: true,
            hiddenCause: true,
            storageKey: true,
            expiresAt: true,
            // "In the archive / in a Destacado", read with the page, no extra query.
            archivedAt: true,
            highlightItems: {
              select: { highlight: { select: { id: true, title: true, hiddenByTeam: true } } },
            },
          },
        },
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

  findTakedown(id: string) {
    return this.prisma.swipeTakedown.findUnique({
      where: { id },
      include: { photo: true, flash: true },
    });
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
            owner: {
              select: {
                ...personSelect,
                swipeProfile: { select: { nickname: true } },
                ...keptVerification,
              },
            },
          },
        },
        flash: {
          select: {
            id: true,
            ref: true,
            status: true,
            hiddenCause: true,
            storageKey: true,
            expiresAt: true,
            owner: {
              select: {
                ...personSelect,
                swipeProfile: { select: { nickname: true } },
                ...keptVerification,
              },
            },
          },
        },
        reviewedBy: { select: { id: true, name: true } },
      },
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

  // ---- Images for the verification photo's checks ----------------------------------

  async blockedImageHashes(): Promise<string[]> {
    const rows = await this.prisma.swipeBlockedHash.findMany({ select: { hash: true } });
    return rows.map((row) => row.hash);
  }

  async blockImageHash(hash: string, reason: string): Promise<void> {
    // `ON CONFLICT DO NOTHING`: two cases blocking the same image at once both succeed.
    await this.prisma.swipeBlockedHash.createMany({
      data: [{ hash, reason: reason as SwipeReportReason }],
      skipDuplicates: true,
    });
  }

  async unblockImageHash(hash: string): Promise<boolean> {
    const { count } = await this.prisma.swipeBlockedHash.deleteMany({ where: { hash } });
    return count > 0;
  }

  async ownImageHashes(userId: string): Promise<string[]> {
    const [photos, flashes] = await Promise.all([
      this.prisma.swipePhoto.findMany({ where: { ownerId: userId }, select: { hash: true } }),
      this.prisma.swipeFlash.findMany({ where: { ownerId: userId }, select: { hash: true } }),
    ]);
    return [...photos, ...flashes].map((row) => row.hash);
  }

  async publicPhotoRefs(userId: string) {
    const rows = await this.prisma.swipePhoto.findMany({
      where: { ownerId: userId, status: 'LIVE', inAlbum: false, deletedAt: null },
      orderBy: { createdAt: 'desc' },
      take: 6,
      select: { id: true },
    });
    return rows.map((row) => ({ app: 'SWIPE' as const, kind: 'photo' as const, id: row.id }));
  }

  // ---- Notifications --------------------------------------------------------------

  /** When the newest thing waiting for the team arrived (null: nothing waiting). */
  async newestPendingAt(): Promise<Date | null> {
    const now = new Date();
    const [report, takedown, flash, appeal, heldCase, nowLine, recording] = await Promise.all([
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
      this.prisma.swipeFlash.findFirst({
        where: { status: { in: ['HIDDEN', 'HELD'] } },
        orderBy: { createdAt: 'desc' },
        select: { createdAt: true },
      }),
      this.prisma.swipeAppeal.findFirst({
        where: { status: 'OPEN' },
        orderBy: { createdAt: 'desc' },
        select: { createdAt: true },
      }),
      this.prisma.swipeHeldCase.findFirst({
        where: { decidedAt: null },
        orderBy: { openedAt: 'desc' },
        select: { openedAt: true },
      }),
      this.prisma.swipeAvailability.findFirst({
        where: {
          expiresAt: { gt: now },
          hiddenAt: null,
          reviewedAt: null,
          line: { not: null },
        },
        orderBy: { startedAt: 'desc' },
        select: { startedAt: true },
      }),
      // A held recording waits for the team like a held Flash.
      this.prisma.swipeLiveRecording.findFirst({
        where: { heldAt: { not: null } },
        orderBy: { heldAt: 'desc' },
        select: { heldAt: true },
      }),
    ]);
    const times = [
      report?.createdAt,
      takedown?.createdAt,
      flash?.createdAt,
      appeal?.createdAt,
      heldCase?.openedAt,
      nowLine?.startedAt,
      recording?.heldAt,
    ].filter((time): time is Date => !!time);
    return times.length ? new Date(Math.max(...times.map((time) => time.getTime()))) : null;
  }

  async overview(now: Date) {
    const [
      members,
      uploaders,
      pendingVerifications,
      livePhotos,
      openReports,
      openTakedowns,
      matches,
      hiddenFlashes,
      heldFlashes,
      openAppeals,
      openHeldCases,
      unreviewedNowLines,
      heldRecordings,
    ] = await Promise.all([
      this.prisma.swipeProfile.count(),
      // The account's verification: Swipe members who may upload…
      this.prisma.swipeProfile.count({
        where: { user: { adultVerification: { is: { status: 'APPROVED' } } } },
      }),
      // …and the one queue of the 18+ apps.
      this.prisma.adultVerification.count({ where: { status: 'PENDING' } }),
      this.prisma.swipePhoto.count({ where: { status: 'LIVE' } }),
      this.prisma.swipeReport.count({ where: { status: 'OPEN' } }),
      this.prisma.swipeTakedown.count({ where: { status: 'OPEN' } }),
      this.prisma.swipeMatch.count(),
      this.prisma.swipeFlash.count({ where: { status: 'HIDDEN' } }),
      this.prisma.swipeFlash.count({ where: { status: 'HELD' } }),
      this.prisma.swipeAppeal.count({ where: { status: 'OPEN' } }),
      this.prisma.swipeHeldCase.count({ where: { decidedAt: null } }),
      this.prisma.swipeAvailability.count({
        where: {
          expiresAt: { gt: now },
          hiddenAt: null,
          reviewedAt: null,
          line: { not: null },
        },
      }),
      this.prisma.swipeLiveRecording.count({ where: { heldAt: { not: null } } }),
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
      // Nothing waits for a photo's approval any more; an old panel still reads the field.
      pendingPhotos: 0,
      livePhotos,
      openReports,
      openTakedowns,
      matches,
      suspended,
      hiddenFlashes,
      heldFlashes,
      openAppeals,
      openHeldCases,
      unreviewedNowLines,
      heldRecordings,
    };
  }
}

/**
 * Applies a suspension's effect on the owner's Flashes inside the suspension's transaction:
 * locks owner Flashes in ascending id order; serious categories
 * (MINOR, NON_CONSENSUAL, ILLEGAL) move all Flashes that still have a file (`LIVE`, `HIDDEN`,
 * `EXPIRED`) to `HELD` (`fileKeepUntil: null`); non-serious categories hide `LIVE` Flashes with
 * `hiddenCause = 'SUSPENSION'`.
 */
async function applyFlashSuspension(
  db: Db,
  userId: string,
  category: string | null,
  now: Date,
): Promise<void> {
  await db.$queryRaw`SELECT id FROM swipe_flashes WHERE owner_id = ${userId}::uuid ORDER BY id FOR UPDATE`;
  if (category && isSeriousCategory(category)) {
    await db.swipeFlash.updateMany({
      where: {
        ownerId: userId,
        storageKey: { not: null },
        status: { in: ['LIVE', 'HIDDEN', 'EXPIRED'] },
      },
      data: {
        status: 'HELD',
        hiddenCause: 'SUSPENSION',
        fileKeepUntil: null,
      },
    });
    return;
  }
  await db.swipeFlash.updateMany({
    where: {
      ownerId: userId,
      status: 'LIVE',
      expiresAt: { gt: now },
    },
    data: {
      status: 'HIDDEN',
      hiddenCause: 'SUSPENSION',
    },
  });
}

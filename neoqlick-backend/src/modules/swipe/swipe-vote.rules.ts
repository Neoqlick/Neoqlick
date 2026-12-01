import type {
  Prisma,
  SwipeMatch,
  SwipePersonVote,
  SwipeProfile,
} from '../../generated/prisma/client.js';

/** The part of a vote the rules look at. */
export type VoteFacts = Pick<SwipePersonVote, 'like' | 'returnsAt' | 'reportedAt' | 'matchedAt'>;

/**
 * Whether a vote counts (architecture 6.2): the person is not in the voter's deck and a new vote
 * changes nothing. A like, a pass that has not come back yet, a report and a match all count; only
 * a pass whose 30 days are over does not, and a new vote then replaces it.
 */
export function countsAsVoteRow(row: VoteFacts, now: Date): boolean {
  return (
    row.like ||
    row.returnsAt === null ||
    row.returnsAt > now ||
    row.reportedAt !== null ||
    row.matchedAt !== null
  );
}

/** The same rule as a database filter (the deck). Keep it equal to `countsAsVoteRow`. */
export function countsAsVote(now: Date): Prisma.SwipePersonVoteWhereInput {
  return {
    OR: [
      { like: true },
      { returnsAt: null },
      { returnsAt: { gt: now } },
      { reportedAt: { not: null } },
      { matchedAt: { not: null } },
    ],
  };
}

/** A card: a person with their live public photos, first photo first. */
export interface PersonCard {
  id: string;
  swipeProfile: {
    nickname: string | null;
    gender: SwipeProfile['gender'];
    interests: string[];
    bio: string | null;
    birthYear: number | null;
    country: string | null;
    termsVersion: string | null;
  } | null;
  adultVerification: { status: string } | null;
  photos: { id: string; ref: string; width: number; height: number }[];
}

export type VoteDone = {
  kind: 'done';
  /** False: a vote of this person already counted and nothing changed. */
  recorded: boolean;
  match: SwipeMatch | null;
  ownerId: string;
  ownerNickname: string | null;
  /** A love that was recorded and is news to its owner: tell them (after the commit). */
  tellOwner: boolean;
};

/** What a vote came to; everything but `done` has written nothing. */
export type CastVote =
  | VoteDone
  | { kind: 'gone' }
  | { kind: 'limit' }
  | { kind: 'not-allowed'; profile: SwipeProfile | null };

export type UndoVote =
  | { kind: 'done' }
  | { kind: 'gone' }
  | { kind: 'matched' }
  /** Another vote of the same person landed between the read and the locks: read again. */
  | { kind: 'changed' };

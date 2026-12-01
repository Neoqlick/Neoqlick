import type { SwipeGender } from '../../generated/prisma/client.js';
import { isSuspended } from './swipe-allowed.js';

const DAY_MS = 24 * 60 * 60 * 1000;

/** Everything the page of one person is decided on, read the same way whoever asks and whatever name. */
export interface PersonFacts {
  /** The account found by the name (or the photo); null: no such account. */
  owner: {
    id: string;
    isActive: boolean;
    /** Null: they never entered Swipe. */
    profile: {
      nickname: string | null;
      gender: SwipeGender | null;
      interests: string[];
      bio: string | null;
      birthYear: number | null;
      country: string | null;
      suspendedAt: Date | null;
      suspendedUntil: Date | null;
    } | null;
    verified: boolean;
  } | null;
  /** A shared suspension in force (architecture 7). */
  sharedSuspension: boolean;
  /** Either blocked the other. */
  blocked: boolean;
  /** The id of their match, if it lives. */
  matchId: string | null;
  /** I reported them from a card. */
  iReported: boolean;
  /** They reported me from a card. */
  theyReported: boolean;
  /** They gave me a love. */
  loves: boolean;
  /** Their live public photos, newest first, at most 10. */
  photos: { id: string; ref: string; width: number; height: number }[];
}

/** What a person may see of another (6.2): `null` is the one answer for every no. */
export type PersonShown = 'mine' | 'match' | 'page';

/**
 * The table of 6.2, one function for the page and for blocking by a photo. Order matters only
 * where two rows could both apply: suspended, inactive or blocked beat a match; a match beats a
 * report and a missing photo.
 */
export function personShown(facts: PersonFacts, viewerId: string, now: Date): PersonShown | null {
  const { owner } = facts;
  if (!owner?.profile?.nickname) return null;
  if (owner.id === viewerId) return 'mine';
  if (!owner.isActive || isSuspended(owner.profile, now) || facts.sharedSuspension) return null;
  if (facts.blocked) return null;
  if (facts.matchId) return 'match';
  if (facts.iReported || facts.theyReported) return null;
  return facts.photos.length > 0 ? 'page' : null;
}

/** Lookups that found nobody, counted today: a count older than 24 hours is as good as none. */
export function missesToday(
  count: number | null,
  since: Date | null,
  now: Date,
): { count: number; since: Date | null } {
  if (count === null || since === null || now.getTime() - since.getTime() >= DAY_MS) {
    return { count: 0, since: null };
  }
  return { count, since };
}

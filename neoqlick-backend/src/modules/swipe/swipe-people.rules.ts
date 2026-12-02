import type { SwipeGender } from '../../generated/prisma/client.js';
import { isSuspended } from './swipe-allowed.js';
import { countsAsVoteRow, type VoteFacts } from './swipe-vote.rules.js';
import { AGE_SHOWN_SINCE } from './swipe.schemas.js';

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
      /** The rules they accepted: the age and the country are theirs to show only from one version. */
      termsVersion: string | null;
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
  /** My row about them (a vote, a pass, a report or a match mark), if there is one. */
  myVote: VoteFacts | null;
  /** The two were matched, and the match may be over (`matchedAt` on either row). */
  matched: boolean;
  /** Their live public photos, newest first, at most 10. */
  photos: { id: string; ref: string; width: number; height: number }[];
  /** Their live highlighted album photos (Destacadas, decision 39). */
  highlights?: { id: string; ref: string; width: number; height: number }[];
}

/** What a person may see of another (6.2): `null` is the one answer for every no. */
export type PersonShown = 'mine' | 'match' | 'page';

/**
 * The table of 6.2, one function for the page and for blocking by a photo. Order matters only
 * where two rows could both apply: suspended, inactive or blocked beat a match; a match beats a
 * report and a missing photo.
 */
export function personShown(
  facts: PersonFacts,
  viewerId: string,
  now: Date,
  blocking = false,
): PersonShown | null {
  const { owner } = facts;
  if (!owner?.profile?.nickname) return null;
  if (owner.id === viewerId) return 'mine';
  if (!owner.isActive || isSuspended(owner.profile, now) || facts.sharedSuspension) return null;
  if (facts.blocked) return null;
  if (facts.matchId) return 'match';
  // Blocking someone I reported tells nothing; whoever reported me is gone for me.
  if (facts.theyReported || (!blocking && facts.iReported)) return null;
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

/** A vote from the page would be recorded: not me, no match (living or ended), my row does not count. */
export function canVoteOn(facts: PersonFacts, shown: PersonShown, now: Date): boolean {
  return shown === 'page' && !(facts.myVote && countsAsVoteRow(facts.myVote, now));
}

/** "Loves you" is news only until the two matched. */
export function lovesYouOn(facts: PersonFacts, shown: PersonShown): boolean {
  return shown === 'page' && facts.loves && !facts.matched;
}

const VERSION = /^(\d{4}-\d{2}-\d{2})\.(\d+)$/;

/** Whether a terms version is `since` or later: the date, then the number after the dot. */
export function termsAtLeast(version: string | null | undefined, since: string): boolean {
  const have = VERSION.exec(version ?? '');
  const need = VERSION.exec(since);
  if (!have || !need) return false;
  if (have[1] !== need[1]) return have[1]! > need[1]!;
  return Number(have[2]) >= Number(need[2]);
}

/**
 * The age and the country are shown only for a person who accepted the rules that say so
 * (`AGE_SHOWN_SINCE`, a version of its own: not the current one), as 6.2 says.
 */
export function showsAgeAndCountry(termsVersion: string | null | undefined): boolean {
  return termsAtLeast(termsVersion, AGE_SHOWN_SINCE);
}

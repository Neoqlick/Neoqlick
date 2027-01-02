import type { SwipeCard, SwipeCardPhoto, SwipeMessage, SwipeShareCard } from '@/lib/api/swipe';
import type { VoteResult } from '@/app/[locale]/swipe/actions';

/** Messages each person sends in a match before contact details can be shared (the API's). */
export const SAFE_CHAT_MESSAGES = 5;

// The deck's and the chat's pure helpers, kept apart from React so they can be unit tested.

/** Pixels a card must be dragged sideways to count as a like or a skip. */
export const SWIPE_THRESHOLD = 100;

/** Which way a drag of `dx` pixels votes: like (right), skip (left), or not yet. */
export function dragVote(dx: number): 'like' | 'skip' | null {
  if (dx >= SWIPE_THRESHOLD) return 'like';
  if (dx <= -SWIPE_THRESHOLD) return 'skip';
  return null;
}

/**
 * The photos of a card: `photos`, or, from an API that sends none, the card's own photo. There is
 * no person id on a card: a card is told apart by its photos.
 */
export function cardPhotos(card: SwipeCard): SwipeCardPhoto[] {
  if (card.photos && card.photos.length > 0) return card.photos;
  return [{ id: card.id, ref: card.ref, width: card.width, height: card.height }];
}

/** Every photo id of a card (the first one is the card's `id`). */
export function cardPhotoIds(card: SwipeCard): string[] {
  return [card.id, ...cardPhotos(card).map((photo) => photo.id)];
}

/** Whether two cards are the same person: they have any photo in common. */
export function sameCard(a: SwipeCard, b: SwipeCard): boolean {
  const ids = new Set(cardPhotoIds(a));
  return cardPhotoIds(b).some((id) => ids.has(id));
}

/** Adds the cards not already in `current` (the deck asks for more while showing some). */
export function mergeCards(
  current: SwipeCard[],
  more: SwipeCard[],
  seen: Set<string>,
): SwipeCard[] {
  const known = new Set([...current.flatMap(cardPhotoIds), ...seen]);
  const added: SwipeCard[] = [];
  for (const card of more) {
    const ids = cardPhotoIds(card);
    if (ids.some((id) => known.has(id))) continue;
    for (const id of ids) known.add(id);
    added.push(card);
  }
  return [...current, ...added];
}

/** Puts an undone card first, dropping any card of the same person already in the deck. */
export function restoreCard(current: SwipeCard[], restored: SwipeCard): SwipeCard[] {
  return [restored, ...current.filter((card) => !sameCard(card, restored))];
}

/**
 * Puts a card whose vote was refused second: the one in front may already be under the person's
 * finger, or its profile or report open, and must never turn into somebody else.
 */
export function returnCard(current: SwipeCard[], refused: SwipeCard): SwipeCard[] {
  const [front, ...rest] = current.filter((card) => !sameCard(card, refused));
  return front ? [front, refused, ...rest] : [refused];
}

/** The photo `delta` steps from `index`, going round (no button is ever disabled). */
export function stepPhoto(index: number, delta: number, count: number): number {
  if (count <= 1) return 0;
  return (((index + delta) % count) + count) % count;
}

/** The deck's own keys for the photos: PageUp and PageDown (the arrows vote). */
export function photoKeyStep(key: string): -1 | 1 | 0 {
  if (key === 'PageUp') return -1;
  if (key === 'PageDown') return 1;
  return 0;
}

/**
 * What a vote's answer means for the page: `recorded` counted (undo offered unless it made a
 * match), `ignored` did not count (`recorded: false`: go on quietly, no love spent, no undo),
 * `gone` the photo or person is gone (drop the card, go on quietly) and `failed` the rest.
 * An API from before the change sends no `recorded`: it counted.
 */
export function voteOutcome(result: VoteResult): 'recorded' | 'ignored' | 'gone' | 'failed' {
  if (!result.ok) return result.gone ? 'gone' : 'failed';
  return result.recorded === false ? 'ignored' : 'recorded';
}

/** How often the chat asks for new messages while it is open and visible. */
export const POLL_MS = 4000;

/** Adds messages not already listed, in time order. */
export function mergeMessages(current: SwipeMessage[], more: SwipeMessage[]): SwipeMessage[] {
  const known = new Set(current.map((message) => message.id));
  return [...current, ...more.filter((message) => !known.has(message.id))].toSorted((a, b) =>
    a.createdAt.localeCompare(b.createdAt),
  );
}

/**
 * The cards of shared Lives by message, as the last read brought them. Every read carries those of
 * the last 100 messages, so a share it leaves out is older than that: it has no card any more, and
 * the chat paints it as not available. A read that says nothing of
 * cards changes nothing.
 */
export function shareCardsOf(
  current: Record<string, SwipeShareCard>,
  read: readonly SwipeShareCard[] | undefined,
): Record<string, SwipeShareCard> {
  // The same object when there were none and there are none: nothing to draw again.
  if (!read || (read.length === 0 && Object.keys(current).length === 0)) return current;
  return Object.fromEntries(read.map((card) => [card.messageId, card]));
}

/** Pixels a press may move and still be a tap: the same finger that did not drag the card. */
export const TAP_SLOP = 10;

/**
 * Whether a press on the card's photo opens the profile: the primary button of the primary pointer
 * (a right or middle click, a second finger, is not a tap), pressed on the photo and not on one of
 * its controls, that never moved `TAP_SLOP` pixels in either direction (`moved`: a drag that comes
 * back to its start is still a drag).
 */
export function isProfileTap(press: {
  button: number;
  primary: boolean;
  onPhoto: boolean;
  moved: boolean;
  dx: number;
  dy: number;
}): boolean {
  return (
    press.button === 0 &&
    press.primary &&
    press.onPhoto &&
    !press.moved &&
    Math.abs(press.dx) < TAP_SLOP &&
    Math.abs(press.dy) < TAP_SLOP
  );
}

/**
 * What a person's profile shows, the same for the deck's dialog (from the card: no request, and an
 * API from before the change sends no age or country) and for the page of their address.
 */
export type ProfileData = {
  nickname: string;
  verified: boolean;
  age: number | null;
  gender: SwipeCard['gender'];
  country: string | null;
  interests: SwipeCard['interests'];
  bio: string | null;
  lovesYou: boolean;
  /** Their Live while they are live: a small ringed face in the name row, nothing over the photo. */
  liveId?: string | null;
  photos: SwipeCardPhoto[];
};

/** The card's own data as a profile: nothing is asked of the API. */
export function cardProfile(card: SwipeCard): ProfileData {
  return {
    nickname: card.nickname,
    verified: card.verified,
    age: card.age ?? null,
    gender: card.gender,
    country: card.country ?? null,
    interests: card.interests,
    bio: card.bio,
    lovesYou: card.lovesYou,
    liveId: card.liveId ?? null,
    photos: cardPhotos(card),
  };
}

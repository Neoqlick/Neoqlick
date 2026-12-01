import type { SwipeCard, SwipeCardPhoto, SwipeMessage } from '@/lib/api/swipe';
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

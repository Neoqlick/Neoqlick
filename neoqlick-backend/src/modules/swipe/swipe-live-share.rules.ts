import { liveVisibility } from './swipe-live.rules.js';

/**
 * Pure rules of sharing a Live in a chat: whether a Live may be shared, and what a share's card says
 * to the person who reads it. The reads are in `swipe-live.service.ts` (`mayShare`, `shareCards`),
 * the message in `swipe.service.ts` and the words of the cards are the website's.
 *
 * A card never lets anybody in: it only carries the id, and opening it goes through the ticket,
 * which decides again. The card leaks nothing: for somebody who may not see the Live it is
 * `unavailable`, with no name, no photo and no link, and it never carries a viewer's name or count.
 * A block with a guest on camera is not looked at here: a card never changes when a guest goes on or
 * off, and the ticket answers 404.
 *
 * CASE TABLE (every row has a unit test in swipe-live-share.rules.spec.ts)
 *
 * The card for the reader, at the time of the read (`shareCardState`; the reader "may see" a Live by
 * the very rule of the Lives list, `liveVisibility`, and was "removed" by the room's memory or the
 * attendance row's kick):
 *
 * | #  | Reader and Live                                                         | `state`       |
 * |----|-------------------------------------------------------------------------|---------------|
 * | C1 | on air, the reader may see it and was not removed                       | `live`        |
 * | C2 | ended (host, team, report or time), row kept, the reader may see it     | `ended`       |
 * | C3 | a block with the host, either way, on air or ended                      | `unavailable` |
 * | C4 | the audience is the matches and the reader is not one, on air or ended  | `unavailable` |
 * | C5 | the reader was removed from that Live, while it is on air               | `unavailable` |
 * | C6 | the host is no longer in good standing, on air or ended                 | `unavailable` |
 * | C7 | the row is gone (30 days after the end, or the host's account)          | `unavailable` |
 * | C8 | the reader is the host: their own Live, whatever else                   | `live`/`ended`|
 * | C9 | the message names no Live (its row was gone when it was shared or read) | `unavailable` |
 *
 * Whether a Live may be shared now (`mayShare`; the chat's own checks come first, and every "no" is
 * the same 404 with no cause named):
 *
 * | #  | Case                                                                    | Outcome       |
 * |----|-------------------------------------------------------------------------|---------------|
 * | S1 | on air, the sender may see it and was not removed                       | may share     |
 * | S2 | the Live ended                                                          | may not       |
 * | S3 | the sender may not see it (block, audience, host's standing)            | may not       |
 * | S4 | the sender was removed from it                                          | may not       |
 * | S5 | the sender is the host                                                  | may share     |
 * | S6 | there is no such Live                                                   | may not       |
 *
 * A share is a message with an empty text (`SHARE_TEXT`), `liveShare` true, and no other content.
 */

export type ShareCardState = 'live' | 'ended' | 'unavailable';

/** What is known of a shared Live for one reader. */
export interface ShareFacts {
  /** The Live's row, or null when it is gone. */
  stream: {
    hostId: string;
    audience: 'DECK' | 'MATCHES';
    status: 'LIVE' | 'ENDED' | 'ENDED_BY_TEAM';
  } | null;
  /** The host is in good standing (`liveHostWhere`). */
  hostAllowed: boolean;
  /** A block between the reader and the host, either way. */
  blocked: boolean;
  /** The reader is one of the host's matches. */
  matched: boolean;
  /** The room's memory or the attendance row says the reader was removed from this Live. */
  removed: boolean;
}

/** The text of a share's row: the card is the content. */
export const SHARE_TEXT = '';

export function shareCardState(readerId: string, facts: ShareFacts): ShareCardState {
  const { stream } = facts;
  if (!stream) return 'unavailable';
  const { visible } = liveVisibility(readerId, stream, facts);
  if (!visible) return 'unavailable';
  if (stream.status !== 'LIVE') return 'ended';
  // Once it is over there is nothing left to be kept out of (and no memory of who was).
  return facts.removed ? 'unavailable' : 'live';
}

/** A Live may be shared while it is on air and the sender could open its card. */
export function mayShare(senderId: string, facts: ShareFacts): boolean {
  return shareCardState(senderId, facts) === 'live';
}

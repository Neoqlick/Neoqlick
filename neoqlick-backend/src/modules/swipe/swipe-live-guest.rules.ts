import type { SfuSeatKind } from '../../generated/prisma/client.js';

/**
 * Pure rules of the guests of a Swipe Live: a viewer who goes on camera next to the host, on the SFU.
 * The effects are in `swipe-live-guest.service.ts`, the writes in `swipe-live-guest.repository.ts`
 * and the memory of requests in `swipe-live-guest.room.ts`.
 *
 * Nothing here limits how many people may be a guest, how many turns there are or how long one lasts:
 * the 3 places protect the phone that draws the pictures, and the waits protect the host's screen and
 * the machine. They are technical sizes, never limits of use.
 *
 * CASE TABLE (every row has a unit test in swipe-live-guest.rules.spec.ts or, for the rows that
 * need the database and the SFU, in swipe-live-guest.service.spec.ts and test/swipe-live-guests.e2e-spec.ts)
 *
 * The stage is open (`stageOpen`):
 *
 * | #  | Case                                                          | Outcome                            |
 * |----|---------------------------------------------------------------|------------------------------------|
 * | S1 | host page speaks version 3, Live on the SFU, fewer than 3     | open                               |
 * | S2 | the host's page speaks version 2 or older (or is not there)   | closed                             |
 * | S3 | a mesh Live                                                   | closed                             |
 * | S4 | 3 people are on camera                                        | closed                             |
 *
 * Going on (`guest-go`: `goRefusal`, then `goHasPlace`, then the seat; one transaction):
 *
 * | #  | Case, in the order it is checked                              | Outcome                            |
 * |----|---------------------------------------------------------------|------------------------------------|
 * | G1 | no offer, or an expired one                                   | refused, and the person is told    |
 * |    |                                                               | `expired`                          |
 * | G2 | the attendance row is not connected, or is kicked, or none    | refused                            |
 * | G3 | not in good standing for publishing                           | refused                            |
 * | G4 | a block with the host, a guest or any person in the room      | refused (nothing names the block)  |
 * | G5 | the Live is not `LIVE` on the SFU                             | refused                            |
 * | G6 | the person is a guest already                                 | refused (a second tab)             |
 * | G7 | 3 are on camera                                               | full                               |
 * | G8 | the seat's 3 extra units do not fit in Live's share           | full (nothing changes)             |
 * | G9 | everything holds                                              | the lowest free slot; the row, the |
 * |    |                                                               | role GUEST and the seat of 4 units |
 * | G10| the SFU refuses the permission after the commit               | the turn closes `refused`, the seat|
 * |    |                                                               | goes back, `GUEST_REFUSED`         |
 *
 * A turn ends (`turnEnd`; one function for all of them, run once because the row is closed once):
 *
 * | #  | Cause      | The person after                    | Seat            | SFU                       |
 * |----|------------|-------------------------------------|-----------------|---------------------------|
 * | E1 | left       | viewer in the same Live             | back to 1 unit  | the viewer's permission   |
 * | E2 | off        | viewer in the same Live             | back to 1 unit  | the viewer's permission   |
 * | E3 | refused    | viewer in the same Live             | back to 1 unit  | the viewer's permission   |
 * | E4 | blocked    | out of the Live                     | released        | removed                   |
 * | E5 | standing   | out of every room                   | released        | removed                   |
 * | E6 | removed    | out of the Live for good            | released        | removed                   |
 * | E7 | gone       | not in the room                     | released        | nothing to call           |
 * | E8 | ended      | the room is deleted                 | released (room) | nothing to call           |
 *
 * Time:
 *
 * | #  | Case                                                          | Outcome                            |
 * |----|---------------------------------------------------------------|------------------------------------|
 * | T1 | a guest's media session left (not replaced by a newer one)    | the tile goes at once; the turn    |
 * |    |                                                               | goes on, the seat is held          |
 * | T2 | the guest is back (the new session joins) before 30 s         | nothing happens to the turn        |
 * | T3 | 30 s without the guest in the room                            | the turn ends `gone`               |
 * | T4 | the minute reconcile finds the guest absent for 30 s          | the turn ends `gone` (an API       |
 * |    |                                                               | restart lost the timer)            |
 * | T5 | 5 s after a demotion, the person still publishes a track      | removed from the room (they rejoin |
 * |    |                                                               | as a viewer with a new ticket)     |
 *
 * Reconcile (`permissionRepair`), in both directions:
 *
 * | #  | Case                                                          | Outcome                            |
 * |----|---------------------------------------------------------------|------------------------------------|
 * | R1 | a participant can publish and has no open guest row           | demoted (and removed if it still   |
 * |    |                                                               | publishes a track)                 |
 * | R2 | an open guest row and the participant cannot publish          | repaired: the guest's permission   |
 * |    |                                                               | is set again                       |
 * | R3 | an open guest row whose seat is a viewer's                    | the seat takes the guest's kind    |
 * | R4 | the host's seat, a viewer's own                               | untouched (host rules)             |
 *
 * Blocks (`blockVictim`): `blockerId` made the block, `blockedId` received it.
 *
 * | #  | Case                                                          | Who leaves the Live                |
 * |----|---------------------------------------------------------------|------------------------------------|
 * | B1 | the host and a guest, either way                              | the guest (`blocked`)              |
 * | B2 | two guests                                                    | the one who was blocked            |
 * | B3 | a guest and a viewer, either way                              | the viewer                         |
 * | B4 | two viewers, a viewer and the host                            | nobody here (the filters of the    |
 * |    |                                                               | room, and today's rule for the host)|
 * | B5 | a person arrives with a block with a guest on camera          | the ticket answers 404             |
 */

/** Guests with the host. A technical size (what a phone draws and sends), never a limit of use. */
export const LIVE_GUESTS_MAX = 3;
/** An invitation lasts this long; the host's screen never holds an answer nobody gives. */
export const LIVE_GUEST_INVITE_MS = 60_000;
/** An offer (the preview sheet) lasts this long. */
export const LIVE_GUEST_OFFER_MS = 120_000;
/** After a decline the same person's request is dropped for this long: one person cannot fill the host's line. */
export const LIVE_GUEST_DECLINE_SILENCE_MS = 60_000;
/** A guest whose media is gone keeps the place this long. */
export const LIVE_GUEST_GONE_MS = 30_000;
/** What revoking the permission does to tracks already published is checked this long after. */
export const LIVE_GUEST_REVOKE_CHECK_MS = 5_000;
/** The requests the host's phone is sent; the others are counted (`more`). A size for the phone, not a limit of asking. */
export const LIVE_GUEST_ASKS_SHOWN = 20;
/** The protocol version of a page that knows guests. */
export const LIVE_STAGE_PROTOCOL_VERSION = 3;

export type GuestCause =
  'left' | 'off' | 'blocked' | 'standing' | 'removed' | 'gone' | 'refused' | 'ended';

/** What `guest-you.why` says when something ended, and for which cause. */
export type GuestWhy = 'declined' | 'expired' | 'refused' | 'left' | 'off' | 'gone';

export function stageOpen(input: { hostV3: boolean; onSfu: boolean; onCamera: number }): boolean {
  return input.hostV3 && input.onSfu && input.onCamera < LIVE_GUESTS_MAX;
}

/** The lowest free slot from 1 to `LIVE_GUESTS_MAX`; null when all are taken. */
export function freeSlot(taken: readonly number[]): number | null {
  for (let slot = 1; slot <= LIVE_GUESTS_MAX; slot += 1) {
    if (!taken.includes(slot)) return slot;
  }
  return null;
}

export interface GoFacts {
  offer: 'live' | 'none' | 'expired';
  attendance: { connected: boolean; kicked: boolean } | null;
  /** The start's rule for publishing, read now. */
  standingOk: boolean;
  /** A block between the person and the host, a guest or anyone connected to the room. */
  blockedWithRoom: boolean;
  /** The Live is `LIVE` and runs on the SFU. */
  onAirOnSfu: boolean;
  alreadyGuest: boolean;
}

/** G1 to G6, in the order they are checked: what stops a person going on, or null. */
export function goRefusal(facts: GoFacts): 'expired' | 'refused' | null {
  if (facts.offer !== 'live') return 'expired';
  if (!facts.attendance || !facts.attendance.connected || facts.attendance.kicked) return 'refused';
  if (!facts.standingOk) return 'refused';
  if (facts.blockedWithRoom) return 'refused';
  if (!facts.onAirOnSfu) return 'refused';
  if (facts.alreadyGuest) return 'refused';
  return null;
}

/** G7: the count of open turns, read under the stream row's lock. */
export function goHasPlace(onCamera: number): boolean {
  return onCamera < LIVE_GUESTS_MAX;
}

export interface TurnEnd {
  /** The person goes on in the Live as a viewer (else they are out of it, or it is over). */
  staysAsViewer: boolean;
  /** What the seat does: back to a viewer's, or free. */
  seat: 'viewer' | 'release';
  /** What the SFU is told: the viewer's permission, the person removed, or nothing. */
  sfu: 'demote' | 'remove' | 'none';
  /** What the person's page is told (`guest-you.why`), when they stay. */
  why: GuestWhy | null;
  /** The quiet line "<name> is off camera" goes out. */
  line: boolean;
}

/** E1 to E8: what each cause does, in one place. */
export function turnEnd(cause: GuestCause): TurnEnd {
  switch (cause) {
    case 'left':
      return { staysAsViewer: true, seat: 'viewer', sfu: 'demote', why: 'left', line: true };
    case 'off':
      return { staysAsViewer: true, seat: 'viewer', sfu: 'demote', why: 'off', line: true };
    case 'refused':
      return { staysAsViewer: true, seat: 'viewer', sfu: 'demote', why: 'refused', line: false };
    case 'blocked':
    case 'standing':
    case 'removed':
      return { staysAsViewer: false, seat: 'release', sfu: 'remove', why: null, line: true };
    case 'gone':
      return { staysAsViewer: false, seat: 'release', sfu: 'none', why: 'gone', line: true };
    case 'ended':
      return { staysAsViewer: false, seat: 'release', sfu: 'none', why: null, line: false };
  }
}

/** The seat's kind for a person in the room: a guest's is a publisher's. */
export const seatKindOf = (guest: boolean): SfuSeatKind =>
  guest ? 'LIVE_PUBLISHER' : 'LIVE_VIEWER';

/** B1 to B4: who leaves the Live when a block is made, or null when the stage changes nothing. */
export function blockVictim(input: {
  hostId: string;
  blockerId: string;
  blockedId: string;
  guestIds: ReadonlySet<string>;
}): { userId: string; wasGuest: boolean } | null {
  const { hostId, blockerId, blockedId, guestIds } = input;
  const blockerGuest = guestIds.has(blockerId);
  const blockedGuest = guestIds.has(blockedId);
  if (!blockerGuest && !blockedGuest) return null;
  if (blockerId === hostId) return blockedGuest ? { userId: blockedId, wasGuest: true } : null;
  if (blockedId === hostId) return blockerGuest ? { userId: blockerId, wasGuest: true } : null;
  if (blockerGuest && blockedGuest) return { userId: blockedId, wasGuest: true };
  // A guest and a viewer: the viewer leaves, whoever made the block.
  return blockerGuest
    ? { userId: blockedId, wasGuest: false }
    : { userId: blockerId, wasGuest: false };
}

/** R1 to R2: what a participant's permission asks of the reconcile. */
export function permissionRepair(input: {
  canPublish: boolean;
  guest: boolean;
}): 'demote' | 'repair' | null {
  if (input.canPublish && !input.guest) return 'demote';
  if (!input.canPublish && input.guest) return 'repair';
  return null;
}

/** T3 and T4: a guest absent since `since` is gone when the wait is over. */
export const guestGone = (since: Date | null, now: Date): boolean =>
  since !== null && now.getTime() - since.getTime() >= LIVE_GUEST_GONE_MS;

/** What a guest's turn is named in a report and in the export. */
export const GUEST_CAUSES: readonly GuestCause[] = [
  'left',
  'off',
  'blocked',
  'standing',
  'removed',
  'gone',
  'refused',
  'ended',
];

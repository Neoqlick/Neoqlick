import { SFU_ROOM_PREFIX } from '../../common/sfu/sfu-event.js';

/**
 * Pure rules of Videochat's rooms on the SFU. No I/O: the gateway owns the pairings in memory and
 * calls these; `videochat-media.rules.spec.ts` has one test per row of the case table in the
 * architecture ("Target design: Videochat on LiveKit").
 */

/** The path a page speaks: the older relay path, or the SFU one (`media: 'sfu'`). */
export type MediaPath = 'relay' | 'sfu';

export const pathOf = (media: 'sfu' | undefined): MediaPath => (media === 'sfu' ? 'sfu' : 'relay');

/** Fewer than two people joined the room this long after `matched`: the pairing ends. */
export const PAIR_JOIN_MS = 30_000;
/** A member whose media left and did not come back in this time ends the pairing. */
export const DROP_MS = 20_000;
/** How many times the SFU is asked at the end of the drop timer before the pairing ends anyway. */
export const DROP_CHECKS = 3;
/** A pairing whose room was not finished by the API waits this long for somebody to come back. */
export const RESTORING_MS = 60_000;
/** A room missing from the SFU's list this long ends its pairing or group. */
export const ROOM_GONE_MS = 60_000;
/** After a boot, rooms nobody owns wait this long (the 30 s resume window plus a margin). */
export const BOOT_GRACE_MS = 45_000;
/** A room made less than this long ago is never an orphan (its owner may be about to register). */
export const NEW_ROOM_GRACE_MS = 20_000;
/** How long the API remembers that a `room_finished` was its own `deleteRoom`. */
export const OWN_DELETE_MS = 60_000;
/** When the budget or the SFU refuses a pairing, the SFU pool is not paired again for this long. */
export const SFU_HOLD_MS = 5_000;
/** A seat taken or renewed now stops counting after this if nothing renews it (hours). */
export const SEAT_HOURS = 2;

/** The room of a 1:1 call: `vc_<call id>`; the id names no account and is not a reference. */
export const pairRoom = (callId: string): string => `${SFU_ROOM_PREFIX.VIDEOCHAT_PAIR}${callId}`;

/** The room of a group call: `vg_<group id>`. */
export const groupRoom = (groupId: string): string =>
  `${SFU_ROOM_PREFIX.VIDEOCHAT_GROUP}${groupId}`;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The call id of a `vc_` room, or null when it is not one of ours. */
export function callIdOfRoom(room: string): string | null {
  if (!room.startsWith(SFU_ROOM_PREFIX.VIDEOCHAT_PAIR)) return null;
  const id = room.slice(SFU_ROOM_PREFIX.VIDEOCHAT_PAIR.length);
  return UUID.test(id) ? id : null;
}

/** The group id of a `vg_` room, or null when it is not one of ours. */
export function groupIdOfRoom(room: string): string | null {
  if (!room.startsWith(SFU_ROOM_PREFIX.VIDEOCHAT_GROUP)) return null;
  const id = room.slice(SFU_ROOM_PREFIX.VIDEOCHAT_GROUP.length);
  return UUID.test(id) ? id : null;
}

/** What a contact call does given the two pages' paths (`caller` rings `callee`). */
export type ContactCallPath =
  /** Both on the SFU path: an SFU room. */
  | 'sfu'
  /** Both on the older path: as before. */
  | 'relay'
  /** The caller is on the SFU path and the callee is not: the caller is told to reload. */
  | 'upgrade-caller'
  /** The caller is on the older path and the callee is not: the caller hears `offline`. */
  | 'older-caller';

export function contactCallPath(caller: MediaPath, callee: MediaPath): ContactCallPath {
  if (caller === callee) return caller;
  return caller === 'sfu' ? 'upgrade-caller' : 'older-caller';
}

/** Whether somebody of `invitee`'s path can join a group made on `group`'s (its creator's) path. */
export const groupInviteFits = (group: MediaPath, invitee: MediaPath): boolean => group === invitee;

/** What a `participant_joined` of an identity means for a room. */
export type JoinDecision = 'confirm' | 'remove' | 'ignore';

/**
 * A join is confirmed when the identity is one the API issued for that pairing or group, and
 * removed again otherwise (not a member, revoked). After a restart the room has no memory: only a
 * revoked identity is removed while the people who are coming back are still expected; once the
 * grace is over the reconcile deletes the room, and a stranger is removed too.
 */
export function decideJoin(input: {
  membership: 'member' | 'not-member' | 'no-memory';
  revoked: boolean;
  msSinceBoot: number;
}): JoinDecision {
  if (input.revoked) return 'remove';
  if (input.membership === 'member') return 'confirm';
  if (input.membership === 'not-member') return 'remove';
  return input.msSinceBoot < BOOT_GRACE_MS ? 'ignore' : 'remove';
}

/**
 * An event older than the newest one seen for that identity changes nothing (a webhook that was
 * delayed, or LiveKit's retry of an old one). Times have a resolution of seconds: an equal time is
 * handled, in arrival order.
 */
export const isStaleEvent = (lastAt: number | undefined, eventAt: number): boolean =>
  lastAt !== undefined && eventAt < lastAt;

/** What a `participant_left` does: start the member's 20 s timer, or nothing. */
export function decideLeft(input: {
  replaced: boolean;
  stale: boolean;
  known: boolean;
  state: 'pending' | 'active' | 'ended';
  restoring: boolean;
}): 'arm' | 'ignore' {
  if (input.replaced || input.stale || !input.known) return 'ignore';
  if (input.state !== 'active' || input.restoring) return 'ignore';
  return 'arm';
}

/** What a `room_finished` does to a running pairing. */
export function decideFinished(input: {
  ownDelete: boolean;
  state: 'pending' | 'active' | 'ended';
}): 'ignore' | 'restore' {
  if (input.ownDelete || input.state !== 'active') return 'ignore';
  return 'restore';
}

/** What the end of a drop timer does once the SFU was asked. */
export function decideDrop(input: {
  state: 'pending' | 'active' | 'ended';
  restoring: boolean;
  present: boolean | 'unknown';
  checks: number;
}): 'stop' | 'end' | 'ask-again' {
  if (input.state !== 'active' || input.restoring) return 'stop';
  if (input.present === true) return 'stop';
  if (input.present === 'unknown' && input.checks < DROP_CHECKS) return 'ask-again';
  return 'end';
}

/** What the 30 s join timer does. */
export function decideJoinWindow(input: {
  state: 'pending' | 'active' | 'ended';
  joined: number;
  people: number;
}): 'stop' | 'end' {
  if (input.state !== 'active') return 'stop';
  return input.joined >= input.people ? 'stop' : 'end';
}

/**
 * What the end of the 30 s join window does once the SFU was asked: a pairing whose two people the
 * SFU lists goes on (their webhooks were lost), and one it does not list ends. If the SFU cannot be
 * asked it is asked again before the pairing ends.
 */
export function decideJoinCheck(input: {
  state: 'pending' | 'active' | 'ended';
  joined: number;
  /** How many of the pairing's people the SFU lists, or `unknown` when it could not be asked. */
  present: number | 'unknown';
  people: number;
  checks: number;
}): 'stop' | 'end' | 'ask-again' {
  if (input.state !== 'active' || input.joined >= input.people) return 'stop';
  if (input.present === 'unknown') return input.checks < DROP_CHECKS ? 'ask-again' : 'end';
  return input.present >= input.people ? 'stop' : 'end';
}

/** The ways a `media-token` request is denied. */
export type TokenDenial = 'not-in-call' | 'ending' | 'standing' | 'blocked' | 'revoked';

/** The checks of a `media-token`, in the order the architecture lists them. */
export function checkMediaToken(state: {
  /** The socket belongs to a live (or kept) pairing or group. */
  inCall: boolean;
  /** The pairing is pending, or ending. */
  ending: boolean;
  /** The account is active and not suspended in Videochat. */
  standingOk: boolean;
  /** A block exists with the partner or any member. */
  blocked: boolean;
  revoked: boolean;
}): TokenDenial | null {
  if (!state.inCall) return 'not-in-call';
  if (state.ending) return 'ending';
  if (!state.standingOk) return 'standing';
  if (state.blocked) return 'blocked';
  if (state.revoked) return 'revoked';
  return null;
}

/**
 * The rooms of ours that no pairing or group owns, to delete. Nothing in the first 45 s after a
 * boot (the calls that were running come back then), and never a room that a call waiting for its
 * second person owns, nor one made a moment ago.
 */
export function decideOrphans(input: {
  rooms: Array<{ name: string; createdAt: Date }>;
  owned: ReadonlySet<string>;
  /** Rooms of calls waiting for their second person after a restart. */
  restoring: ReadonlySet<string>;
  now: Date;
  bootedAt: number;
}): string[] {
  if (input.now.getTime() - input.bootedAt < BOOT_GRACE_MS) return [];
  return input.rooms
    .filter(
      (room) =>
        (room.name.startsWith(SFU_ROOM_PREFIX.VIDEOCHAT_PAIR) ||
          room.name.startsWith(SFU_ROOM_PREFIX.VIDEOCHAT_GROUP)) &&
        !input.owned.has(room.name) &&
        !input.restoring.has(room.name) &&
        input.now.getTime() - room.createdAt.getTime() >= NEW_ROOM_GRACE_MS,
    )
    .map((room) => room.name);
}

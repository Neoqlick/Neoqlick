import type {
  AdultApp,
  AdultCallEnd,
  AdultCallSide,
  AdultCallState,
} from '../../generated/prisma/client.js';

/**
 * Pure rules of the 1:1 video calls of Swipe and Cruising: the state machine, who may call whom,
 * the limits and the retention. Nothing here reads a clock, a table or a network: the service
 * passes the facts it read under the locks, and applies what the rules answer.
 *
 * STATE MACHINE (every row has a unit test in calls.rules.spec.ts; the same rows run against a
 * database, under concurrency, in the Calls API step). The database is the truth: a transition is
 * decided on the row as it is read under the lock, never on an event.
 *
 * | #   | State                | Event (who)                       | Outcome                                           |
 * |-----|----------------------|-----------------------------------|---------------------------------------------------|
 * | T1  | RINGING, in time     | ACCEPT (callee)                   | ACTIVE, answeredAt; room, both seats, entry gone  |
 * | T2  | RINGING, past expiry | ACCEPT / DECLINE                  | conflict (even if the sweep has not run)          |
 * | T3  | RINGING, in time     | DECLINE (callee)                  | ENDED DECLINED; entry gone                        |
 * | T4  | RINGING, in time     | CANCEL (caller)                   | ENDED CANCELLED, callerClosedAt; entry gone,      |
 * |     |                      |                                   | missed entry written                              |
 * | T5  | RINGING, past expiry | TIMEOUT (system)                  | ENDED MISSED, callerClosedAt; entry gone, missed  |
 * |     |                      |                                   | entry written                                     |
 * | T6  | RINGING, in time     | TIMEOUT (system)                  | nothing yet                                       |
 * | T7  | RINGING or ACTIVE    | BLOCK or tie ended (system)       | ENDED BLOCKED; running: room deleted, identities  |
 * |     |                      |                                   | revoked; ringing: silent to the other person (T7c)|
 * | T8  | RINGING or ACTIVE    | STANDING (system)                 | ENDED SUSPENDED; the same, and streams closed     |
 * | T7b | ENDED DECLINED,      | BLOCK / STANDING (system), in time| the caller's view closes at once (`ended`) only   |
 * |     | NOT_RUNG, or ended   |                                   | when the caller is the one; else nothing changes  |
 * |     | silently by the callee|                                  | and it ends at the ring's end                     |
 * | T7c | RINGING, in time     | BLOCK / STANDING by the callee    | ENDED BLOCKED / SUSPENDED, caller still rings     |
 * |     |                      |                                   | until the ring is over; callee told `ended`       |
 * |     |                      | BLOCK / STANDING by the caller    | ENDED, caller told `ended`, callee `cancelled` and |
 * |     |                      |                                   | a missed entry as a cancel leaves                 |
 * | T16 | RINGING, in time     | ACCEPT with a block or a standing | ENDED BLOCKED / SUSPENDED; the accept is refused  |
 * |     |                      | failure found under the lock      | as CALL_ENDED                                     |
 * | T17 | ACTIVE               | TOKEN, block or standing failure  | ENDED BLOCKED / SUSPENDED, room deleted; the      |
 * |     |                      | found under the lock              | token is refused; otherwise `allow`               |
 * | T9  | ACTIVE               | END (either party)                | ENDED HANGUP, endedBy; room deleted               |
 * | T10 | ACTIVE, 30 s, < 2 in | NOT_CONNECTED (system)            | ENDED FAILED; room deleted                        |
 * | T11 | ACTIVE               | DROPPED (system, after 20 s)      | ENDED DROPPED; room deleted                       |
 * | T19 | ACTIVE               | ROOM_FINISHED (system)            | ENDED DROPPED if both had joined, else FAILED     |
 * | T12 | ACTIVE, 2 hours      | LIMIT (system)                    | ENDED LIMIT; room deleted                         |
 * | T13 | ACTIVE, room 60 s gone| ROOM_LOST (system)               | ENDED FAILED; room deleted                        |
 * | T14 | ENDED DECLINED or    | CANCEL (caller), in time          | only the caller's view closes (callerClosedAt)    |
 * |     | NOT_RUNG             | TIMEOUT (system), past expiry     | only the caller's view closes (callerClosedAt)    |
 * | T18 | RINGING, in time     | START_FAILED (system, in the      | ENDED FAILED, callerClosedAt; entry gone; the     |
 * |     |                      | accept's transaction)             | accept is answered 503 CALL_CAPACITY              |
 * | T15 | any other            | any event                         | conflict (a user's action) or nothing (the system)|
 *
 * A block or a standing event arrives after the commit, so the transitions that hand something out
 * (accept, token) take the block and the two standings as facts read under the lock and end the call
 * themselves when one fails: a call that outlived the event can neither be accepted nor get a token.
 *
 * A wrong person for the event (accept by the caller, cancel by the callee) is `denied`: the
 * service answers it as for a person who is not a party.
 *
 * WHO MAY CALL WHOM (`decideStart`): the checks run in the spec's order and the first that fails
 * answers. Then `decideRing` says whether the callee is rung or the call ends NOT_RUNG at once; the
 * caller is told the same ("No answer" after the same 30 seconds) for every NOT_RUNG, DECLINED and
 * MISSED call (`callerView`), and what they can read of it afterwards is one value (`NO_ANSWER`).
 *
 * LOCK ORDER of a transaction that uses these rules: the pair lock, the two accounts (`lockAccounts`,
 * in id order), the person locks in id order, the block, the tie and the standings read again, the
 * call row `FOR UPDATE` and, for an accept only, last the capacity lock (the seats of the SFU, on
 * the transaction's own connection): an account's deletion holds its `users` row and then cascades
 * into `adult_calls`, so the call row can never be held while waiting for an account.
 */

/** The apps that have calls (Videochat has its own and is never here). */
export const CALL_APPS = ['SWIPE', 'CRUISING'] as const satisfies readonly AdultApp[];
export type CallApp = (typeof CALL_APPS)[number];

export const isCallApp = (app: string): app is CallApp =>
  (CALL_APPS as readonly string[]).includes(app);

/** How long a call rings. */
export const RING_SECONDS = 30;
/** How long both must have joined after an accept. */
export const CONNECT_SECONDS = 30;
/** How long a person's media may be gone before the call ends DROPPED. */
export const REJOIN_SECONDS = 20;
/** How long the room may be missing from the SFU before the call ends FAILED. */
export const ROOM_LOST_SECONDS = 60;
/** The longest a call lasts. */
export const MAX_CALL_HOURS = 2;
/** How long the log of a call is kept: nothing about a call outlives this. */
export const CALL_LOG_RETENTION_DAYS = 30;

const SECOND = 1000;
const HOUR = 60 * 60 * SECOND;
const DAY = 24 * HOUR;

export const ringExpiresAtOf = (createdAt: Date): Date =>
  new Date(createdAt.getTime() + RING_SECONDS * SECOND);

/** Set by the API when the row is made, never by a caller. */
export const logExpiresAtOf = (createdAt: Date): Date =>
  new Date(createdAt.getTime() + CALL_LOG_RETENTION_DAYS * DAY);

/** A row past its retention: the cleanup deletes it. */
export const isLogExpired = (call: Pick<CallRow, 'expiresAt'>, now: Date): boolean =>
  call.expiresAt.getTime() <= now.getTime();

/** The length of a call in seconds: derived, never stored. Null while it has not been answered and ended. */
export function callLengthSeconds(call: Pick<CallRow, 'answeredAt' | 'endedAt'>): number | null {
  if (!call.answeredAt || !call.endedAt) return null;
  return Math.max(0, Math.round((call.endedAt.getTime() - call.answeredAt.getTime()) / SECOND));
}

/** The columns the rules read. */
export interface CallRow {
  state: AdultCallState;
  endReason: AdultCallEnd | null;
  callerId: string;
  calleeId: string;
  createdAt: Date;
  ringExpiresAt: Date;
  answeredAt: Date | null;
  endedAt: Date | null;
  callerClosedAt: Date | null;
  expiresAt: Date;
}

export type CallRole = 'CALLER' | 'CALLEE';

/** Which side of the call a person is; null for anybody else (the service answers 404). */
export function roleOf(
  call: Pick<CallRow, 'callerId' | 'calleeId'>,
  userId: string,
): CallRole | null {
  if (userId === call.callerId) return 'CALLER';
  if (userId === call.calleeId) return 'CALLEE';
  return null;
}

// --- The caller-side view ------------------------------------------------------------------

/** The two ends a caller must not be able to tell from a call that was rung. */
const HIDDEN_ENDS: readonly AdultCallEnd[] = [
  'DECLINED',
  'NOT_RUNG',
  'BLOCKED',
  'SUSPENDED',
  'TIE_ENDED',
];

/**
 * An end the caller must not see before the ring is over: nothing was answered, and the callee
 * declined, was never rung, blocked the caller or lost their standing during the ring.
 */
const isHiddenEnd = (call: Pick<CallRow, 'endReason' | 'answeredAt'>): boolean =>
  call.answeredAt === null && call.endReason !== null && HIDDEN_ENDS.includes(call.endReason);

const ringOver = (call: Pick<CallRow, 'ringExpiresAt'>, now: Date): boolean =>
  now.getTime() >= call.ringExpiresAt.getTime();

/**
 * One view serves every read and check the caller makes (`GET /calls/current`, the snapshot, the
 * events, `cancel` and the one-call check of a new call). A call that ended DECLINED or NOT_RUNG, or
 * that the callee blocked, left or lost their standing during the ring (BLOCKED, SUSPENDED or
 * TIE_ENDED with nothing answered), counts as ringing for the caller until `ringExpiresAt` or until the caller cancels (which sets
 * `callerClosedAt`), whichever is first, so the caller cannot tell it from a rung call. After that,
 * for both kinds alike, there is no call. The expiry is read from the clock, not from
 * `callerClosedAt`, so a timer that has not run yet changes nothing the caller can see.
 */
export function callerView(
  call: Pick<CallRow, 'state' | 'endReason' | 'answeredAt' | 'callerClosedAt' | 'ringExpiresAt'>,
  now: Date,
): 'RINGING' | 'ACTIVE' | null {
  if (call.callerClosedAt) return null;
  if (call.state === 'ACTIVE') return 'ACTIVE';
  if (ringOver(call, now)) return null;
  if (call.state === 'RINGING') return 'RINGING';
  return isHiddenEnd(call) ? 'RINGING' : null;
}

/** The callee's view: the real state, and a call past its ring is not ringing any more. */
export function calleeView(call: CallRow, now: Date): 'RINGING' | 'ACTIVE' | null {
  if (call.state === 'ACTIVE') return 'ACTIVE';
  return call.state === 'RINGING' && !ringOver(call, now) ? 'RINGING' : null;
}

/** Whether the call counts for a person's "one call at a time", seen from their own side. */
export function countsAsOpen(call: CallRow, userId: string, now: Date): boolean {
  const role = roleOf(call, userId);
  if (role === 'CALLER') return callerView(call, now) !== null;
  if (role === 'CALLEE') return calleeView(call, now) !== null;
  return false;
}

// --- The state machine ---------------------------------------------------------------------

export type CallEvent =
  | { type: 'ACCEPT' }
  | { type: 'DECLINE' }
  | { type: 'CANCEL' }
  | { type: 'END' }
  | { type: 'TIMEOUT' }
  /** `blocker`: the side that made the block, or that left the tie (an unmatch is read as a block). */
  | { type: 'BLOCK'; blocker: CallRole }
  /** `who`: the side that can no longer take part (suspended, deactivated or deleted). */
  | { type: 'STANDING'; who: CallRole }
  /** `who`: the side that left the match or the conversation the call is on. */
  | { type: 'TIE_ENDED'; who: CallRole }
  /** `joined`: how many of the two have joined the room. */
  | { type: 'NOT_CONNECTED'; joined: number }
  | { type: 'DROPPED' }
  /** The room was finished by the SFU; `joined`: how many of the two ever joined it. */
  | { type: 'ROOM_FINISHED'; joined: number }
  | { type: 'LIMIT' }
  /** A token is asked for (the first join or a rejoin). */
  | { type: 'TOKEN' }
  /** `goneSince`: when the room was first found missing from the SFU. */
  | { type: 'ROOM_LOST'; goneSince: Date }
  /** An accept won, but the room or the seats could not be made (capacity, the SFU): the call never starts. */
  | { type: 'START_FAILED' };

/** What the service does after the row changes, in the same transaction or after the commit. */
export interface CallEffects {
  /** Create the room and reserve both seats (6 units) in one admission. */
  openRoom: boolean;
  /** Delete the room. */
  deleteRoom: boolean;
  /** Write both identities to `SfuRevocation` and remove them from the room. */
  revokeIdentities: boolean;
  /** Delete the callee's `INCOMING_CALL` entry. */
  deleteIncomingEntry: boolean;
  /** Write a `MISSED_CALL` entry for the callee. */
  writeMissedEntry: boolean;
  /** Close the streams of the suspended person (a standing event). */
  closeStreams: boolean;
}

const NO_EFFECTS: CallEffects = {
  openRoom: false,
  deleteRoom: false,
  revokeIdentities: false,
  deleteIncomingEntry: false,
  writeMissedEntry: false,
  closeStreams: false,
};

/** The change to the row: `answeredAt`, `endedAt` and `endedBy` are set from the clock and the event. */
export interface CallPatch {
  state: AdultCallState;
  endReason: AdultCallEnd | null;
  endedBy: AdultCallSide | null;
  answeredAt: Date | null;
  endedAt: Date | null;
  /** The caller's view ends with the call's end (a cancel or the timer), for the hidden kinds too. */
  callerClosedAt: Date | null;
}

export type CallDecision =
  /**
   * The row changes as `patch` says and the effects follow. `refused`: the person's own action
   * (accept, token) is answered as a call that has ended, because a block or a standing failure
   * found under the lock ended it instead.
   */
  | {
      outcome: 'apply';
      patch: CallPatch;
      effects: CallEffects;
      refused?: true;
      /** A block or a standing end: the side that made it or lost the standing. */
      actor?: CallRole;
    }
  /**
   * Only the caller's view of a call that was never rung closes. `notifyCaller`: send the caller
   * `call.ended { reason: 'ended' }` at once, as for a rung call that a block or a suspension ended,
   * so the time the ring screen lasts tells nothing; `closeStreams`: the suspended person's streams.
   */
  | {
      outcome: 'close-caller-view';
      callerClosedAt: Date;
      notifyCaller: 'ended' | null;
      closeStreams: boolean;
    }
  /** The token may be issued: nothing changes. */
  | { outcome: 'allow' }
  /** Another action won: a 409 `CALL_ENDED` for a person's action. */
  | { outcome: 'conflict' }
  /** The event is for the other side of the call: answered as for a stranger. */
  | { outcome: 'denied' }
  /** A system event that has nothing to do (yet, or any more). */
  | { outcome: 'noop' };

const end = (
  call: CallRow,
  reason: AdultCallEnd,
  by: AdultCallSide,
  now: Date,
  effects: Partial<CallEffects>,
  closeCallerView = false,
): CallDecision => ({
  outcome: 'apply',
  patch: {
    state: 'ENDED',
    endReason: reason,
    endedBy: by,
    answeredAt: call.answeredAt,
    endedAt: now,
    callerClosedAt: closeCallerView ? now : call.callerClosedAt,
  },
  effects: { ...NO_EFFECTS, ...effects },
});

/**
 * A block, a tie that ended or a standing event ends a ringing or running call. `who` is the side
 * that blocked or left, or lost the standing. During the ring it is silent to the other person: if
 * the callee is the one, the caller's view is left as a decline leaves it (it rings until the ring
 * is over); if the caller is the one, their own screen ends at once and the callee's ring stops as a
 * cancel stops it. A running call ends for both (the media stops).
 */
const endByBlockOrStanding = (
  call: CallRow,
  kind: 'BLOCK' | 'STANDING' | 'TIE_ENDED',
  who: CallRole,
  now: Date,
  refused: boolean,
): CallDecision => {
  const ringing = call.state === 'RINGING';
  const ended = end(
    call,
    kind === 'BLOCK' ? 'BLOCKED' : kind === 'TIE_ENDED' ? 'TIE_ENDED' : 'SUSPENDED',
    kind === 'STANDING' ? 'SYSTEM' : who,
    now,
    {
      deleteIncomingEntry: ringing,
      // What a cancel leaves: the callee's centre says the call was missed.
      writeMissedEntry: ringing && who === 'CALLER',
      deleteRoom: !ringing,
      revokeIdentities: !ringing,
      closeStreams: kind === 'STANDING',
    },
    // The caller's screen ends with the call only when the caller is the one (or it was running).
    ringing && who === 'CALLER',
  );
  return ended.outcome === 'apply'
    ? { ...ended, actor: who, ...(refused ? { refused: true } : {}) }
    : ended;
};

const closeView = (
  now: Date,
  notifyCaller: 'ended' | null = null,
  closeStreams = false,
): CallDecision => ({
  outcome: 'close-caller-view',
  callerClosedAt: now,
  notifyCaller,
  closeStreams,
});

/** A person's action that lost the race, or the system event that has no work. */
const lost = (event: CallEvent): CallDecision =>
  USER_EVENTS.has(event.type) ? { outcome: 'conflict' } : { outcome: 'noop' };

const USER_EVENTS = new Set<CallEvent['type']>(['ACCEPT', 'DECLINE', 'CANCEL', 'END']);

/** What the service read under the lock, again, for the transitions that hand something out. */
export interface TransitionFacts {
  /** The side that blocked the other (any app; the caller's when both did); null: no block. */
  blocker: CallRole | null;
  /** The side that is not active and in good standing in the call's app (the caller's when both); null: both are. */
  outOfStanding: CallRole | null;
  /** The match or the conversation of the call no longer exists. Its event may not have arrived yet. */
  tieGone?: boolean;
}

const CLEAR: TransitionFacts = { blocker: null, outOfStanding: null };

/**
 * What an event does to a call, read under the locks with the row locked (T1 to T17). `by` is
 * the side of the person who acted, null for the system.
 */
export function decideTransition(
  call: CallRow,
  event: CallEvent,
  by: CallRole | null,
  now: Date,
  facts: TransitionFacts = CLEAR,
): CallDecision {
  const ringing = call.state === 'RINGING';
  const active = call.state === 'ACTIVE';
  const over = ringOver(call, now);
  const hidden = call.state === 'ENDED' && isHiddenEnd(call) && call.callerClosedAt === null;

  switch (event.type) {
    case 'ACCEPT':
      if (by !== 'CALLEE') return { outcome: 'denied' };
      if (!ringing || over) return { outcome: 'conflict' };
      // The block or standing event may not have arrived yet: re-read under the lock, so a call that
      // outlived it is ended here and cannot be accepted.
      if (facts.blocker) return endByBlockOrStanding(call, 'BLOCK', facts.blocker, now, true);
      if (facts.outOfStanding) {
        return endByBlockOrStanding(call, 'STANDING', facts.outOfStanding, now, true);
      }
      // Who left is not known here: silent for the caller, as the callee's leaving is.
      if (facts.tieGone) return endByBlockOrStanding(call, 'TIE_ENDED', 'CALLEE', now, true);
      return {
        outcome: 'apply',
        patch: {
          state: 'ACTIVE',
          endReason: null,
          endedBy: null,
          answeredAt: now,
          endedAt: null,
          callerClosedAt: call.callerClosedAt,
        },
        effects: { ...NO_EFFECTS, openRoom: true, deleteIncomingEntry: true },
      };
    case 'DECLINE':
      if (by !== 'CALLEE') return { outcome: 'denied' };
      if (!ringing || over) return { outcome: 'conflict' };
      return end(call, 'DECLINED', 'CALLEE', now, { deleteIncomingEntry: true });
    case 'CANCEL':
      if (by !== 'CALLER') return { outcome: 'denied' };
      if (ringing && !over) {
        return end(
          call,
          'CANCELLED',
          'CALLER',
          now,
          { deleteIncomingEntry: true, writeMissedEntry: true },
          true,
        );
      }
      // A call that was never rung is still ringing for the caller: the cancel closes that view.
      if (hidden && !over) return closeView(now);
      return { outcome: 'conflict' };
    case 'TIMEOUT':
      if (ringing && over) {
        return end(
          call,
          'MISSED',
          'SYSTEM',
          now,
          { deleteIncomingEntry: true, writeMissedEntry: true },
          true,
        );
      }
      if (hidden && over) return closeView(now);
      return { outcome: 'noop' };
    case 'BLOCK':
    case 'STANDING':
    case 'TIE_ENDED': {
      const who = event.type === 'BLOCK' ? event.blocker : event.who;
      // A ring that is over but not yet ended by the timer is a missed call first, for a rung call
      // and a never-rung one alike, so the two behave the same in that window.
      if ((ringing || hidden) && over)
        return decideTransition(call, { type: 'TIMEOUT' }, null, now);
      if (ringing || active) return endByBlockOrStanding(call, event.type, who, now, false);
      // Never rung, declined, or already ended silently by the callee: the caller's screen ends
      // now only when the caller is the one who blocked or lost their standing; otherwise it
      // keeps ringing until the ring is over, as it does for a decline.
      if (hidden && who === 'CALLER') return closeView(now, 'ended', event.type === 'STANDING');
      return { outcome: 'noop' };
    }
    case 'TOKEN':
      if (by === null) return { outcome: 'denied' };
      if (!active) return { outcome: 'conflict' };
      if (facts.blocker) return endByBlockOrStanding(call, 'BLOCK', facts.blocker, now, true);
      if (facts.outOfStanding) {
        return endByBlockOrStanding(call, 'STANDING', facts.outOfStanding, now, true);
      }
      if (facts.tieGone) return endByBlockOrStanding(call, 'TIE_ENDED', 'CALLEE', now, true);
      return { outcome: 'allow' };
    case 'END':
      if (by === null) return { outcome: 'denied' };
      if (!active) return lost(event);
      return end(call, 'HANGUP', by, now, {
        deleteRoom: true,
      });
    case 'NOT_CONNECTED': {
      if (!active || !call.answeredAt) return lost(event);
      const waited = now.getTime() - call.answeredAt.getTime();
      if (event.joined >= 2 || waited < CONNECT_SECONDS * SECOND) return { outcome: 'noop' };
      return end(call, 'FAILED', 'SYSTEM', now, { deleteRoom: true });
    }
    case 'DROPPED':
      if (!active) return lost(event);
      return end(call, 'DROPPED', 'SYSTEM', now, { deleteRoom: true });
    case 'ROOM_FINISHED':
      if (!active) return lost(event);
      // Fewer than two ever joined: the call never connected, not a drop.
      return end(call, event.joined >= 2 ? 'DROPPED' : 'FAILED', 'SYSTEM', now, {
        deleteRoom: true,
      });
    case 'LIMIT': {
      if (!active || !call.answeredAt) return lost(event);
      if (now.getTime() - call.answeredAt.getTime() < MAX_CALL_HOURS * HOUR) {
        return { outcome: 'noop' };
      }
      return end(call, 'LIMIT', 'SYSTEM', now, { deleteRoom: true });
    }
    case 'START_FAILED':
      // Taken in the same transaction as the accept, so the row is still RINGING and in time.
      if (!ringing) return { outcome: 'conflict' };
      // Both were told live, so the caller may be shown FAILED (`shownEnd`); the ring is over for them.
      return end(call, 'FAILED', 'SYSTEM', now, { deleteIncomingEntry: true }, true);
    case 'ROOM_LOST': {
      if (!active) return lost(event);
      if (now.getTime() - event.goneSince.getTime() < ROOM_LOST_SECONDS * SECOND) {
        return { outcome: 'noop' };
      }
      return end(call, 'FAILED', 'SYSTEM', now, { deleteRoom: true });
    }
  }
}

// --- Who may call whom ---------------------------------------------------------------------

/** The limits of a caller. The first is the route's own throttle (10 starts a minute). */
export const CALL_LIMITS = {
  startsPerMinute: 10,
  perDay: 20,
  perHour: 5,
  /** Three to one person in an hour: this also covers a callee who never answers, so no rule of its own. */
  perHourToSamePerson: 3,
} as const;

/** Everything `decideStart` reads, taken by the service under the locks. */
export interface StartFacts {
  /** The caller entered the app, has its current terms and a name, and is not suspended there. */
  callerStanding: boolean;
  /** The tie is a living match or conversation of the app, and the caller is a party of it. */
  tieLiving: boolean;
  /** A block in either direction. */
  blocked: boolean;
  /** Both people have sent at least one message in the tie. */
  bothHaveWritten: boolean;
  /** The caller has a call open as the caller sees it (`countsAsOpen`). */
  callerHasOpenCall: boolean;
  /** Calls the caller started in the last 24 hours, in the last hour, and in the last hour to this person. */
  startedDay: number;
  startedHour: number;
  startedHourToCallee: number;
}

export type StartDecision =
  /** The app's own gate answers (not entered, old terms, no name, suspended). */
  | 'CALLER_NOT_ALLOWED'
  /** 404, the same for a tie that is not the caller's, ended, left or blocked. */
  | 'NOT_FOUND'
  /** 409 CALL_NOT_AVAILABLE: no call to someone who has not answered. */
  | 'NOT_AVAILABLE'
  /** 409 CALL_IN_PROGRESS. */
  | 'IN_PROGRESS'
  /** 429. */
  | 'RATE_LIMITED'
  | 'OK';

/**
 * Why a caller is not let in: the service answers each with the app gate's own code, so the page
 * can send the person to the terms, the entry or the name.
 */
export type CallerGate = 'OK' | 'NOT_ENTERED' | 'OLD_TERMS' | 'NO_NAME' | 'SUSPENDED';

/** What the account and the app profile say about a person, read under the locks. */
export interface PersonEntry {
  /** The account is active. */
  active: boolean;
  /** Their profile in the app; null: never entered. */
  profile: { termsVersion: string; name: string | null; suspended: boolean } | null;
}

/** The caller's gate in the call's app: the checks of the app's own gate, in its order. */
export function callerGate(entry: PersonEntry, currentTerms: string): CallerGate {
  if (!entry.active) return 'SUSPENDED';
  if (!entry.profile) return 'NOT_ENTERED';
  if (entry.profile.termsVersion !== currentTerms) return 'OLD_TERMS';
  if (entry.profile.suspended) return 'SUSPENDED';
  if (!entry.profile.name) return 'NO_NAME';
  return 'OK';
}

/** The eligibility checks of `POST /calls`, in the spec's order: the first that fails answers. */
export function decideStart(facts: StartFacts): StartDecision {
  if (!facts.callerStanding) return 'CALLER_NOT_ALLOWED';
  if (!facts.tieLiving || facts.blocked) return 'NOT_FOUND';
  if (!facts.bothHaveWritten) return 'NOT_AVAILABLE';
  if (facts.callerHasOpenCall) return 'IN_PROGRESS';
  if (
    facts.startedDay >= CALL_LIMITS.perDay ||
    facts.startedHour >= CALL_LIMITS.perHour ||
    facts.startedHourToCallee >= CALL_LIMITS.perHourToSamePerson
  ) {
    return 'RATE_LIMITED';
  }
  return 'OK';
}

export interface RingFacts {
  /** The callee's `callsOn` of the app. */
  calleeCallsOn: boolean;
  /** The callee has the app's current terms. */
  calleeTermsCurrent: boolean;
  /** The callee is suspended in the app (own or shared) or deactivated. */
  calleeSuspended: boolean;
  /** The callee has a call open (`countsAsOpen`, seen from their side). */
  calleeBusy: boolean;
}

/**
 * Whether the callee is rung. Everything that is not a ring ends the call NOT_RUNG at once, with no
 * entry, no push and no event for the callee; the caller cannot tell the cases apart and the log
 * keeps only NOT_RUNG. A callee with no open page and no push device is not one of these: they are
 * rung and the call ends MISSED.
 */
export function decideRing(facts: RingFacts): 'RING' | 'NOT_RUNG' {
  if (
    !facts.calleeCallsOn ||
    !facts.calleeTermsCurrent ||
    facts.calleeSuspended ||
    facts.calleeBusy
  ) {
    return 'NOT_RUNG';
  }
  return 'RING';
}

// --- What a report keeps -------------------------------------------------------------------

/**
 * The facts of a call a report copies when it is made, so they outlive the call's 30 days. The
 * team reads them, so the reason is the true one; if a copy is ever shown to the reporter, its
 * reason goes through `shownEnd` first.
 */
export interface CallInfo {
  app: CallApp;
  role: CallRole;
  startedAt: string;
  answeredAt: string | null;
  endedAt: string | null;
  endReason: AdultCallEnd | null;
}

/** An end reason as a person may read it: `NO_ANSWER` and `ENDED` say nothing of why. */
export type CallEndShown =
  | Exclude<AdultCallEnd, 'DECLINED' | 'NOT_RUNG' | 'BLOCKED' | 'SUSPENDED' | 'TIE_ENDED'>
  | 'NO_ANSWER'
  | 'ENDED';

export interface ShownEnd {
  endReason: CallEndShown | null;
  endedAt: Date | null;
}

/**
 * Everything a person is shown of how a call ended (their export, and any copy shown to them),
 * decided from the row, not from the reason alone, because the reason and the time of the end both
 * give the case away. Null: the call does not exist for this person.
 * - The caller of a call that was never answered always reads `NO_ANSWER`, whatever the true end
 *   (declined, not rung, missed, cancelled, blocked, suspended; a call that FAILED to start was
 *   told to both live and is shown as FAILED), at the moment their own screen
 *   ended: `callerClosedAt` (their cancel, the timer, or a block or suspension during the ring), or
 *   `ringExpiresAt` for a call that is past its ring and not closed yet. The raw `endedAt` is
 *   never shown to them: it is when the callee declined, or when the call was not rung.
 * - After an answer, and for the callee, the reason passes through except that BLOCKED and
 *   SUSPENDED are one generic `ENDED` (silent to the other person, as the live page's
 *   `call.ended` with `ended` is); the callee never saw a call that was not rung, so it is null.
 * Only the team's reads (the admin page of a person, the log itself) keep the true reason.
 */
export function shownEnd(
  call: Pick<
    CallRow,
    'state' | 'endReason' | 'answeredAt' | 'endedAt' | 'callerClosedAt' | 'ringExpiresAt'
  >,
  role: CallRole,
  now: Date,
): ShownEnd | null {
  // The export reads the caller's calls through the caller-side view: a call still ringing for the
  // caller (rung, declined or never rung alike) is open, with nothing to show yet.
  if (role === 'CALLER' && callerView(call, now) !== null)
    return { endReason: null, endedAt: null };
  // A ring that is over and not yet ended by the timer (its lag, or a restart) reads for the caller
  // as a hidden call does, so a rung call and a hidden one never differ: the end of the ring.
  if (role === 'CALLER' && call.state === 'RINGING') {
    return { endReason: 'NO_ANSWER', endedAt: call.callerClosedAt ?? call.ringExpiresAt };
  }
  if (call.state !== 'ENDED' || call.endReason === null) return { endReason: null, endedAt: null };
  if (role === 'CALLEE' && call.endReason === 'NOT_RUNG') return null;
  // A call that failed to start (capacity, the SFU) was told live to both: FAILED passes through.
  if (role === 'CALLER' && call.answeredAt === null && call.endReason !== 'FAILED') {
    return {
      endReason: 'NO_ANSWER',
      endedAt: call.callerClosedAt ?? (isHiddenEnd(call) ? call.ringExpiresAt : call.endedAt),
    };
  }
  const reason = call.endReason;
  const generic = reason === 'BLOCKED' || reason === 'SUSPENDED' || reason === 'TIE_ENDED';
  // The callee of a ring the caller ended by their own block, suspension or leaving was told it was
  // cancelled, as for a cancel: the caller's screen and the end are the same instant.
  if (
    role === 'CALLEE' &&
    generic &&
    call.answeredAt === null &&
    call.callerClosedAt !== null &&
    call.endedAt !== null &&
    call.callerClosedAt.getTime() === call.endedAt.getTime()
  ) {
    return { endReason: 'CANCELLED', endedAt: call.endedAt };
  }
  return { endReason: generic ? 'ENDED' : (reason as CallEndShown), endedAt: call.endedAt };
}

/**
 * `callInfo` of a report, from the reporter's side, with the true end reason (the team reads it).
 * Nothing else of the call is copied. Null for a person who is not a party, an app with no calls
 * and a call the reporter never saw (a NOT_RUNG call, for the callee).
 */
export function buildCallInfo(
  call: Pick<
    CallRow,
    'callerId' | 'calleeId' | 'createdAt' | 'answeredAt' | 'endedAt' | 'endReason'
  > & {
    app: AdultApp;
  },
  reporterId: string,
): CallInfo | null {
  const role = roleOf(call, reporterId);
  if (!role || !isCallApp(call.app)) return null;
  if (role === 'CALLEE' && call.endReason === 'NOT_RUNG') return null;
  return {
    app: call.app,
    role,
    startedAt: call.createdAt.toISOString(),
    answeredAt: call.answeredAt?.toISOString() ?? null,
    endedAt: call.endedAt?.toISOString() ?? null,
    endReason: call.endReason,
  };
}

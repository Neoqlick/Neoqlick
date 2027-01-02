/**
 * The life of a call as its page sees it: who is ringing, who answered, what ended it. The
 * database is the truth and the events are hints, so every path that is not "the server told us"
 * (a stream that was closed, a phone that was locked) comes back here as a snapshot of
 * `GET /calls/current`. Pure: the page feeds it, a test drives it.
 */
import type { CallEvent, CallError, CallRole, OpenCall } from './calls';

/** How a call ended for this page, in the words the screen has for it. */
export type EndKind =
  /** The caller: nobody answered. It is also what a decline, a busy person and a switch off look like. */
  | 'noAnswer'
  /** The callee: the ring ran out. */
  | 'missed'
  /** The callee: the caller gave up. */
  | 'cancelled'
  /** Over: hung up, or ended by the server (the reason is never said). */
  | 'ended'
  | 'failed'
  /** The page was opened for a call that is not there any more. */
  | 'gone'
  /** The same person opened the call in another window. */
  | 'replaced'
  /** Starting: the person is in another call. */
  | 'busy'
  | 'later'
  | 'unavailable'
  | 'notAllowed';

export type CallState =
  | { phase: 'loading' }
  /** The caller pressed the button: the start is on its way. */
  | { phase: 'starting' }
  /** `mine`: this window started the call. Another window of the caller only shows it ringing. */
  | { phase: 'calling'; id: string; ringExpiresAt: string; mine: boolean }
  /** The callee, on the page a push opened: Accept and Decline are here. */
  | { phase: 'ringing'; id: string; ringExpiresAt: string }
  | { phase: 'connecting'; id: string; role: CallRole }
  | { phase: 'live'; id: string; role: CallRole }
  /**
   * The call is active and this window did not answer or start it: another device (or tab) of the
   * person did. Nothing is opened until the person says "join here".
   */
  | { phase: 'elsewhere'; id: string; role: CallRole }
  /** `id` is the call that ended, when there was one: it can still be reported. */
  | {
      phase: 'ended';
      reason: EndKind;
      id?: string;
      /** The call had been answered: it can be reported. */
      answered?: true;
      elsewhere?: { tieId: string };
    };

export type CallAction =
  /** `mine`: this window answered or started that call (the mark it left in its own tab). */
  | { type: 'open'; current: OpenCall | null; tieId: string; start: boolean; mine: boolean }
  /** The start was refused as "busy" and the server says which call is open. */
  | { type: 'resume'; current: OpenCall; tieId: string; mine: boolean }
  /** "Join here": this window takes a call that is active on another device. */
  | { type: 'join' }
  | { type: 'started'; id: string; ringExpiresAt: string }
  | { type: 'startFailed'; error: CallError }
  | { type: 'event'; event: CallEvent; tieId: string; mine?: boolean }
  /** This person accepted and the server said yes. */
  | { type: 'acceptedByMe' }
  /** The media is joined and the other person is there. */
  | { type: 'joined' }
  /** This person hung up (or the room ended for good). */
  | { type: 'hungUp' }
  | { type: 'lost'; why: 'replaced' | 'ended' | 'failed' }
  /** A call action says the call is over, or not there (or could not be made: `reason`). */
  | { type: 'over'; reason?: EndKind };

/** What a refused call action means for the screen. */
export const endKindOf: Record<CallError, EndKind> = {
  busy: 'busy',
  later: 'later',
  unavailable: 'unavailable',
  ended: 'gone',
  notAllowed: 'notAllowed',
  failed: 'unavailable',
};

/** A state that is still a call, as opposed to one that is over or not yet begun. */
export function inCall(state: CallState): boolean {
  return (
    state.phase === 'calling' ||
    state.phase === 'ringing' ||
    state.phase === 'connecting' ||
    state.phase === 'live'
  );
}

/** The call's id while it has one. */
export function callIdOf(state: CallState): string | null {
  return 'id' in state ? (state.id ?? null) : null;
}

/** The end of what the state was: the call's id goes with it, for a report after the hang-up. */
const ended = (reason: EndKind, from?: CallState): CallState => {
  const id = from ? callIdOf(from) : null;
  if (!id) return { phase: 'ended', reason };
  const answered =
    from?.phase === 'connecting' || from?.phase === 'live' || from?.phase === 'elsewhere';
  return answered ? { phase: 'ended', reason, id, answered } : { phase: 'ended', reason, id };
};

/** An active call is this window's only when it answered or started it. */
const answered = (call: { id: string; role: CallRole }, mine: boolean): CallState =>
  mine
    ? { phase: 'connecting', id: call.id, role: call.role }
    : { phase: 'elsewhere', id: call.id, role: call.role };

function fromOpen(call: OpenCall, mine: boolean): CallState {
  if (call.state === 'ACTIVE') return answered(call, mine);
  return call.role === 'CALLER'
    ? { phase: 'calling', id: call.id, ringExpiresAt: call.ringExpiresAt, mine }
    : { phase: 'ringing', id: call.id, ringExpiresAt: call.ringExpiresAt };
}

/** What the page shows when it is opened, from the server's own read of the person's open call. */
function open(action: Extract<CallAction, { type: 'open' }>): CallState {
  const { current, tieId, start, mine } = action;
  if (current && current.tieId === tieId) return fromOpen(current, mine);
  // Another call is open: starting a new one would be refused, and a push for this one is late.
  if (current) {
    return start
      ? { phase: 'ended', reason: 'busy', elsewhere: { tieId: current.tieId } }
      : ended('gone');
  }
  return start ? { phase: 'starting' } : ended('gone');
}

/** What the end of a call says, for the side that is reading it. */
function endedBy(
  state: CallState,
  reason: Extract<CallEvent, { type: 'ended' }>['reason'],
): CallState {
  if (state.phase === 'calling') {
    // The caller is never told why: "missed" and "ended" (their own block) read the same way.
    return ended(
      reason === 'failed' ? 'failed' : reason === 'missed' ? 'noAnswer' : 'ended',
      state,
    );
  }
  if (state.phase === 'ringing') {
    if (reason === 'cancelled') return ended('cancelled', state);
    if (reason === 'missed') return ended('missed', state);
    return ended(reason === 'failed' ? 'failed' : 'ended', state);
  }
  return ended(reason === 'failed' ? 'failed' : 'ended', state);
}

export function reduce(state: CallState, action: CallAction): CallState {
  switch (action.type) {
    case 'resume':
      return state.phase === 'starting'
        ? open({
            type: 'open',
            current: action.current,
            tieId: action.tieId,
            start: true,
            mine: action.mine,
          })
        : state;
    case 'join':
      return state.phase === 'elsewhere'
        ? { phase: 'connecting', id: state.id, role: state.role }
        : state;
    case 'open':
      // Only the first read decides: a second one (a page drawn twice in development) that comes
      // after the start must not begin again.
      return state.phase === 'loading' ? open(action) : state;
    case 'started':
      return state.phase === 'starting'
        ? { phase: 'calling', id: action.id, ringExpiresAt: action.ringExpiresAt, mine: true }
        : state;
    case 'startFailed':
      return state.phase === 'starting' ? ended(endKindOf[action.error]) : state;
    case 'acceptedByMe':
      return state.phase === 'ringing'
        ? { phase: 'connecting', id: state.id, role: 'CALLEE' }
        : state;
    case 'joined':
      return state.phase === 'connecting' ? { ...state, phase: 'live' } : state;
    case 'hungUp':
      return inCall(state) ||
        state.phase === 'loading' ||
        state.phase === 'starting' ||
        state.phase === 'elsewhere'
        ? ended('ended', state)
        : state;
    case 'lost':
      return inCall(state) ? ended(action.why, state) : state;
    case 'over':
      return inCall(state) || state.phase === 'elsewhere'
        ? ended(action.reason ?? 'ended', state)
        : state;
    case 'event':
      return onEvent(state, action.event, action.tieId, action.mine !== false);
  }
}

function onEvent(state: CallState, event: CallEvent, tieId: string, mine: boolean): CallState {
  if (state.phase === 'loading' || state.phase === 'ended') return state;
  if (event.type === 'snapshot') {
    const call = event.call;
    if (state.phase === 'starting') {
      // The answer to the start was lost on the way: the snapshot has the call.
      return call && call.tieId === tieId && call.role === 'CALLER'
        ? fromOpen(call, call.state === 'RINGING')
        : state;
    }
    if (!call) return readNull(state);
    if (callIdOf(state) !== call.id) return ended('ended', state);
    // The same call: ringing and now answered is the only change a snapshot can bring.
    if (call.state === 'ACTIVE' && (state.phase === 'calling' || state.phase === 'ringing')) {
      // A caller's window owns the call only when it started it.
      return answered(call, state.phase === 'calling' ? state.mine : mine);
    }
    return state;
  }
  if (callIdOf(state) !== event.id) return state;
  switch (event.type) {
    case 'accepted':
      return state.phase === 'calling'
        ? answered({ id: state.id, role: 'CALLER' }, state.mine)
        : state;
    case 'ended':
      return endedBy(state, event.reason);
    default:
      return state;
  }
}

/** A snapshot with no open call: the call is over, and the page missed how. */
function readNull(state: CallState): CallState {
  if (state.phase === 'calling') return ended('noAnswer', state);
  if (state.phase === 'ringing') return ended('missed', state);
  return ended('ended', state);
}

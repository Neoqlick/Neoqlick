/**
 * Video calls from a Swipe match or a Cruising conversation: the names, the addresses and the
 * events the website shares between the ring, the call page and the routes. Pure functions with no
 * `server-only` and no env module: the components, the routes and the tests all use them.
 */

/** The two apps a call can be made in. The app is the route's folder, never a value of the browser. */
export const CALL_APPS = ['swipe', 'cruising'] as const;
export type CallApp = (typeof CALL_APPS)[number];

/** The API's name of each app. */
export const CALL_API_APP = { swipe: 'SWIPE', cruising: 'CRUISING' } as const;

/** How long a call rings before it is a missed one. */
export const RING_SECONDS = 30;

/** A stream of events is closed after this long hidden, and opened again when the page is seen. */
export const HIDDEN_CLOSE_MS = 60_000;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isCallId = (value: unknown): value is string =>
  typeof value === 'string' && UUID.test(value);

export type CallRole = 'CALLER' | 'CALLEE';

/** The person's one open call in an app (`GET /calls/current`, and the snapshot of the stream). */
export type OpenCall = {
  id: string;
  tieId: string;
  role: CallRole;
  state: 'RINGING' | 'ACTIVE';
  /** The other person's name in that app, as its chat shows it. */
  name: string | null;
  ringExpiresAt: string;
  answeredAt: string | null;
};

/** Why a call ended, as the events say it: coarse, never who did it and never a block. */
export type EndedReason = 'cancelled' | 'missed' | 'ended' | 'failed';

export type CallEvent =
  | { type: 'snapshot'; call: OpenCall | null }
  | { type: 'ringing'; id: string; tieId: string; name: string; ringExpiresAt: string }
  | { type: 'state'; id: string }
  | { type: 'accepted'; id: string }
  | { type: 'ended'; id: string; reason: EndedReason };

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown): value is string => typeof value === 'string';
const callId = (value: unknown): value is string => text(value) && isCallId(value);
const reasons: readonly unknown[] = ['cancelled', 'missed', 'ended', 'failed'];

/** An open call as the API or the stream says it, or null when it is not one (plain checks: no schema library in the browser). */
function readOpenCall(value: unknown): OpenCall | null {
  if (!isObject(value)) return null;
  const { id, tieId, role, state, name, ringExpiresAt, answeredAt } = value;
  if (!callId(id) || !callId(tieId) || !text(ringExpiresAt)) return null;
  if (role !== 'CALLER' && role !== 'CALLEE') return null;
  if (state !== 'RINGING' && state !== 'ACTIVE') return null;
  if (name !== null && !text(name)) return null;
  if (answeredAt !== null && !text(answeredAt)) return null;
  return { id, tieId, role, state, name, ringExpiresAt, answeredAt };
}

/** One event of the stream, or null for a name we do not know or data that is not what it says. */
export function parseCallEvent(name: string, data: string): CallEvent | null {
  let json: unknown;
  try {
    json = JSON.parse(data);
  } catch {
    return null;
  }
  if (!isObject(json)) return null;
  switch (name) {
    case 'call.snapshot': {
      if (json.call === null) return { type: 'snapshot', call: null };
      const call = readOpenCall(json.call);
      return call ? { type: 'snapshot', call } : null;
    }
    case 'call.ringing': {
      const { id, tieId, name: who, ringExpiresAt } = json;
      return callId(id) && callId(tieId) && text(who) && text(ringExpiresAt)
        ? { type: 'ringing', id, tieId, name: who, ringExpiresAt }
        : null;
    }
    case 'call.state':
      return callId(json.id) ? { type: 'state', id: json.id } : null;
    case 'call.accepted':
      return callId(json.id) ? { type: 'accepted', id: json.id } : null;
    case 'call.ended': {
      const { id, reason } = json;
      return callId(id) && reasons.includes(reason)
        ? { type: 'ended', id, reason: reason as EndedReason }
        : null;
    }
    default:
      return null;
  }
}

/**
 * Reads the frames of a server-sent stream as they arrive in chunks: `event:` and `data:` lines
 * ended by a blank line, comment lines (the keep-alive) ignored. Returns what is left unread.
 */
export function readFrames(buffer: string, onFrame: (name: string, data: string) => void): string {
  const text = buffer.replaceAll('\r\n', '\n');
  const parts = text.split('\n\n');
  const rest = parts.pop() ?? '';
  for (const part of parts) {
    let name = 'message';
    const data: string[] = [];
    for (const line of part.split('\n')) {
      if (line.startsWith(':')) continue;
      if (line.startsWith('event:')) name = line.slice(6).trim();
      else if (line.startsWith('data:')) data.push(line.slice(5).trimStart());
    }
    if (data.length > 0) onFrame(name, data.join('\n'));
  }
  return rest;
}

/** Whole seconds left of a ring, never below zero. */
export function secondsLeft(ringExpiresAt: string, now: number): number {
  const end = Date.parse(ringExpiresAt);
  if (!Number.isFinite(end)) return 0;
  return Math.max(0, Math.ceil((end - now) / 1000));
}

/**
 * An address inside an app, as the page on its own host says it (`/{locale}/matches/…`) or on the
 * app host, where the app's folder stays (`/{locale}/swipe/matches/…`).
 */
function appUrl(app: CallApp, locale: string, ownHost: boolean, rest: string): string {
  return ownHost ? `/${locale}${rest}` : `/${locale}/${app}${rest}`;
}

/** The folder of the conversation in each app. */
const TIE_FOLDER = { swipe: 'matches', cruising: 'messages' } as const;

/** The call page of a match or conversation (`/matches/<id>/call`, `/messages/<id>/call`). */
export function callPageHref(
  app: CallApp,
  locale: string,
  tieId: string,
  ownHost: boolean,
  options: { start?: boolean } = {},
): string {
  const path = appUrl(app, locale, ownHost, `/${TIE_FOLDER[app]}/${tieId}/call`);
  return options.start ? `${path}?new=1` : path;
}

/** The chat the call page goes back to. */
export function chatHref(app: CallApp, locale: string, tieId: string, ownHost: boolean): string {
  return appUrl(app, locale, ownHost, `/${TIE_FOLDER[app]}/${tieId}`);
}

/** The route handler of the app's event stream (the BFF: the browser never calls the API). */
export function callEventsEndpoint(app: CallApp, locale: string, ownHost: boolean): string {
  return appUrl(app, locale, ownHost, '/api/calls/events');
}

/** Whether an address is a call page (`/…/matches/<id>/call`, `/…/messages/<id>/call`). */
export function isCallPath(pathname: string): boolean {
  return /\/(?:matches|messages)\/[^/]+\/call\/?$/.test(pathname);
}

/** Why a call action did not work, told to the page without saying more than it may. */
export type CallError =
  /** You are in another call. */
  | 'busy'
  /** Three calls in an hour were not answered: wait (the reason is not told). */
  | 'later'
  /** The media server has no room, or is not there. */
  | 'unavailable'
  /** The call is over. */
  | 'ended'
  /** The conversation is not there, or there is nobody to call. */
  | 'notAllowed'
  | 'failed';

export type CallResult<T extends object = object> =
  ({ ok: true } & T) | { ok: false; error: CallError };

/** What the API's refusal of a call action means for the page. */
export function callErrorOf(
  status: number,
  code: string | undefined,
  /** What a 404 means: a call that is gone, or (starting one) a conversation that is not there. */
  missing: CallError = 'ended',
): CallError {
  if (status === 429) return 'later';
  if (status === 503) return 'unavailable';
  if (status === 409 && code === 'CALL_IN_PROGRESS') return 'busy';
  if (status === 409 && code === 'CALL_ENDED') return 'ended';
  if (status === 409 && code === 'CALL_NOT_AVAILABLE') return 'notAllowed';
  if (status === 404) return missing;
  if (status === 403 || status === 409) return 'notAllowed';
  return 'failed';
}

/** The Server Actions a call screen is given by its page (the app is the page's own folder). */
export type CallActions = {
  start: (input: { tieId: string }) => Promise<CallResult<{ id: string; ringExpiresAt: string }>>;
  accept: (input: { id: string }) => Promise<CallResult>;
  decline: (input: { id: string }) => Promise<CallResult>;
  cancel: (input: { id: string }) => Promise<CallResult>;
  end: (input: { id: string }) => Promise<CallResult>;
  block: (input: { id: string }) => Promise<CallResult>;
  token: (input: { id: string }) => Promise<CallResult<{ url: string; token: string }>>;
  report: (input: {
    id: string;
    reason: string;
    details?: string;
    block?: boolean;
  }) => Promise<CallResult>;
  current: () => Promise<CallResult<{ call: OpenCall | null }>>;
};

/** Where a tab remembers the call it answered or started. */
const MARK_KEY = 'nq-call-mine';

/**
 * A tab marks the call it answered or started (its own storage: another tab, another device and a
 * window opened by a push all start without the mark). Without it an active call is somebody else's
 * to join: this window opens no camera for it.
 */
export function markCall(id: string): void {
  try {
    window.sessionStorage.setItem(MARK_KEY, id);
  } catch {
    // No storage: the page then asks before it opens anything.
  }
}

/** Whether this tab answered or started that call. */
export function isMarked(id: string): boolean {
  try {
    return window.sessionStorage.getItem(MARK_KEY) === id;
  } catch {
    return false;
  }
}

/**
 * How long a ring has left, in milliseconds, read at the moment it arrives. A device clock that is
 * off (a minute or an hour) must not show a ring over before it began or last for an hour: a time
 * that cannot be a ring of this length is a wrong clock, and the ring is then counted from its
 * arrival, whole. The server's own end, and a question to it when the count is done, decide the rest.
 */
export function ringMsLeft(ringExpiresAt: string, now: number, fresh: boolean): number {
  const whole = RING_SECONDS * 1000;
  const end = Date.parse(ringExpiresAt);
  if (fresh || !Number.isFinite(end)) return whole;
  const left = end - now;
  return left > 0 && left <= whole ? left : whole;
}

/** What a promise gives, or null when it takes longer than `ms`: a hang-up never waits for a network. */
export async function within<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The stage of a Swipe Live: the people on camera next to the host, who asked to join, who was
 * invited, and where the page itself stands. Pure: what the socket says may be anything, and an API
 * that does not speak protocol 3 says none of it, which leaves the page as it always was.
 */

/** The most people on camera next to the host (the API's constant; a page never needs it to ask). */
export const LIVE_GUESTS_MAX = 3;
/** How long the host's "Off camera" stays on a tile after a tap. */
export const LIVE_OFF_BUTTON_MS = 4_000;
/** How long "Not now" stays in the line above the comment box. */
export const LIVE_NOT_NOW_MS = 5_000;
/** How long "Go live" waits for the server's answer before the page goes back to watching. */
export const LIVE_GO_WAIT_MS = 15_000;
/**
 * The API takes a person who still publishes out of the media room some 5 seconds after their turn
 * ended: within this long after the turn, that is no removal from the Live, and the page joins back.
 */
export const LIVE_OFF_AIR_MS = 15_000;
/** How long a short word about a refused request stays where the room's errors show. */
export const LIVE_GUEST_ERROR_MS = 6_000;

/**
 * The short word for what the API refused about the stage, which names no cause: the stage is full,
 * or it did not work (anything else, and a comment that is no longer there).
 */
export function guestErrorKey(code: unknown): 'guest.full' | 'guest.refused' | null {
  if (code === 'GUEST_FULL') return 'guest.full';
  if (code === 'GUEST_REFUSED' || code === 'COMMENT_GONE') return 'guest.refused';
  return null;
}

/** How long a page that was given the guest's grant waits for the server to tell it so. */
export const LIVE_PERMISSION_WAIT_MS = 10_000;

export type StageState = 'viewer' | 'asking' | 'invited' | 'offered' | 'guest';
export type StageWhy = 'declined' | 'expired' | 'refused' | 'left' | 'off' | 'gone';

/** One person on camera. `id` and `viewerId` are the host's only: the turn, and the chat's socket. */
export type StageGuest = {
  nickname: string;
  verified: boolean;
  slot: number;
  id?: string;
  viewerId?: string | null;
};
export type StageAsk = { viewerId: string; nickname: string; verified: boolean };

export type Stage = {
  /** The API speaks protocol 3: a page shows a guest control only then. */
  v3: boolean;
  /** Whether a viewer may ask now: the host's page takes guests and there is room. */
  open: boolean;
  /** The people on camera, by slot. */
  on: StageGuest[];
  /** Where this page stands, and why it last went back to `viewer`. */
  you: StageState;
  why: StageWhy | null;
  /** The host's: the oldest requests, how many others wait, and who was invited. */
  asks: StageAsk[];
  more: number;
  invited: string[];
};

export const NO_STAGE: Stage = {
  v3: false,
  open: false,
  on: [],
  you: 'viewer',
  why: null,
  asks: [],
  more: 0,
  invited: [],
};

const STATES: readonly StageState[] = ['viewer', 'asking', 'invited', 'offered', 'guest'];
const WHYS: readonly StageWhy[] = ['declined', 'expired', 'refused', 'left', 'off', 'gone'];

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

/** `{ open, on }` of a `guests` message (and of `ready.guests`); null when it is not one. */
export function parseGuests(value: unknown): { open: boolean; on: StageGuest[] } | null {
  if (!isRecord(value) || !Array.isArray(value.on)) return null;
  const on = value.on.flatMap((entry): StageGuest[] => {
    if (!isRecord(entry) || typeof entry.nickname !== 'string') return [];
    const slot = entry.slot;
    if (typeof slot !== 'number' || !Number.isInteger(slot) || slot < 1 || slot > LIVE_GUESTS_MAX) {
      return [];
    }
    return [
      {
        nickname: entry.nickname,
        verified: entry.verified === true,
        slot,
        ...(typeof entry.id === 'string' ? { id: entry.id } : {}),
        ...(typeof entry.viewerId === 'string' || entry.viewerId === null
          ? { viewerId: entry.viewerId }
          : {}),
      },
    ];
  });
  return { open: value.open === true, on: on.toSorted((a, b) => a.slot - b.slot) };
}

/** A `guest-asks` message (and `ready.guestAsks`). */
export function parseAsks(
  value: unknown,
): { asks: StageAsk[]; more: number; invited: string[] } | null {
  if (!isRecord(value)) return null;
  const asks = Array.isArray(value.asks)
    ? value.asks.flatMap((entry): StageAsk[] =>
        isRecord(entry) && typeof entry.viewerId === 'string' && typeof entry.nickname === 'string'
          ? [
              {
                viewerId: entry.viewerId,
                nickname: entry.nickname,
                verified: entry.verified === true,
              },
            ]
          : [],
      )
    : [];
  const invited = Array.isArray(value.invited)
    ? value.invited.filter((id): id is string => typeof id === 'string')
    : [];
  const more =
    typeof value.more === 'number' && Number.isFinite(value.more)
      ? Math.max(0, Math.floor(value.more))
      : 0;
  return { asks, more, invited };
}

/** A `guest-you` message (and `ready.guestYou`). */
export function parseYou(value: unknown): { state: StageState; why: StageWhy | null } | null {
  if (!isRecord(value)) return null;
  const state = STATES.find((known) => known === value.state);
  if (!state) return null;
  const why = state === 'viewer' ? (WHYS.find((known) => known === value.why) ?? null) : null;
  return { state, why };
}

/**
 * What a message from the socket does to the stage. `ready` is the whole truth (a page that
 * reconnects learns where it stands); the others replace their part. Anything else changes nothing.
 */
export function reduceStage(stage: Stage, message: Record<string, unknown>): Stage {
  switch (message.type) {
    case 'ready': {
      // Protocol 3 or nothing: an older API says none of this, and the page is as it always was.
      if (typeof message.v !== 'number' || message.v < 3) return NO_STAGE;
      const guests = parseGuests(message.guests);
      const asks = parseAsks(message.guestAsks);
      const you = parseYou(message.guestYou);
      return {
        v3: true,
        open: guests?.open ?? false,
        on: guests?.on ?? [],
        you: you?.state ?? 'viewer',
        why: null,
        asks: asks?.asks ?? [],
        more: asks?.more ?? 0,
        invited: asks?.invited ?? [],
      };
    }
    case 'guests': {
      if (!stage.v3) return stage;
      const guests = parseGuests(message);
      return guests ? { ...stage, open: guests.open, on: guests.on } : stage;
    }
    case 'guest-you': {
      if (!stage.v3) return stage;
      const you = parseYou(message);
      return you ? { ...stage, you: you.state, why: you.why } : stage;
    }
    case 'guest-asks': {
      if (!stage.v3) return stage;
      const asks = parseAsks(message);
      return asks ? { ...stage, ...asks } : stage;
    }
    default:
      return stage;
  }
}

/** A page that is, or is about to be, on camera needs its own camera. */
export function wantsCamera(you: StageState): boolean {
  return you === 'offered' || you === 'guest';
}

/** The "Ask to join" button: only while the stage is open, and while a request waits (to take it back). */
export function canAsk(stage: Stage): boolean {
  return stage.v3 && (stage.you === 'asking' || (stage.you === 'viewer' && stage.open));
}

/** After "Not now", for a moment: a decline, an offer that ran out, a refusal. */
export function isNotNow(stage: Stage): boolean {
  return (
    stage.you === 'viewer' &&
    (stage.why === 'declined' || stage.why === 'expired' || stage.why === 'refused')
  );
}

// ---- Who is drawn ---------------------------------------------------------------------------------

/**
 * A guest whose media left the room has no tile at once, although the API holds the place for 30
 * seconds. `gone` is the slots that were in the room and are not now; a slot that was never seen
 * (a guest who has just gone on) is drawn as a dark tile until the picture comes.
 */
export function trackGone(
  seen: ReadonlySet<number>,
  present: readonly number[],
  on: readonly StageGuest[],
): { gone: Set<number>; seen: Set<number> } {
  const here = new Set(present);
  const listed = new Set(on.map((guest) => guest.slot));
  // A slot nobody lists any more is forgotten: the next person in it starts as new.
  const nextSeen = new Set([...seen, ...here].filter((slot) => listed.has(slot)));
  return { gone: new Set([...nextSeen].filter((slot) => !here.has(slot))), seen: nextSeen };
}

export type LiveTileInfo = {
  /** 0 is the host. */
  slot: number;
  nickname: string;
  verified: boolean;
  /** The turn's id, the host's: what "Off camera" sends. */
  turn?: string;
};

/** The host first, then the guests in the order they went on, those whose media left left out. */
export function tilesOf(
  host: { nickname: string; verified: boolean },
  on: readonly StageGuest[],
  gone: ReadonlySet<number>,
  own: number | null,
): LiveTileInfo[] {
  return [
    { slot: 0, ...host },
    ...on
      .filter((guest) => guest.slot === own || !gone.has(guest.slot))
      .map((guest) => ({
        slot: guest.slot,
        nickname: guest.nickname,
        verified: guest.verified,
        ...(guest.id ? { turn: guest.id } : {}),
      })),
  ];
}

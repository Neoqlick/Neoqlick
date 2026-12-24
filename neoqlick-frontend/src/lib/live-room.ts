/**
 * What a Live's room says, in the shape a page draws: lines (comments and "joined"), the pinned
 * comment, hearts. Pure: the messages come from the socket and may be anything.
 */
import {
  LIVE_HEARTS_DRAWN_PER_MESSAGE,
  LIVE_HEARTS_ON_SCREEN,
  LIVE_HEARTS_PER_MESSAGE,
  LIVE_HEART_BATCH_MS,
  LIVE_LINES_KEPT,
} from './swipe-live';

export type RoomPerson = { nickname: string; verified: boolean; isHost: boolean };
export type CommentLine = { id: string; from: RoomPerson; text: string };
/**
 * "Ana and Luis joined": one to three nicknames and how many others. With `stage` it is the quiet
 * line "Ana is on camera" or "Ana is off camera" instead.
 */
export type JoinLine = {
  id: string;
  joined: { names: string[]; others: number; stage?: 'on' | 'off' };
};
export type RoomLine = CommentLine | JoinLine;
export type PinnedComment = CommentLine;
/** `x` is its place across the lane and `wait` when it starts to rise (ms), after its message. */
export type Heart = { id: number; x: number; wait: number };

export function isJoinLine(line: RoomLine): line is JoinLine {
  return 'joined' in line;
}

/** The newest lines only: the list never grows without end. */
export function addLine(lines: RoomLine[], line: RoomLine): RoomLine[] {
  return [...lines.slice(-(LIVE_LINES_KEPT - 1)), line];
}

function person(value: unknown): RoomPerson | null {
  if (typeof value !== 'object' || value === null) return null;
  const { nickname, verified, isHost } = value as Record<string, unknown>;
  if (typeof nickname !== 'string') return null;
  return { nickname, verified: verified === true, isHost: isHost === true };
}

/** A `comment` message, or the comment a `pinned` message carries. Null when it is not one. */
export function parseComment(message: unknown, fallbackId: () => string): CommentLine | null {
  if (typeof message !== 'object' || message === null) return null;
  const { id, from, text } = message as Record<string, unknown>;
  const who = person(from);
  if (!who) return null;
  return { id: typeof id === 'string' ? id : fallbackId(), from: who, text: String(text ?? '') };
}

/** A `joined` message: one to three nicknames, and a number of others. Null when nobody is named. */
export function parseJoined(message: Record<string, unknown>, id: string): JoinLine | null {
  const names = Array.isArray(message.names)
    ? message.names.filter((name): name is string => typeof name === 'string' && name !== '')
    : [];
  if (names.length === 0) return null;
  const others =
    typeof message.others === 'number' && Number.isFinite(message.others)
      ? Math.max(0, Math.floor(message.others))
      : 0;
  const stage = message.stage === 'on' || message.stage === 'off' ? message.stage : undefined;
  return { id, joined: { names: names.slice(0, 3), others, ...(stage ? { stage } : {}) } };
}

/**
 * The words of a "joined" line, which the page's translations put together: "Ana joined", "Ana and
 * Luis joined", "Ana, Luis, Sam and 12 others joined". `shown` is how many of a, b and c are names.
 */
export function joinedSentence(joined: JoinLine['joined']): {
  key: 'joined' | 'joinedMore' | 'stageOn' | 'stageOff';
  values: Record<string, string | number>;
} {
  const [a = '', b = '', c = ''] = joined.names;
  if (joined.stage) {
    return { key: joined.stage === 'on' ? 'stageOn' : 'stageOff', values: { name: a } };
  }
  const values = { shown: Math.min(3, joined.names.length), a, b, c };
  return joined.others > 0
    ? { key: 'joinedMore', values: { ...values, others: joined.others } }
    : { key: 'joined', values };
}

/** How many hearts a `hearts` message is drawn as: at most a few, never a crowd. */
export function heartsDrawn(n: unknown): number {
  if (typeof n !== 'number' || !Number.isFinite(n) || n < 1) return 0;
  return Math.min(Math.floor(n), LIVE_HEARTS_DRAWN_PER_MESSAGE);
}

/** New hearts on top of those still rising: about 24 at a time, the oldest let go first. */
export function addHearts(hearts: Heart[], fresh: Heart[]): Heart[] {
  return [...hearts, ...fresh].slice(-LIVE_HEARTS_ON_SCREEN);
}

/** Where a heart rises, across a narrow lane at the side: spread, and the same for the same id. */
export function heartLane(id: number): number {
  return (id * 29) % 41;
}

/**
 * Taps are counted and sent as one `hearts` message every 400 ms (at most 20 at once; no hand
 * taps more). Nothing is sent for a quiet moment.
 */
export function createHeartBatcher(send: (n: number) => void) {
  let count = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  function flush() {
    timer = null;
    const n = count;
    count = 0;
    if (n > 0) send(n);
  }
  return {
    tap() {
      count = Math.min(count + 1, LIVE_HEARTS_PER_MESSAGE);
      timer ??= setTimeout(flush, LIVE_HEART_BATCH_MS);
    },
    /** The page is leaving: what was not sent goes with the socket. */
    stop() {
      if (timer) clearTimeout(timer);
      timer = null;
      count = 0;
    },
  };
}

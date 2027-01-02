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
/** A quiet line of the person's own: their question was sent, or they became (or stopped being) a moderator. */
export type NoteLine = {
  id: string;
  note: 'questionSent' | 'moderatorOn' | 'moderatorOff' | 'recorded';
};
export type RoomLine = CommentLine | JoinLine | NoteLine;
export type PinnedComment = CommentLine;
/** `x` is its place across the lane and `wait` when it starts to rise (ms), after its message. */
export type Heart = { id: number; x: number; wait: number };

export function isJoinLine(line: RoomLine): line is JoinLine {
  return 'joined' in line;
}

export function isNoteLine(line: RoomLine): line is NoteLine {
  return 'note' in line;
}

/** A comment line, which is what a moderator can tap: its id is the API's (a UUID). */
export function isCommentLine(line: RoomLine): line is CommentLine {
  return 'from' in line;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isRoomId = (value: unknown): value is string =>
  typeof value === 'string' && UUID.test(value);

/** The question on screen: who asked and what, nothing else. */
export type ShownQuestion = {
  id: string;
  from: { nickname: string; verified: boolean };
  text: string;
};
/** One open question in the host's list. */
export type QuestionRow = { id: string; nickname: string; verified: boolean; text: string };
/** The host's list: the oldest open ones, and how many more there are. */
export type OpenQuestions = { items: QuestionRow[]; more: number };
export const NO_QUESTIONS: OpenQuestions = { items: [], more: 0 };

/** The `shown` of `ready` or of `question-shown`: a question, or null (nothing on screen). */
export function parseShown(value: unknown): ShownQuestion | null {
  if (typeof value !== 'object' || value === null) return null;
  const { id, from, text } = value as Record<string, unknown>;
  const who = person(from);
  if (!who || !isRoomId(id) || typeof text !== 'string' || text === '') return null;
  return { id, from: { nickname: who.nickname, verified: who.verified }, text };
}

/** The `questions` message or `ready.questions`: rows that are not questions are left out. */
export function parseQuestions(message: unknown): OpenQuestions {
  if (typeof message !== 'object' || message === null) return NO_QUESTIONS;
  const { items, more } = message as Record<string, unknown>;
  const rows: QuestionRow[] = [];
  for (const item of Array.isArray(items) ? items : []) {
    if (typeof item !== 'object' || item === null) continue;
    const { id, nickname, verified, text } = item as Record<string, unknown>;
    if (!isRoomId(id) || typeof nickname !== 'string' || typeof text !== 'string') continue;
    rows.push({ id, nickname, verified: verified === true, text });
  }
  const others =
    typeof more === 'number' && Number.isFinite(more) ? Math.max(0, Math.floor(more)) : 0;
  return { items: rows, more: others };
}

/** A person of the list of who is watching, as the host or a moderator sees them. */
export type ViewerRow = {
  viewerId: string;
  nickname: string;
  verified: boolean;
  /** The host: this page can be invited on camera. */
  canGuest?: boolean;
  /** The host: this page can be named a moderator (it speaks protocol 4). */
  canMod?: boolean;
  moderator?: boolean;
  onCamera?: boolean;
};

export function parseViewerRows(value: unknown): ViewerRow[] {
  const rows: ViewerRow[] = [];
  for (const item of Array.isArray(value) ? value : []) {
    if (typeof item !== 'object' || item === null) continue;
    const row = item as Record<string, unknown>;
    if (typeof row.viewerId !== 'string' || typeof row.nickname !== 'string') continue;
    rows.push({
      viewerId: row.viewerId,
      nickname: row.nickname,
      verified: row.verified === true,
      ...(typeof row.canGuest === 'boolean' ? { canGuest: row.canGuest } : {}),
      ...(typeof row.canMod === 'boolean' ? { canMod: row.canMod } : {}),
      ...(typeof row.moderator === 'boolean' ? { moderator: row.moderator } : {}),
      ...(typeof row.onCamera === 'boolean' ? { onCamera: row.onCamera } : {}),
    });
  }
  return rows;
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

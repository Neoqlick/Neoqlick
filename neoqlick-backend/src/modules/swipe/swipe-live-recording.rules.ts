import type { SwipeReportReason } from '../../generated/prisma/client.js';

/**
 * Pure rules of the recording of Lives (only the host's camera and microphone; the room's own table
 * of what the recorder is not taken for is in `swipe-live-sfu.rules.ts`).
 *
 * CASE TABLE (written before the code; every row has a unit test in
 * swipe-live-recording.rules.spec.ts or swipe-live-recording.service.spec.ts)
 *
 * Whether a Live is recorded (`mayRecord`, read at the start and at `go`, then fixed):
 *
 * | R1 | the page sent no `record`, or false                  | not recorded, no row                          |
 * | R2 | `record` on a practice that is not going on air     | ignored: a practice is never recorded         |
 * | R3 | `record`, free disk at or under DISK_LOW_GB          | the Live starts, not recorded (`record:false`) |
 * | R4 | `record`, five rows RECORDING already                | the same                                       |
 * | R5 | `record`, the folder cannot be written              | the same                                       |
 * | R6 | `record`, all above fine                             | one row RECORDING in the start's transaction  |
 *
 * Whether `syncRecording` asks for an egress (`shouldAskEgress`; every line must hold):
 *
 * | A1 | the Live is not LIVE, or the row is not RECORDING   | no                                            |
 * | A2 | a recorder is in the room                           | no (and `asks` goes back to 0)                |
 * | A3 | free disk at or under DISK_LOW_GB                    | no                                            |
 * | A4 | the host is not in the room with a camera track     | no                                            |
 * | A5 | camera and microphone both in the room              | yes                                           |
 * | A6 | the camera alone, in the minute sweep, and the      | yes                                           |
 * |    | host's current session joined 30 s ago or more      |                                               |
 * | A7 | the camera alone, in any other call, or the camera  | no (never a recording without its sound by    |
 * |    | alone with a session younger than 30 s              | a sweep between the two tracks)               |
 * | A8 | an egress was asked for less than 30 s ago           | no (the conditional write is the real guard)  |
 * | A9 | 10 asks already                                      | no                                            |
 *
 * The disk (`diskLevel`): above DISK_LOW_GB everything; at or under it nothing starts or is asked
 * for; under LIVE_REC_STOP_GB a running recorder is stopped; under DISK_MIN_GB uploads stop (the
 * disk guard's own). Under LIVE_REC_ALERT_GB the team gets one email a day.
 *
 * What holds a recording (`holdsRecording`): an end with status ENDED_BY_TEAM; a report of the Live or
 * its host with reason MINOR, NON_CONSENSUAL or ILLEGAL, whatever the row's state. A report of a comment
 * does not.
 *
 * The join (`orderPieces`, `joinTimeoutMs`): only `<milliseconds>_<number>.ts` files are pieces, ordered
 * by the milliseconds (one value for each egress) and then by the number; anything else is left alone.
 */

/** Recordings that may run at once: the real ceiling, not egress's own admission. */
export const LIVE_RECORDINGS_MAX = 5;
/** A running recording is stopped under this many free GB. */
export const LIVE_REC_STOP_GB = 20;
/** Under this many free GB the team gets one email a day. */
export const LIVE_REC_ALERT_GB = 60;
/** The wait between two asks of an egress for one Live. */
export const LIVE_REC_ASK_WAIT_MS = 30_000;
/** How long the ask may take: a full recorder does not refuse, it hangs. */
export const LIVE_REC_ASK_TIMEOUT_S = 4;
/** Asks without a recorder seen. */
export const LIVE_REC_ASKS_MAX = 10;
/** The camera alone is enough once the host's current session has been in the room this long (sweep). */
export const LIVE_REC_CAMERA_ONLY_MS = 30_000;
/** The join starts no sooner than this after the end. */
export const LIVE_REC_JOIN_DELAY_MS = 15_000;
/** A recording is kept this long after its Live ends. */
export const LIVE_REC_KEEP_MS = 30 * 24 * 60 * 60 * 1000;
/** Pieces that are still not joined after this long are given up (unless they are held). */
export const LIVE_REC_JOINING_MAX_MS = 7 * 24 * 60 * 60 * 1000;
/** A deleted recording is removed this long after its Live ended (the time a Live can be reported). */
export const LIVE_REC_DELETE_AFTER_END_MS = 30 * 60 * 1000;
/** Files that no row points to are removed when they are older than this. */
export const LIVE_REC_ORPHAN_AGE_MS = 60 * 60 * 1000;
/** Days a host has left after the team releases a held recording, at least. */
export const LIVE_REC_RELEASE_KEEP_MS = 7 * 24 * 60 * 60 * 1000;
export const LIVE_REC_PAGE = 20;

const GB = 1024 ** 3;

export type DiskLevel = 'ok' | 'no-start' | 'stop';

/** What the free space allows (`lowGb` is DISK_LOW_GB). */
export function diskLevel(freeBytes: number, lowGb: number): DiskLevel {
  if (freeBytes < LIVE_REC_STOP_GB * GB) return 'stop';
  if (freeBytes <= lowGb * GB) return 'no-start';
  return 'ok';
}

export const needsAlert = (freeBytes: number): boolean => freeBytes < LIVE_REC_ALERT_GB * GB;

/** R1 to R6, before the row: the count of rows RECORDING is checked in the transaction. */
export function mayRecord(facts: {
  wanted: boolean;
  freeBytes: number | null;
  lowGb: number;
  writable: boolean;
}): boolean {
  if (!facts.wanted || !facts.writable || facts.freeBytes === null) return false;
  return diskLevel(facts.freeBytes, facts.lowGb) === 'ok';
}

/** What `listParticipants` says of the host's session and of the recorder. */
export interface RoomFacts {
  /** The host's identity is in the room. */
  host: {
    joinedAtMs: number;
    camera: boolean;
    microphone: boolean;
    cameraSid?: string;
    microphoneSid?: string;
  } | null;
  recorder: boolean;
}

export interface AskFacts {
  liveOn: boolean;
  rowRecording: boolean;
  freeBytes: number | null;
  lowGb: number;
  room: RoomFacts;
  /** The minute sweep: the camera alone counts once the session is old enough. */
  sweep: boolean;
  now: Date;
  askedAt: Date | null;
  asks: number;
}

export type AskAnswer =
  | 'ask'
  | 'not-live'
  | 'recorder-here'
  | 'disk'
  | 'host-not-on-air'
  | 'waiting-for-sound'
  | 'waiting'
  | 'too-many-asks';

/** A1 to A9. */
export function shouldAskEgress(facts: AskFacts): AskAnswer {
  if (!facts.liveOn || !facts.rowRecording) return 'not-live';
  if (facts.room.recorder) return 'recorder-here';
  if (facts.freeBytes === null || diskLevel(facts.freeBytes, facts.lowGb) !== 'ok') return 'disk';
  const host = facts.room.host;
  if (!host?.camera) return 'host-not-on-air';
  if (!host.microphone) {
    const old = facts.now.getTime() - host.joinedAtMs >= LIVE_REC_CAMERA_ONLY_MS;
    if (!(facts.sweep && old)) return 'waiting-for-sound';
  }
  if (facts.askedAt && facts.now.getTime() - facts.askedAt.getTime() < LIVE_REC_ASK_WAIT_MS) {
    return 'waiting';
  }
  if (facts.asks >= LIVE_REC_ASKS_MAX) return 'too-many-asks';
  return 'ask';
}

/** Reasons of a report that hold the recording of the Live they are about. */
const HOLDING_REASONS: ReadonlySet<SwipeReportReason> = new Set([
  'MINOR',
  'NON_CONSENSUAL',
  'ILLEGAL',
]);

export const holdsRecording = (reason: SwipeReportReason, ofAComment: boolean): boolean =>
  !ofAComment && HOLDING_REASONS.has(reason);

export const HOLDING_REASON_LIST = [...HOLDING_REASONS];

const PIECE = /^(\d{10,16})_(\d{1,8})\.ts$/;

/** `<milliseconds>_<number>.ts`, or null for any other name. */
export function parsePiece(name: string): { ms: number; n: number } | null {
  const match = PIECE.exec(name);
  return match ? { ms: Number(match[1]), n: Number(match[2]) } : null;
}

/** The pieces among these names, in the order they were recorded; the last of each egress is marked. */
export function orderPieces(names: readonly string[]): { name: string; lastOfEgress: boolean }[] {
  const pieces = names
    .map((name) => ({ name, parsed: parsePiece(name) }))
    .filter((piece): piece is { name: string; parsed: { ms: number; n: number } } => !!piece.parsed)
    .toSorted((a, b) => a.parsed.ms - b.parsed.ms || a.parsed.n - b.parsed.n);
  return pieces.map((piece, index) => ({
    name: piece.name,
    lastOfEgress: pieces[index + 1]?.parsed.ms !== piece.parsed.ms,
  }));
}

/** 5 minutes and 1 more for each GB of pieces. */
export const joinTimeoutMs = (bytes: number): number => 5 * 60_000 + Math.ceil(bytes / GB) * 60_000;

export const expiresAt = (endedAt: Date): Date => new Date(endedAt.getTime() + LIVE_REC_KEEP_MS);

/** The text of the concat list for ffmpeg: one line for each file, quotes escaped. */
export const concatList = (paths: readonly string[]): string =>
  paths.map((path) => `file '${path.replace(/'/g, `'\\''`)}'\n`).join('');

/** The Live's folder and the files in it are named by us; a name from outside is never joined to a path. */
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

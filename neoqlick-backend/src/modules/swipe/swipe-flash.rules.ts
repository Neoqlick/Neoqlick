/** Rules of Flash's publishing. */
import { randomBytes } from 'node:crypto';
import { REF_ALPHABET } from './swipe-ref.js';

const HOUR_MS = 60 * 60 * 1000;

/** A Flash ends this long after it is published. */
export const FLASH_LIFETIME_MS = 24 * HOUR_MS;
/**
 * An open MINOR report blocks publishing for this long. The team's confirmation (`confirmedAt`,
 * built with) must extend the check in `publishingProblem` and `authorStateWith`: a confirmed
 * report keeps blocking after these hours.
 */
export const MINOR_BLOCK_MS = 24 * HOUR_MS;

/** The capacity of the server: there is no limit per author ("No usage limits"). */
export interface FlashLimits {
  /** Live Flashes on the whole server. */
  serverCap: number;
}

export const DEFAULT_FLASH_LIMITS: Readonly<FlashLimits> = {
  serverCap: 10_000,
};

export const FLASH_LIMITS = Symbol('FLASH_LIMITS');

/** `F` and 9 characters: 10 long, so it never equals a photo's reference of 8. */
export function newFlashRef(): string {
  const bytes = randomBytes(9);
  return `F${Array.from(bytes, (byte) => REF_ALPHABET[byte % REF_ALPHABET.length]).join('')}`;
}

/** Which limit a publish ran into: only the server's. */
export type FlashLimitReached = 'SERVER';

// ---- Life of a Flash after it is published -------------------------

const DAY_MS = 24 * HOUR_MS;

/** A `HELD` Flash with no open case is released this long after it became `HELD`. */
export const FLASH_HELD_TERM_MS = 30 * DAY_MS;
/** A Flash's row is deleted this long after it ended, once its file is gone and no case is open. */
export const FLASH_ROW_KEEP_MS = 30 * DAY_MS;
/** A file in `flash/` that no row points to is deleted only when it is older than this. */
export const FLASH_ORPHAN_MIN_AGE_MS = HOUR_MS;
/** People in the tray (`people` of `GET /swipe/flashes`); each one comes with all their viewable live Flashes. */
export const TRAY_PEOPLE_MAX = 30;

/** The whole hours since a Flash was published: 0 is under one hour, never negative, never exact. */
export function ageHours(createdAt: Date, now: Date): number {
  return Math.max(0, Math.floor((now.getTime() - createdAt.getTime()) / HOUR_MS));
}
/** Rows of the author's own list besides the live ones (which are all there): the newest others. */
export const MINE_MAX = 100;
/** One batch of a job, and how many batches one run takes at most. */
export const JOB_BATCH = 200;
export const JOB_MAX_BATCHES = 5;
/** A Flash whose settling failed is left alone this long (in memory, per instance). */
export const FAILED_ROW_ASIDE_MS = HOUR_MS;
/** Stray files one run of the orphan sweep deletes at most. */
export const ORPHAN_MAX_PER_RUN = 1000;

/** `PROCESSING` and `FAILED` are a video that is not converted yet, or could not be: the rules below leave them alone. */
export type FlashStatus =
  'LIVE' | 'EXPIRED' | 'HIDDEN' | 'REMOVED' | 'HELD' | 'PROCESSING' | 'FAILED';
export type FlashHiddenCause = 'REPORT' | 'TAKEDOWN' | 'TEAM' | 'SUSPENSION';
export type FlashEndReason = 'TIME' | 'AUTHOR' | 'TEAM' | 'STANDING';

/** What the transitions look at: read again under the Flash's lock. */
export interface FlashFacts {
  status: FlashStatus;
  hiddenCause: FlashHiddenCause | null;
  expiresAt: Date;
  endedAt: Date | null;
  endReason: FlashEndReason | null;
  storageKey: string | null;
  fileKeepUntil: Date | null;
  preserve: boolean;
  /**
   * The file is in its author's private archive (`archivedAt` set) or an item of a Destacado points
   * to it. Read by the caller under the Flash's lock; absent means not kept. It keeps the
   * file of an `EXPIRED` Flash only: a removal ends it.
   */
  kept?: boolean;
}

/** What a transition writes. The key is cleared separately, by `fileMayGo`. */
export interface FlashChange {
  status: FlashStatus;
  endedAt: Date;
  endReason: FlashEndReason | null;
  fileKeepUntil: Date | null;
}

/** What ends a Flash: its time, its author, or the author's lost standing. */
export type EndTrigger = 'TIME' | 'AUTHOR' | 'STANDING';

/** The causes of a hide that the author is told about: their `HELD` Flash is shown as it is. */
const TOLD_CAUSES: readonly (FlashHiddenCause | null)[] = ['REPORT', 'TAKEDOWN', 'TEAM'];

/** Whether a `HELD` Flash with this cause is shown to its author as `HELD` (they were told). */
export function isToldHeld(cause: FlashHiddenCause | null): boolean {
  return TOLD_CAUSES.includes(cause);
}

/**
 * The status the author is told, one rule for `GET /swipe/flashes/mine` and the export. A `LIVE`
 * Flash past its time is `EXPIRED`, job or no job. A `HELD` one is `EXPIRED` unless its cause is
 * one the author was told (a report, a takedown or the team): otherwise the status would say that a
 * case is open, or that a suspension holds it, to someone who must not know yet. Every other
 * status is shown as it is.
 */
export function authorStatus(
  flash: Pick<FlashFacts, 'status' | 'expiresAt' | 'hiddenCause'>,
  now: Date,
): FlashStatus {
  if (flash.status === 'LIVE' && flash.expiresAt <= now) return 'EXPIRED';
  if (flash.status === 'HELD' && !isToldHeld(flash.hiddenCause)) return 'EXPIRED';
  return flash.status;
}

/**
 * Whether the author still sees the Flash, in the list, the export and the delete (a 404 otherwise): one
 * told as `EXPIRED` or `REMOVED` stops 30 days after its end, also when its row is kept for a case
 * (or the author could tell that there is one); the others, as long as the row exists.
 */
export function authorSees(
  flash: Pick<FlashFacts, 'status' | 'expiresAt' | 'hiddenCause' | 'endedAt'>,
  now: Date,
): boolean {
  if (!['EXPIRED', 'REMOVED'].includes(authorStatus(flash, now))) return true;
  const ended = flash.endedAt ?? flash.expiresAt;
  return ended.getTime() + FLASH_ROW_KEEP_MS > now.getTime();
}

/**
 * The end of a `LIVE` or `HIDDEN` Flash, or null when nothing
 * ends: it is in another status, its time has not come (`TIME`), or a standing end meets a `HIDDEN`
 * one. `openCase` is whether a report or a takedown about it is open. With an open case the file
 * is kept (`HELD`, no term while the case is undecided); a `HIDDEN` one whose cause is a report, a
 * takedown or the team always is, because the hide needs a decision, so the author cannot make the
 * file disappear by deleting. `HELD` without a case has the 30-day term.
 */
export function planEnd(
  facts: FlashFacts,
  trigger: EndTrigger,
  openCase: boolean,
  now: Date,
): FlashChange | null {
  if (facts.status !== 'LIVE' && facts.status !== 'HIDDEN') return null;
  const timeUp = facts.expiresAt <= now;
  if (trigger === 'TIME' && !timeUp) return null;
  if (trigger === 'STANDING' && facts.status !== 'LIVE') return null;
  const needsDecision = facts.status === 'HIDDEN' && facts.hiddenCause !== 'SUSPENSION';
  const held = openCase || needsDecision;
  return {
    status: held ? 'HELD' : 'EXPIRED',
    // It ended when its time was up, whoever noticed first.
    endedAt: timeUp ? facts.expiresAt : now,
    endReason: timeUp ? 'TIME' : trigger,
    fileKeepUntil: held && !openCase ? new Date(now.getTime() + FLASH_HELD_TERM_MS) : null,
  };
}

/** `HELD` to `EXPIRED` at the end of its term: not preserved, no open case, the term over. */
export function planRelease(facts: FlashFacts, openCase: boolean, now: Date): FlashChange | null {
  if (facts.status !== 'HELD' || facts.preserve || openCase) return null;
  if (facts.fileKeepUntil === null || facts.fileKeepUntil > now) return null;
  return {
    status: 'EXPIRED',
    endedAt: facts.endedAt ?? now,
    endReason: facts.endReason,
    fileKeepUntil: now,
  };
}

/**
 * An `EXPIRED` Flash whose file is still there when a report or a takedown is open becomes
 * `HELD` (the table: "file still present and a case opens"): the file is kept, with no term while
 * the case is undecided. 's report does it at once under the lock; this is what a job or a delete
 * finds if it got there first.
 */
export function planHold(facts: FlashFacts, openCase: boolean): FlashChange | null {
  if (!openCase || facts.status !== 'EXPIRED' || facts.storageKey === null) return null;
  // A Flash its author keeps (archive or Destacado) stays as it is under a report that did
  // not hide it: the report waits in the team's queue (a takedown holds it on its own path).
  if (facts.kept === true) return null;
  return {
    status: 'HELD',
    endedAt: facts.endedAt ?? facts.expiresAt,
    endReason: facts.endReason,
    fileKeepUntil: null,
  };
}

/**
 * Whether the file may be deleted now: the Flash is `EXPIRED` or
 * `REMOVED`, nothing preserves it, no report or takedown about it is open and its keep date is
 * over. Nothing else ever deletes a Flash file.
 */
export function fileMayGo(facts: FlashFacts, openCase: boolean, now: Date): boolean {
  // The archive and the Destacados: an ended Flash that its author keeps is not deleted.
  if (facts.kept === true && facts.status === 'EXPIRED') return false;
  return (
    facts.storageKey !== null &&
    (facts.status === 'EXPIRED' || facts.status === 'REMOVED') &&
    !facts.preserve &&
    !openCase &&
    (facts.fileKeepUntil === null || facts.fileKeepUntil <= now)
  );
}

/** A row goes 30 days after the Flash ended, once the file is gone and nothing is open or kept. */
export function rowMayGo(facts: FlashFacts, openCase: boolean, now: Date): boolean {
  if (facts.status !== 'EXPIRED' && facts.status !== 'REMOVED') return false;
  if (facts.storageKey !== null || facts.preserve || openCase) return false;
  const ended = facts.endedAt ?? facts.expiresAt;
  return ended.getTime() + FLASH_ROW_KEEP_MS <= now.getTime();
}

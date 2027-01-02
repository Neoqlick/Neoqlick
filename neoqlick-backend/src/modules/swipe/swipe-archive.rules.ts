/** Pure rules of the private archive and the Destacados of Flashes. */

/**
 * No count of Destacados or of Flashes in them ("No usage limits"). A request names at most this
 * many Flashes to create with, add or remove (technical: the body of one call), and the order of a
 * Destacado names all its Flashes, so it has a higher bound of its own.
 */
export const HIGHLIGHT_IDS_PER_REQUEST = 200;
export const HIGHLIGHT_ORDER_IDS_MAX = 2000;
export const HIGHLIGHT_TITLE_MAX = 24;
export const HIGHLIGHT_DEFAULT_TITLE = 'Highlights';
/** The archive screen's page. */
export const ARCHIVE_PAGE_SIZE = 24;
/** The cover's own file: a square, this many pixels a side. */
export const COVER_SIZE = 400;
/** A crop for the cover smaller than this (in the stored picture's pixels) is refused. */
export const COVER_MIN_SIDE = 200;
/** The used capacity is read once a minute. */
export const ARCHIVE_USAGE_CACHE_MS = 60_000;

/**
 * The first version of Swipe's terms that tells people about the archive. Nothing is archived (and
 * nothing is put in a Destacado) for a person who has not accepted a version from this one on; unset
 * means nothing is archived at all. It is the terms version of the release that tells people about
 * the archive. It stays where it was when Swipe's terms moved on (a test keeps `SWIPE_TERMS_VERSION`
 * at or after it). A constant, not a switch.
 */
export const ARCHIVE_TERMS_FROM_DEFAULT: string | null = '2026-12-04.2';

/** The injection token of `ARCHIVE_TERMS_FROM`, so a test can give it a value. */
export const ARCHIVE_TERMS_FROM = Symbol('ARCHIVE_TERMS_FROM');

const VERSION = /^(\d{4}-\d{2}-\d{2})\.(\d+)$/;

/**
 * Whether a version of the terms (`2026-12-04.1`) is the version `from` or a later one: by the date,
 * then by the number after the dot as a number (`.10` is after `.9`). A version that is not of that
 * shape is never "from".
 */
export function termsAtLeast(version: string | null | undefined, from: string | null): boolean {
  if (!version || !from) return false;
  const a = VERSION.exec(version);
  const b = VERSION.exec(from);
  if (!a || !b) return false;
  if (a[1] !== b[1]) return a[1]! > b[1]!;
  return Number(a[2]) >= Number(b[2]);
}

export type ArchiveVerdict = 'ARCHIVE' | 'SWITCH_OFF' | 'NO_TERMS' | 'FULL' | 'ONCE';

export interface ArchiveFacts {
  keepArchive: boolean;
  /** `ONCE` Flashes are never archived: they are meant to be seen once. */
  viewMode?: string;
  termsVersion: string | null;
  from: string | null;
  /** The bytes kept now (files and covers) and the size of this file (null: not recorded, counts 0). */
  usedBytes: number;
  fileBytes: number | null;
  maxBytes: number;
}

/**
 * Whether a Flash that has just ended by time is saved to its author's archive: the author's own
 * switch is on, they accepted the terms that say it (nothing is archived before), and the capacity
 * is not spent (over it archiving pauses; nothing already kept is deleted).
 */
export function archiveVerdict(facts: ArchiveFacts): ArchiveVerdict {
  if (facts.viewMode === 'ONCE') return 'ONCE';
  if (!termsAtLeast(facts.termsVersion, facts.from)) return 'NO_TERMS';
  if (!facts.keepArchive) return 'SWITCH_OFF';
  if (facts.usedBytes + (facts.fileBytes ?? 0) > facts.maxBytes) return 'FULL';
  return 'ARCHIVE';
}

/** Whether adding a file of `bytes` to a Destacado fits: the cap is on the whole, never per person. */
export function fitsCapacity(usedBytes: number, bytes: number, maxBytes: number): boolean {
  return usedBytes + bytes <= maxBytes;
}

/**
 * Which Flashes end into the archive: only a `LIVE` one that reached its time (an author's delete, a
 * lost standing, a hold, a hiding or a removal never archive). `becomes` is the status the end gives it.
 */
export function endsIntoArchive(
  step: { kind: string; trigger?: string; authorId?: string },
  before: string,
  becomes: string,
  endReason: string | null,
  viewMode = 'WINDOW',
): boolean {
  return (
    viewMode !== 'ONCE' &&
    step.kind === 'END' &&
    step.trigger === 'TIME' &&
    step.authorId === undefined &&
    before === 'LIVE' &&
    becomes === 'EXPIRED' &&
    endReason === 'TIME'
  );
}

/**
 * Where a person's picks go: the Flashes of a Destacado, in the author's order, with no repeats. A new
 * order must name exactly the Flashes the Destacado holds.
 */
export function orderIsComplete(order: readonly string[], held: readonly string[]): boolean {
  if (order.length !== held.length) return false;
  const have = new Set(held);
  return new Set(order).size === order.length && order.every((id) => have.has(id));
}

/** A square of the stored picture for a cover, in pixels, from a crop given as fractions. */
export function coverRect(
  crop: { x: number; y: number; w: number; h: number },
  width: number,
  height: number,
): { left: number; top: number; side: number } | 'too-small' {
  const side = Math.min(Math.round(crop.w * width), Math.round(crop.h * height));
  if (side < COVER_MIN_SIDE) return 'too-small';
  const left = Math.min(Math.max(0, Math.round(crop.x * width)), width - side);
  const top = Math.min(Math.max(0, Math.round(crop.y * height)), height - side);
  return { left, top, side };
}

export type HighlightRefusal = 'ONCE' | 'VIDEO' | 'NOT_KEPT';

/**
 * Whether a Flash of the author may be put in a Destacado (409 otherwise): `ONCE` ones cannot (the
 * author promised once), neither can video ones (not built: `video` is false for every Flash until
 * Flash videos are built), and the Flash must be live in time or ended with its file kept
 * (archived or already in a Destacado): a hidden, held, removed or deleted one is out.
 */
export function highlightRefusal(
  flash: {
    viewMode: string;
    status: string;
    expiresAt: Date;
    storageKey: string | null;
    kept: boolean;
    video?: boolean;
  },
  now: Date,
): HighlightRefusal | null {
  if (flash.viewMode === 'ONCE') return 'ONCE';
  if (flash.video === true) return 'VIDEO';
  if (flash.status === 'LIVE' && flash.expiresAt > now) return null;
  if (flash.status === 'EXPIRED' && flash.storageKey !== null && flash.kept) return null;
  return 'NOT_KEPT';
}

/** A person's Destacados ordering: the next free position. */
export function nextPosition(positions: readonly number[]): number {
  return positions.length === 0 ? 0 : Math.max(...positions) + 1;
}

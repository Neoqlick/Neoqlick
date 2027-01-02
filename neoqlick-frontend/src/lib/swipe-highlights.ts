import type { CropSpec } from './photo-crop';

/**
 * Pure rules of the archive and the Destacados of Flashes: what the
 * picker, the archive screen and the circles decide. The actions and the components share them.
 * (The API's field `highlights` is the pinned photos, "Pinned photo"; Destacados are `flashHighlights`.)
 */

/** A Destacado's name: 1 to 24 characters (the API's `HIGHLIGHT_TITLE_MAX`). */
export const HIGHLIGHT_TITLE_MAX = 24;
/** What a new Destacado is called until the person types something (the API's default). */
export const HIGHLIGHT_DEFAULT_TITLE = 'Highlights';
/**
 * A Destacado holds as many Flashes as the person puts in it. The API takes this many ids in one
 * request, so a longer selection goes in several.
 */
export const HIGHLIGHT_REQUEST_MAX = 200;
/** The archive screen's page and the most ids one deletion request takes (the API's request size). */
export const ARCHIVE_PAGE_SIZE = 24;
export const ARCHIVE_DELETE_REQUEST_MAX = 50;
/** A guard on what a Server Action reads from the browser, not a rule for the person. */
export const IDS_INPUT_MAX = 10_000;
/** The most calls of "Delete my whole archive" one press makes: 200 a call, so 10,000 Flashes. */
export const ARCHIVE_DELETE_ALL_CALLS_MAX = 50;

/**
 * A cover is a square cut from a 9:16 Flash: at least 200 px a side of the stored picture (the API's
 * `COVER_MIN_SIDE`). The picture is read at its own size, so the zoom cap is that size's.
 */
export const COVER_CROP: CropSpec = { w: 1, h: 1, minWidth: 200, minHeight: 200 };

/** One Flash of the archive screen (`GET /swipe/archive`). */
export type ArchiveItem = {
  id: string;
  ref: string;
  endedAt: string;
  viewMode: 'WINDOW' | 'ONCE';
  audience: 'DECK' | 'MATCHES';
  highlighted: boolean;
  /** The Location sticker (read by `parseFlashPlace`); absent from an API from before it. */
  place?: unknown;
};

/** A circle on a profile, and one of the author's own Destacados. */
export type HighlightCircle = { id: string; title: string; count: number };
export type MyHighlight = HighlightCircle & { coverFlashId: string | null; position: number };

/** What the picker's text says about a refusal (`Swipe.highlights.errors.<key>`). */
export const HIGHLIGHT_REFUSALS = [
  'terms',
  'once',
  'video',
  'notKept',
  'notOwn',
  'full',
  'cropTooSmall',
  'contact',
  'busy',
  'error',
] as const;
export type HighlightRefusal = (typeof HIGHLIGHT_REFUSALS)[number];

/** The text of one refusal of the API's Destacado routes: its status and its own code only. */
export function highlightRefusal(
  status: number,
  code: string | undefined,
  fieldErrors: Record<string, string> = {},
): HighlightRefusal {
  if (status === 409) {
    if (code === 'ARCHIVE_TERMS') return 'terms';
    if (code === 'HIGHLIGHT_ONCE') return 'once';
    if (code === 'HIGHLIGHT_VIDEO') return 'video';
    if (code === 'HIGHLIGHT_NOT_OWN' || code === 'HIGHLIGHT_COVER') return 'notOwn';
    if (code === 'HIGHLIGHT_NOT_KEPT') return 'notKept';
    return 'error';
  }
  if (status === 507) return 'full';
  if (status === 400) {
    if (code === 'CROP_TOO_SMALL') return 'cropTooSmall';
    if (fieldErrors.title) return 'contact';
    return 'error';
  }
  if (status === 429) return 'busy';
  return 'error';
}

/**
 * Whether the Highlight button is drawn on a Flash of the viewer: on the author's own Flash, not on
 * one that can be opened once (409) and not on a video (a video is not archived or highlighted in
 * this release), and not once the API has said the new rules are not accepted yet.
 */
export function canHighlight(input: {
  own: boolean;
  once: boolean;
  video?: boolean;
  termsNeeded: boolean;
}): boolean {
  return input.own && !input.once && !input.video && !input.termsNeeded;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** Whole days since an archived Flash was published: it ended 24 hours after (never negative). */
export function archiveAgeDays(endedAt: string, now: number): number | null {
  const ended = Date.parse(endedAt);
  if (!Number.isFinite(ended)) return null;
  return Math.max(0, Math.floor((now - (ended - DAY_MS)) / DAY_MS));
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Whether a value that came from the browser is an id (a Server Action takes anything). */
export function isId(value: unknown): value is string {
  return typeof value === 'string' && UUID.test(value);
}

/**
 * A list of ids from the browser, once each, or null when it is not an array of ids, is empty or is
 * longer than `max` (a guard on the input; what a request takes is `inChunks`' business).
 */
export function idList(value: unknown, max: number): string[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > max) return null;
  if (!value.every(isId)) return null;
  return [...new Set<string>(value)];
}

/** The name as the API will take it: trimmed, and the default when nothing (or no text) is left. */
export function titleOf(typed: unknown): string {
  const clean = (typeof typed === 'string' ? typed : '').trim().slice(0, HIGHLIGHT_TITLE_MAX);
  return clean === '' ? HIGHLIGHT_DEFAULT_TITLE : clean;
}

/** A set of ids with one toggled (the archive's selection). */
export function toggled(selected: readonly string[], id: string): string[] {
  return selected.includes(id) ? selected.filter((one) => one !== id) : [...selected, id];
}

/** A list in runs of at most `size`, in order (a selection longer than a request takes). */
export function inChunks<T>(list: readonly T[], size: number): T[][] {
  const runs: T[][] = [];
  for (let at = 0; at < list.length; at += size) runs.push(list.slice(at, at + size));
  return runs;
}

/**
 * The first letter of a Destacado's name, for the circle whose cover is not visible to the viewer
 * (or has none): the initial the page draws instead.
 */
export function initialOf(title: string): string {
  return [...title.trim()][0]?.toUpperCase() ?? '?';
}

/** What `DELETE /swipe/archive` answers: how many went and whether there is more to delete. */
export type WholeArchiveStep = { deleted: number; more: boolean };

/**
 * "Delete my whole archive": calls `step` again while the API says there is more, at most `maxCalls`
 * times, and stops at the first failure (what went is gone, and the person is told how many).
 */
export async function deleteWholeArchive(
  step: () => Promise<WholeArchiveStep | null>,
  onProgress: (deleted: number) => void = () => undefined,
  maxCalls = ARCHIVE_DELETE_ALL_CALLS_MAX,
): Promise<{ deleted: number; done: boolean; failed: boolean }> {
  let deleted = 0;
  for (let call = 0; call < maxCalls; call += 1) {
    const result = await step();
    if (!result) return { deleted, done: false, failed: true };
    deleted += result.deleted;
    onProgress(deleted);
    if (!result.more) return { deleted, done: true, failed: false };
  }
  return { deleted, done: false, failed: false };
}

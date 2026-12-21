import type { FlashElement } from './elements';
import { COALESCE_MS, UNDO_STEPS } from './limits';
import type { Stroke } from './strokes';

/**
 * Everything the editor can undo: the text, emoji and time, and the strokes of the drawing. They
 * share one history, so Undo is always the last thing the person did.
 */
export type Picture = {
  elements: readonly FlashElement[];
  strokes: readonly Stroke[];
};

export const emptyPicture: Picture = { elements: [], strokes: [] };

/**
 * A value and the steps of undo. A gesture changes `now` many times (`live`) and is one step when
 * it settles; a one-off change (`commit`) is one step; presses of one key on one element within a
 * short time are one step (`key`).
 */
export type History<T> = {
  now: T;
  past: readonly T[];
  /** The value before a gesture that has not settled yet. */
  base: T | null;
  key: string | null;
  at: number;
};

export type ElementHistory = History<Picture>;

export const emptyHistory = <T>(now: T): History<T> => ({
  now,
  past: [],
  base: null,
  key: null,
  at: 0,
});

export const emptyPictureHistory = (): ElementHistory => emptyHistory(emptyPicture);

const pushed = <T>(past: readonly T[], before: T): readonly T[] =>
  [...past, before].slice(-UNDO_STEPS);

/** A change in the middle of a gesture: shown, not yet a step. */
export function live<T>(history: History<T>, now: T): History<T> {
  return { ...history, now, base: history.base ?? history.now, key: null };
}

/** The end of a gesture: one step if anything changed. */
export function settle<T>(history: History<T>): History<T> {
  const { base } = history;
  if (!base) return history;
  const changed = base !== history.now;
  return { ...history, past: changed ? pushed(history.past, base) : history.past, base: null };
}

/** One change that is a step by itself; the same `key` again within `COALESCE_MS` joins the step before. */
export function commit<T>(
  history: History<T>,
  now: T,
  at: number,
  key: string | null = null,
): History<T> {
  const settled = settle(history);
  if (now === settled.now) return settled;
  const joins = key !== null && key === settled.key && at - settled.at < COALESCE_MS;
  return {
    now,
    past: joins ? settled.past : pushed(settled.past, settled.now),
    base: null,
    key,
    at,
  };
}

/** One step back; with nothing to undo, the same history. */
export function undo<T>(history: History<T>): History<T> {
  const settled = settle(history);
  const before = settled.past.at(-1);
  if (!before) return settled;
  return { now: before, past: settled.past.slice(0, -1), base: null, key: null, at: 0 };
}

export const canUndo = <T>(history: History<T>): boolean =>
  history.past.length > 0 || (history.base !== null && history.base !== history.now);

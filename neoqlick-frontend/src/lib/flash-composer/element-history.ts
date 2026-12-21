import type { FlashElement } from './elements';
import { COALESCE_MS, UNDO_STEPS } from './limits';

/**
 * The elements of the Flash and the steps of undo. A gesture changes `now` many times (`live`) and
 * is one step when it settles; a one-off change (`commit`) is one step; presses of one key on one
 * element within a short time are one step (`key`).
 */
export type ElementHistory = {
  now: readonly FlashElement[];
  past: readonly (readonly FlashElement[])[];
  /** The elements before a gesture that has not settled yet. */
  base: readonly FlashElement[] | null;
  key: string | null;
  at: number;
};

export const emptyHistory = (): ElementHistory => ({
  now: [],
  past: [],
  base: null,
  key: null,
  at: 0,
});

const pushed = (
  past: ElementHistory['past'],
  before: readonly FlashElement[],
): ElementHistory['past'] => [...past, before].slice(-UNDO_STEPS);

/** A change in the middle of a gesture: shown, not yet a step. */
export function live(history: ElementHistory, now: readonly FlashElement[]): ElementHistory {
  return { ...history, now, base: history.base ?? history.now, key: null };
}

/** The end of a gesture: one step if anything changed. */
export function settle(history: ElementHistory): ElementHistory {
  const { base } = history;
  if (!base) return history;
  const changed = base !== history.now;
  return { ...history, past: changed ? pushed(history.past, base) : history.past, base: null };
}

/** One change that is a step by itself; the same `key` again within `COALESCE_MS` joins the step before. */
export function commit(
  history: ElementHistory,
  now: readonly FlashElement[],
  at: number,
  key: string | null = null,
): ElementHistory {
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
export function undo(history: ElementHistory): ElementHistory {
  const settled = settle(history);
  const before = settled.past.at(-1);
  if (!before) return settled;
  return { now: before, past: settled.past.slice(0, -1), base: null, key: null, at: 0 };
}

export const canUndo = (history: ElementHistory): boolean =>
  history.past.length > 0 || (history.base !== null && history.base !== history.now);

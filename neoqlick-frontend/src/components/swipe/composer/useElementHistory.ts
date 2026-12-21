'use client';

import { useCallback, useMemo, useReducer } from 'react';
import {
  canUndo,
  commit,
  emptyHistory,
  live,
  settle,
  undo,
  type ElementHistory,
} from '@/lib/flash-composer/element-history';
import type { FlashElement } from '@/lib/flash-composer/elements';

type Action =
  | { type: 'live'; now: readonly FlashElement[] }
  | { type: 'settle' }
  | { type: 'commit'; now: readonly FlashElement[]; at: number; key: string | null }
  | { type: 'undo' }
  | { type: 'reset' };

function reduce(history: ElementHistory, action: Action): ElementHistory {
  switch (action.type) {
    case 'live':
      return live(history, action.now);
    case 'settle':
      return settle(history);
    case 'commit':
      return commit(history, action.now, action.at, action.key);
    case 'undo':
      return undo(history);
    case 'reset':
      return emptyHistory();
  }
}

/** The elements of the Flash with their undo steps, and the few ways the editor changes them. */
export type ElementsApi = {
  elements: readonly FlashElement[];
  canUndo: boolean;
  live(next: readonly FlashElement[]): void;
  settle(): void;
  commit(next: readonly FlashElement[], key?: string | null): void;
  undo(): void;
  reset(): void;
};

export function useElementHistory(): ElementsApi {
  const [history, dispatch] = useReducer(reduce, undefined, emptyHistory);
  const liveNow = useCallback(
    (now: readonly FlashElement[]) => dispatch({ type: 'live', now }),
    [],
  );
  const settleNow = useCallback(() => dispatch({ type: 'settle' }), []);
  const commitNow = useCallback(
    (now: readonly FlashElement[], key: string | null = null) =>
      dispatch({ type: 'commit', now, at: Date.now(), key }),
    [],
  );
  const undoNow = useCallback(() => dispatch({ type: 'undo' }), []);
  const resetNow = useCallback(() => dispatch({ type: 'reset' }), []);
  return useMemo(
    () => ({
      elements: history.now,
      canUndo: canUndo(history),
      live: liveNow,
      settle: settleNow,
      commit: commitNow,
      undo: undoNow,
      reset: resetNow,
    }),
    [history, liveNow, settleNow, commitNow, undoNow, resetNow],
  );
}

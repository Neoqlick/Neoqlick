'use client';

import { useCallback, useMemo, useReducer } from 'react';
import {
  canUndo,
  commit,
  emptyPictureHistory,
  live,
  settle,
  undo,
  type ElementHistory,
  type Picture,
} from '@/lib/flash-composer/element-history';
import type { FlashElement } from '@/lib/flash-composer/elements';
import type { Stroke } from '@/lib/flash-composer/strokes';

type Update = (picture: Picture) => Picture;

type Action =
  | { type: 'live'; update: Update }
  | { type: 'settle' }
  | { type: 'commit'; update: Update; at: number; key: string | null }
  | { type: 'undo' }
  | { type: 'reset' };

function reduce(history: ElementHistory, action: Action): ElementHistory {
  switch (action.type) {
    case 'live':
      return live(history, action.update(history.now));
    case 'settle':
      return settle(history);
    case 'commit':
      return commit(history, action.update(history.now), action.at, action.key);
    case 'undo':
      return undo(history);
    case 'reset':
      return emptyPictureHistory();
  }
}

/** The elements and strokes of the Flash with their undo steps, and the few ways the editor changes them. */
export type ElementsApi = {
  elements: readonly FlashElement[];
  strokes: readonly Stroke[];
  /** The picture as one value: it changes with every edit, so a note about it can tell it is stale. */
  picture: Picture;
  canUndo: boolean;
  live(next: readonly FlashElement[]): void;
  settle(): void;
  commit(next: readonly FlashElement[], key?: string | null): void;
  /** A stroke is one step. */
  addStroke(stroke: Stroke): void;
  undo(): void;
  reset(): void;
};

const withElements =
  (elements: readonly FlashElement[]): Update =>
  (picture) =>
    elements === picture.elements ? picture : { ...picture, elements };

export function useElementHistory(): ElementsApi {
  const [history, dispatch] = useReducer(reduce, undefined, emptyPictureHistory);
  const liveNow = useCallback(
    (next: readonly FlashElement[]) => dispatch({ type: 'live', update: withElements(next) }),
    [],
  );
  const settleNow = useCallback(() => dispatch({ type: 'settle' }), []);
  const commitNow = useCallback(
    (next: readonly FlashElement[], key: string | null = null) =>
      dispatch({ type: 'commit', update: withElements(next), at: Date.now(), key }),
    [],
  );
  const addStroke = useCallback(
    (stroke: Stroke) =>
      dispatch({
        type: 'commit',
        update: (picture) => ({ ...picture, strokes: [...picture.strokes, stroke] }),
        at: Date.now(),
        key: null,
      }),
    [],
  );
  const undoNow = useCallback(() => dispatch({ type: 'undo' }), []);
  const resetNow = useCallback(() => dispatch({ type: 'reset' }), []);
  return useMemo(
    () => ({
      elements: history.now.elements,
      strokes: history.now.strokes,
      picture: history.now,
      canUndo: canUndo(history),
      live: liveNow,
      settle: settleNow,
      commit: commitNow,
      addStroke,
      undo: undoNow,
      reset: resetNow,
    }),
    [history, liveNow, settleNow, commitNow, addStroke, undoNow, resetNow],
  );
}

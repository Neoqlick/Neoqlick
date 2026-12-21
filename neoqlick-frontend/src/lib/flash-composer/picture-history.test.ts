import { describe, expect, it } from 'vitest';
import {
  canUndo,
  commit,
  emptyPicture,
  emptyPictureHistory,
  live,
  settle,
  undo,
  type Picture,
} from './element-history';
import { UNDO_STEPS } from './limits';
import { textBox } from './test-elements';
import type { Stroke } from './strokes';

const stroke = (id: string): Stroke => ({
  id,
  tool: 'pen',
  color: 'white',
  size: 'medium',
  points: [
    [0, 0],
    [1, 1],
  ],
});
const withStroke = (picture: Picture, id: string): Picture => ({
  ...picture,
  strokes: [...picture.strokes, stroke(id)],
});
const withText = (picture: Picture, id: string): Picture => ({
  ...picture,
  elements: [...picture.elements, textBox({ id })],
});

describe('one history for the elements and the strokes', () => {
  it('is 100 steps', () => {
    expect(UNDO_STEPS).toBe(100);
  });

  it('undoes the last thing done, whichever kind it was, in the reverse order', () => {
    let h = emptyPictureHistory();
    h = commit(h, withStroke(h.now, 'a'), 0);
    h = commit(h, withText(h.now, 'b'), 1);
    h = commit(h, withStroke(h.now, 'c'), 2);
    expect(h.now.strokes.map((s) => s.id)).toEqual(['a', 'c']);
    h = undo(h);
    expect(h.now.strokes.map((s) => s.id)).toEqual(['a']);
    expect(h.now.elements).toHaveLength(1);
    h = undo(h);
    expect(h.now.elements).toHaveLength(0);
    expect(h.now.strokes).toHaveLength(1);
    h = undo(h);
    expect(h.now).toEqual(emptyPicture);
    expect(canUndo(h)).toBe(false);
  });

  it('undoes 100 strokes, one at a time, and no more than 100', () => {
    let h = emptyPictureHistory();
    for (let n = 0; n < UNDO_STEPS + 15; n += 1) h = commit(h, withStroke(h.now, `s${n}`), n);
    expect(h.past).toHaveLength(UNDO_STEPS);
    let undone = 0;
    while (canUndo(h)) {
      h = undo(h);
      undone += 1;
    }
    expect(undone).toBe(UNDO_STEPS);
    // The 15 oldest strokes stay: they are no longer a step.
    expect(h.now.strokes).toHaveLength(15);
  });

  it('keeps the strokes while an element is dragged, and the elements while a stroke is added', () => {
    let h = commit(emptyPictureHistory(), withText(emptyPicture, 't'), 0);
    h = commit(h, withStroke(h.now, 'a'), 1);
    h = live(h, { ...h.now, elements: [textBox({ id: 't', x: 0.9 })] });
    h = settle(h);
    expect(h.now.strokes).toHaveLength(1);
    h = undo(h);
    expect(h.now.elements[0]).toMatchObject({ x: 0.5 });
    expect(h.now.strokes).toHaveLength(1);
    h = undo(h);
    expect(h.now.strokes).toHaveLength(0);
    expect(h.now.elements).toHaveLength(1);
  });
});

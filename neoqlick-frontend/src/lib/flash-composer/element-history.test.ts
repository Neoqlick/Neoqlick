import { describe, expect, it } from 'vitest';
import { canUndo, commit, emptyHistory, live, settle, undo } from './element-history';
import { COALESCE_MS, UNDO_STEPS } from './limits';
import type { FlashElement } from './elements';
import { textBox } from './test-elements';

const empty = () => emptyHistory<readonly FlashElement[]>([]);

const one = [textBox({ id: 'a' })];
const two = [textBox({ id: 'a' }), textBox({ id: 'b' })];

describe('commit and undo', () => {
  it('makes each change one step and undoes them in turn', () => {
    let h = commit(empty(), one, 0);
    h = commit(h, two, 10);
    expect(h.now).toBe(two);
    expect(canUndo(h)).toBe(true);
    h = undo(h);
    expect(h.now).toBe(one);
    h = undo(h);
    expect(h.now).toEqual([]);
    expect(canUndo(h)).toBe(false);
    expect(undo(h)).toBe(h);
  });

  it('is not a step when nothing changed', () => {
    const h = commit(empty(), one, 0);
    expect(commit(h, h.now, 5)).toBe(h);
  });

  it('keeps at most 100 steps', () => {
    let h = empty();
    for (let at = 0; at < UNDO_STEPS + 20; at += 1) {
      h = commit(h, [textBox({ id: `n${at}`, x: at / 100 })], at);
    }
    expect(h.past).toHaveLength(UNDO_STEPS);
  });
});

describe('a gesture', () => {
  it('is one step however many moves it had', () => {
    let h = commit(empty(), one, 0);
    for (let at = 1; at <= 20; at += 1) h = live(h, [textBox({ id: 'a', x: at / 100 })]);
    h = settle(h);
    // The first commit is one step, the whole gesture the second.
    expect(h.past).toHaveLength(2);
    h = undo(h);
    expect(h.now).toBe(one);
  });

  it('is no step when it ends where it began', () => {
    let h = commit(empty(), one, 0);
    h = live(h, one);
    h = settle(h);
    expect(h.past).toHaveLength(1);
    expect(h.base).toBeNull();
  });

  it('is undone as a whole even before it settles', () => {
    let h = commit(empty(), one, 0);
    h = live(h, [textBox({ id: 'a', x: 0.9 })]);
    expect(canUndo(h)).toBe(true);
    h = undo(h);
    expect(h.now).toEqual(one);
  });

  it('puts a deletion by the trash in one step, when the move is taken back first', () => {
    let h = commit(empty(), one, 0);
    const before = h.now;
    h = live(h, [textBox({ id: 'a', y: 0.9 })]);
    h = live(h, before);
    h = commit(h, [], 5);
    expect(h.past).toHaveLength(2);
    h = undo(h);
    expect(h.now).toBe(before);
  });
});

describe('keys on one element', () => {
  it('join into one step within 800 ms, and not after', () => {
    let h = commit(empty(), one, 0);
    h = commit(h, [textBox({ id: 'a', x: 0.51 })], 100, 'a:move');
    h = commit(h, [textBox({ id: 'a', x: 0.52 })], 100 + COALESCE_MS - 1, 'a:move');
    expect(h.past).toHaveLength(2);
    h = commit(h, [textBox({ id: 'a', x: 0.53 })], 100 + COALESCE_MS - 1 + COALESCE_MS, 'a:move');
    expect(h.past).toHaveLength(3);
  });

  it('do not join across another key, another element or a step without a key', () => {
    let h = commit(empty(), one, 0);
    h = commit(h, [textBox({ id: 'a', x: 0.51 })], 10, 'a:move');
    h = commit(h, [textBox({ id: 'a', x: 0.51, scale: 2 })], 20, 'a:scale');
    h = commit(h, [textBox({ id: 'a', x: 0.6, scale: 2 })], 30, 'b:move');
    expect(h.past).toHaveLength(4);
  });
});

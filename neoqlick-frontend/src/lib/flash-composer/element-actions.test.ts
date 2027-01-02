import { describe, expect, it } from 'vitest';
import { actOnElement } from './element-actions';
import { emojiBox, textBox } from './test-elements';
import { keyAction } from './transform';

const list = [textBox({ id: 'a' }), emojiBox({ id: 'b' }), textBox({ id: 'c', text: 'x' })];

describe('actOnElement', () => {
  it('moves, scales and rotates only the element asked for', () => {
    const moved = actOnElement(list, 'b', keyAction('ArrowRight', false)!);
    expect(moved.kind).toBe('changed');
    if (moved.kind !== 'changed') return;
    expect(moved.next.map((e) => e.x)).toEqual([0.5, 0.51, 0.5]);
    const bigger = actOnElement(list, 'a', keyAction('+', false)!);
    if (bigger.kind !== 'changed') throw new Error('expected a change');
    expect(bigger.element.scale).toBeCloseTo(1.1);
    expect(bigger.next[1]).toBe(list[1]);
  });

  it('removes an element and says which one gets the focus: the one that took its place', () => {
    const middle = actOnElement(list, 'b', { kind: 'remove' });
    expect(middle).toMatchObject({ kind: 'removed', focus: 'c' });
    const last = actOnElement(list, 'c', { kind: 'remove' });
    expect(last).toMatchObject({ kind: 'removed', focus: 'b' });
    const only = actOnElement([list[0]!], 'a', { kind: 'remove' });
    expect(only).toMatchObject({ kind: 'removed', focus: null, next: [] });
  });

  it('edits a text and nothing else', () => {
    expect(actOnElement(list, 'a', { kind: 'edit' })).toEqual({ kind: 'edit' });
    expect(actOnElement(list, 'b', { kind: 'edit' })).toEqual({ kind: 'none' });
  });

  it('edits a poll, a question and a slider, but never a mention: that one is deleted and made again', () => {
    const at = { x: 0.5, y: 0.5, scale: 1, rotation: 0 };
    const asking = [
      { id: 'p', kind: 'poll', prompt: 'Q', options: ['a', 'b'], ...at },
      { id: 'q', kind: 'question', prompt: 'Q', ...at },
      { id: 's', kind: 'slider', prompt: 'Q', emoji: '🔥', ...at },
      { id: 'm', kind: 'mention', nickname: 'ana', ...at },
    ] as Parameters<typeof actOnElement>[0];
    for (const id of ['p', 'q', 's']) {
      expect(actOnElement(asking, id, { kind: 'edit' })).toEqual({ kind: 'edit' });
    }
    expect(actOnElement(asking, 'm', { kind: 'edit' })).toEqual({ kind: 'none' });
  });

  it('says which limit stopped it', () => {
    const edge = [textBox({ x: 1 })];
    expect(actOnElement(edge, 't1', { kind: 'move', dx: 0.01, dy: 0 })).toEqual({
      kind: 'none',
      limit: 'edge',
    });
    const huge = [textBox({ scale: 4 })];
    expect(actOnElement(huge, 't1', { kind: 'scale', by: 1.1 })).toEqual({
      kind: 'none',
      limit: 'largest',
    });
    const tiny = [textBox({ scale: 0.25 })];
    expect(actOnElement(tiny, 't1', { kind: 'scale', by: 1 / 1.1 })).toEqual({
      kind: 'none',
      limit: 'smallest',
    });
  });

  it('does nothing for an element that is not there', () => {
    expect(actOnElement(list, 'zz', { kind: 'remove' })).toEqual({ kind: 'none' });
  });
});

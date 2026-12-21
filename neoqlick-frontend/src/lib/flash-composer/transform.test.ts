import { describe, expect, it } from 'vitest';
import type { Placement } from './elements';
import {
  applyAction,
  coalesceKey,
  dragPlacement,
  inTrash,
  keyAction,
  pinchPlacement,
  snapRotation,
  trashCentre,
  TRASH,
} from './transform';

const frame = { width: 360, height: 640 };
const start: Placement = { x: 0.5, y: 0.5, scale: 1, rotation: 0 };

describe('dragPlacement', () => {
  it('moves by the pointer’s travel as a fraction of the frame', () => {
    const moved = dragPlacement(start, { x: 100, y: 100 }, { x: 136, y: 164 }, frame);
    expect(moved.x).toBeCloseTo(0.6);
    expect(moved.y).toBeCloseTo(0.6);
    expect(moved.scale).toBe(1);
  });

  it('keeps the centre inside the frame', () => {
    const out = dragPlacement(start, { x: 0, y: 0 }, { x: 5000, y: -5000 }, frame);
    expect(out.x).toBe(1);
    expect(out.y).toBe(0);
  });
});

describe('pinchPlacement', () => {
  const from = [
    { x: 100, y: 300 },
    { x: 200, y: 300 },
  ] as const;

  it('scales by the ratio of the distances', () => {
    const to = [
      { x: 50, y: 300 },
      { x: 250, y: 300 },
    ] as const;
    expect(pinchPlacement(start, from, to, frame).scale).toBeCloseTo(2);
    const closer = [
      { x: 125, y: 300 },
      { x: 175, y: 300 },
    ] as const;
    expect(pinchPlacement(start, from, closer, frame).scale).toBeCloseTo(0.5);
  });

  it('rotates by the change of the angle, in turns', () => {
    // The second pointer goes from straight right of the first to straight below it: a quarter turn.
    const to = [
      { x: 150, y: 250 },
      { x: 150, y: 350 },
    ] as const;
    expect(pinchPlacement(start, from, to, frame).rotation).toBeCloseTo(0.25);
  });

  it('follows the midpoint', () => {
    const to = [
      { x: 136, y: 364 },
      { x: 236, y: 364 },
    ] as const;
    const moved = pinchPlacement(start, from, to, frame);
    expect(moved.x).toBeCloseTo(0.6);
    expect(moved.y).toBeCloseTo(0.6);
  });

  it('keeps the scale in the API’s range of 0.25 to 4', () => {
    const wide = [
      { x: -2000, y: 300 },
      { x: 2000, y: 300 },
    ] as const;
    expect(pinchPlacement(start, from, wide, frame).scale).toBe(4);
    const tight = [
      { x: 149, y: 300 },
      { x: 151, y: 300 },
    ] as const;
    expect(pinchPlacement(start, from, tight, frame).scale).toBe(0.25);
  });

  it('leaves the scale when the two pointers are on one point', () => {
    const same = [
      { x: 100, y: 300 },
      { x: 100, y: 300 },
    ] as const;
    expect(pinchPlacement(start, same, from, frame).scale).toBe(1);
    expect(pinchPlacement(start, from, same, frame).scale).toBe(1);
  });
});

describe('snapRotation', () => {
  it('snaps within 2 degrees of a quarter turn and nowhere else', () => {
    expect(snapRotation(0.001)).toBe(0);
    expect(snapRotation(0.2517)).toBe(0.25);
    expect(snapRotation(0.5 - 1.9 / 360)).toBe(0.5);
    expect(snapRotation(0.5 - 3 / 360)).toBeCloseTo(0.5 - 3 / 360);
    expect(snapRotation(0.1)).toBeCloseTo(0.1);
  });

  it('turns a small negative angle into a turn that is still in [0, 1)', () => {
    expect(snapRotation(-0.001)).toBe(0);
    expect(snapRotation(-0.1)).toBeCloseTo(0.9);
    expect(snapRotation(1.2)).toBeCloseTo(0.2);
  });
});

describe('the trash target', () => {
  it('is at the bottom centre of the frame', () => {
    const centre = trashCentre(frame);
    expect(centre.x).toBe(180);
    expect(centre.y).toBeCloseTo(640 * (1 - TRASH.bottom) - TRASH.size / 2);
  });

  it('takes a pointer within 44 px of its centre and no further', () => {
    const c = trashCentre(frame);
    expect(inTrash(c, frame)).toBe(true);
    expect(inTrash({ x: c.x + TRASH.reach, y: c.y }, frame)).toBe(true);
    expect(inTrash({ x: c.x + TRASH.reach + 1, y: c.y }, frame)).toBe(false);
    expect(inTrash({ x: c.x, y: c.y - 200 }, frame)).toBe(false);
  });
});

describe('keyAction', () => {
  it('maps the keys of the spec', () => {
    expect(keyAction('ArrowLeft', false)).toEqual({ kind: 'move', dx: -0.01, dy: 0 });
    expect(keyAction('ArrowRight', false)).toEqual({ kind: 'move', dx: 0.01, dy: 0 });
    expect(keyAction('ArrowUp', false)).toEqual({ kind: 'move', dx: 0, dy: -0.01 });
    expect(keyAction('ArrowDown', true)).toEqual({ kind: 'move', dx: 0, dy: 0.05 });
    expect(keyAction('+', false)).toEqual({ kind: 'scale', by: 1.1 });
    expect(keyAction('-', false)?.kind).toBe('scale');
    expect(keyAction('[', false)).toMatchObject({ kind: 'rotate' });
    expect((keyAction('[', false) as { by: number }).by).toBeLessThan(0);
    expect((keyAction(']', false) as { by: number }).by).toBeGreaterThan(0);
    expect(keyAction('Delete', false)).toEqual({ kind: 'remove' });
    expect(keyAction('Backspace', false)).toEqual({ kind: 'remove' });
    expect(keyAction('Enter', false)).toEqual({ kind: 'edit' });
    expect(keyAction('a', false)).toBeNull();
    expect(keyAction('Escape', false)).toBeNull();
  });
});

describe('applyAction', () => {
  it('moves, scales by a tenth and rotates 5 degrees, inside the limits', () => {
    expect(applyAction(start, { kind: 'move', dx: 0.01, dy: 0 }).x).toBeCloseTo(0.51);
    expect(applyAction(start, { kind: 'scale', by: 1.1 }).scale).toBeCloseTo(1.1);
    const turned = applyAction(start, keyAction(']', false)!);
    expect(turned.rotation * 360).toBeCloseTo(5);
    const back = applyAction(start, keyAction('[', false)!);
    expect(back.rotation * 360).toBeCloseTo(355);
    expect(applyAction({ ...start, x: 1 }, { kind: 'move', dx: 0.05, dy: 0 }).x).toBe(1);
    expect(applyAction({ ...start, scale: 4 }, { kind: 'scale', by: 1.1 }).scale).toBe(4);
  });

  it('leaves the placement for actions that do not change it', () => {
    expect(applyAction(start, { kind: 'remove' })).toBe(start);
    expect(applyAction(start, { kind: 'edit' })).toBe(start);
  });

  it('joins presses of one kind on one element into one undo step', () => {
    const left = keyAction('ArrowLeft', false)!;
    const up = keyAction('ArrowUp', false)!;
    expect(coalesceKey('a', left)).toBe(coalesceKey('a', up));
    expect(coalesceKey('a', left)).not.toBe(coalesceKey('b', left));
    expect(coalesceKey('a', left)).not.toBe(coalesceKey('a', keyAction('+', false)!));
  });
});

import { clampPlacement, type Placement } from './elements';

export type Point = { x: number; y: number };
export type Size2 = { width: number; height: number };

/** A fraction of a turn is a full circle at 1. */
const TURN = Math.PI * 2;
/** A rotation this close to a quarter turn snaps to it (2 degrees, as a fraction of a turn). */
export const SNAP_TURN = 2 / 360;

/** Moves an element by a pointer's travel in pixels over a frame of `frame` pixels. */
export function dragPlacement(start: Placement, from: Point, to: Point, frame: Size2): Placement {
  return clampPlacement({
    ...start,
    x: start.x + (to.x - from.x) / frame.width,
    y: start.y + (to.y - from.y) / frame.height,
  });
}

const distance = (a: Point, b: Point): number => Math.hypot(b.x - a.x, b.y - a.y);
const angle = (a: Point, b: Point): number => Math.atan2(b.y - a.y, b.x - a.x);
const middle = (a: Point, b: Point): Point => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

/** Whole quarter turns snap: 0, 0.25, 0.5 and 0.75 within 2 degrees. */
export function snapRotation(turn: number): number {
  const wrapped = turn - Math.floor(turn);
  const nearest = Math.round(wrapped * 4) / 4;
  return Math.abs(wrapped - nearest) <= SNAP_TURN ? nearest - Math.floor(nearest) : wrapped;
}

/**
 * Two pointers: the scale follows the ratio of their distance, the rotation the change of their
 * angle, the position the movement of their midpoint. Two pointers on one point (a distance of 0)
 * give no ratio and leave the scale as it was.
 */
export function pinchPlacement(
  start: Placement,
  from: readonly [Point, Point],
  to: readonly [Point, Point],
  frame: Size2,
): Placement {
  const before = distance(from[0], from[1]);
  const after = distance(to[0], to[1]);
  const ratio = before > 0 && after > 0 ? after / before : 1;
  const turned = (angle(to[0], to[1]) - angle(from[0], from[1])) / TURN;
  const moved = { from: middle(from[0], from[1]), to: middle(to[0], to[1]) };
  const place = dragPlacement(start, moved.from, moved.to, frame);
  return clampPlacement({
    ...place,
    scale: start.scale * ratio,
    rotation: snapRotation(start.rotation + turned),
  });
}

/** The trash target: a circle at the bottom of the frame; a pointer within `reach` of its centre drops there. */
export const TRASH = { size: 56, reach: 44, bottom: 0.06 } as const;

export function trashCentre(frame: Size2): Point {
  return { x: frame.width / 2, y: frame.height * (1 - TRASH.bottom) - TRASH.size / 2 };
}

export function inTrash(pointer: Point, frame: Size2): boolean {
  return distance(pointer, trashCentre(frame)) <= TRASH.reach;
}

/** What a key does to the focused element. */
export type KeyAction =
  | { kind: 'move'; dx: number; dy: number }
  | { kind: 'scale'; by: number }
  | { kind: 'rotate'; by: number }
  | { kind: 'remove' }
  | { kind: 'edit' };

export const MOVE_STEP = 0.01;
export const MOVE_STEP_BIG = 0.05;
export const SCALE_STEP = 1.1;
export const ROTATE_STEP = 5 / 360;

/** The key map of the spec: arrows, `+` and `-`, `[` and `]`, Delete, and Enter to edit a text. */
export function keyAction(key: string, shift: boolean): KeyAction | null {
  const step = shift ? MOVE_STEP_BIG : MOVE_STEP;
  switch (key) {
    case 'ArrowLeft':
      return { kind: 'move', dx: -step, dy: 0 };
    case 'ArrowRight':
      return { kind: 'move', dx: step, dy: 0 };
    case 'ArrowUp':
      return { kind: 'move', dx: 0, dy: -step };
    case 'ArrowDown':
      return { kind: 'move', dx: 0, dy: step };
    case '+':
    case '=':
      return { kind: 'scale', by: SCALE_STEP };
    case '-':
    case '_':
      return { kind: 'scale', by: 1 / SCALE_STEP };
    case '[':
      return { kind: 'rotate', by: -ROTATE_STEP };
    case ']':
      return { kind: 'rotate', by: ROTATE_STEP };
    case 'Delete':
    case 'Backspace':
      return { kind: 'remove' };
    case 'Enter':
      return { kind: 'edit' };
    default:
      return null;
  }
}

/** The new placement after a key action that changes it (move, scale, rotate), else the same one. */
export function applyAction(place: Placement, action: KeyAction): Placement {
  switch (action.kind) {
    case 'move':
      return clampPlacement({ ...place, x: place.x + action.dx, y: place.y + action.dy });
    case 'scale':
      return clampPlacement({ ...place, scale: place.scale * action.by });
    case 'rotate':
      return clampPlacement({ ...place, rotation: place.rotation + action.by });
    default:
      return place;
  }
}

/** Presses of one kind on one element are one undo step: the key says which. */
export const coalesceKey = (id: string, action: KeyAction): string =>
  `${id}:${action.kind === 'move' ? 'move' : action.kind}`;

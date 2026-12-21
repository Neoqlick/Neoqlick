import type { ColorKey } from './elements';
import {
  MAX_DRAWING_POINTS,
  MAX_STROKES,
  MAX_STROKE_POINTS,
  MIN_POINT_GAP,
  OVERLAY_HEIGHT,
  OVERLAY_WIDTH,
  SIMPLIFY_TOLERANCE,
} from './limits';

export const DRAW_TOOLS = ['pen', 'marker', 'highlighter', 'eraser'] as const;
export type DrawTool = (typeof DRAW_TOOLS)[number];
export const DRAW_SIZES = ['thin', 'medium', 'thick'] as const;
export type DrawSize = (typeof DRAW_SIZES)[number];

/** A point as fractions of the frame, 0 to 1 on both axes. */
export type StrokePoint = readonly [number, number];

export type Stroke = {
  id: string;
  tool: DrawTool;
  /** Not used by the eraser. */
  color: ColorKey;
  size: DrawSize;
  points: readonly StrokePoint[];
};

/** What the next stroke is made with: the last tool, colour and size used. */
export type Brush = Pick<Stroke, 'tool' | 'color' | 'size'>;
export const DEFAULT_BRUSH: Brush = { tool: 'pen', color: 'white', size: 'medium' };

/** The width of a line in px of the 1080 px frame. */
export const STROKE_WIDTH: Record<DrawTool, Record<DrawSize, number>> = {
  pen: { thin: 6, medium: 12, thick: 22 },
  marker: { thin: 20, medium: 36, thick: 60 },
  highlighter: { thin: 36, medium: 56, thick: 84 },
  eraser: { thin: 24, medium: 48, thick: 96 },
};

/** Whether a tool leaves ink (every one but the eraser): those stop while the meter is full. */
export const addsInk = (tool: DrawTool): boolean => tool !== 'eraser';

const round4 = (value: number): number => Math.round(value * 10_000) / 10_000;

/** A point of the frame from where the pointer is in it (`x`, `y` and the frame's size in CSS px). */
export function framePoint(x: number, y: number, width: number, height: number): StrokePoint {
  const unit = (value: number, size: number) => Math.min(1, Math.max(0, value / size));
  return [round4(unit(x, width)), round4(unit(y, height))];
}

/** Distance in px of the 1080 frame. */
const px = (a: StrokePoint, b: StrokePoint): number =>
  Math.hypot((a[0] - b[0]) * OVERLAY_WIDTH, (a[1] - b[1]) * OVERLAY_HEIGHT);

/**
 * Takes one more point while a stroke is drawn: dropped when it is too close to the last one, and
 * ignored once the stroke has the most points it may have. Returns the same list when nothing is added.
 */
export function takePoint(
  points: readonly StrokePoint[],
  next: StrokePoint,
): readonly StrokePoint[] {
  if (points.length >= MAX_STROKE_POINTS) return points;
  const last = points.at(-1);
  if (last && px(last, next) < MIN_POINT_GAP) return points;
  return [...points, next];
}

/** Ramer-Douglas-Peucker without recursion: the points kept are never further than `tolerance` px from the line. */
export function simplify(
  points: readonly StrokePoint[],
  tolerance: number = SIMPLIFY_TOLERANCE,
): readonly StrokePoint[] {
  if (points.length <= 2) return points;
  const keep = Array.from({ length: points.length }, () => false);
  keep[0] = true;
  keep[points.length - 1] = true;
  const stack: [number, number][] = [[0, points.length - 1]];
  const X = OVERLAY_WIDTH;
  const Y = OVERLAY_HEIGHT;
  while (stack.length > 0) {
    const [from, to] = stack.pop()!;
    const a = points[from]!;
    const b = points[to]!;
    const ax = a[0] * X;
    const ay = a[1] * Y;
    const dx = b[0] * X - ax;
    const dy = b[1] * Y - ay;
    const length = Math.hypot(dx, dy);
    let far = -1;
    let farthest = tolerance;
    for (let at = from + 1; at < to; at += 1) {
      const p = points[at]!;
      const ox = p[0] * X - ax;
      const oy = p[1] * Y - ay;
      const away = length === 0 ? Math.hypot(ox, oy) : Math.abs(dx * oy - dy * ox) / length;
      if (away > farthest) {
        farthest = away;
        far = at;
      }
    }
    if (far !== -1) {
      keep[far] = true;
      stack.push([from, far], [far, to]);
    }
  }
  return points.filter((_, at) => keep[at]);
}

/**
 * What a released stroke is kept as: simplified, and with at least two points so a tap is a dot
 * (a line of no length with a cap draws one).
 */
export function finishPoints(points: readonly StrokePoint[]): readonly StrokePoint[] {
  const kept = simplify(points);
  const only = kept[0];
  return kept.length === 1 && only ? [only, only] : kept;
}

export const pointCount = (strokes: readonly Stroke[]): number =>
  strokes.reduce((sum, stroke) => sum + stroke.points.length, 0);

/** Why one more stroke cannot start, or null when it can. */
export function strokeLimit(strokes: readonly Stroke[]): 'strokes' | 'points' | null {
  if (strokes.length >= MAX_STROKES) return 'strokes';
  if (pointCount(strokes) >= MAX_DRAWING_POINTS) return 'points';
  return null;
}

/** Whether a released stroke still fits the picture's points. */
export const fits = (strokes: readonly Stroke[], stroke: Stroke): boolean =>
  pointCount(strokes) + stroke.points.length <= MAX_DRAWING_POINTS;

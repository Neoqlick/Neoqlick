import { describe, expect, it } from 'vitest';
import {
  HIGHLIGHTER_ALPHA,
  MAX_DRAWING_POINTS,
  MAX_STROKE_POINTS,
  MAX_STROKES,
  MIN_POINT_GAP,
  OVERLAY_HEIGHT,
  OVERLAY_WIDTH,
  SIMPLIFY_TOLERANCE,
} from './limits';
import {
  addsInk,
  DRAW_SIZES,
  DRAW_TOOLS,
  finishPoints,
  fits,
  framePoint,
  pointCount,
  simplify,
  strokeLimit,
  STROKE_WIDTH,
  takePoint,
  type Stroke,
  type StrokePoint,
} from './strokes';

const stroke = (points: readonly StrokePoint[], patch: Partial<Stroke> = {}): Stroke => ({
  id: 's',
  tool: 'pen',
  color: 'white',
  size: 'medium',
  points,
  ...patch,
});

/** A point `x` and `y` px (of the 1080 frame) from the corner. */
const at = (x: number, y: number): StrokePoint => [x / OVERLAY_WIDTH, y / OVERLAY_HEIGHT];

describe('the numbers', () => {
  it('are the spec’s: sizes per tool, the highlighter at 40 %, caps and tolerances', () => {
    expect(DRAW_TOOLS).toEqual(['pen', 'marker', 'highlighter', 'eraser']);
    expect(DRAW_SIZES).toEqual(['thin', 'medium', 'thick']);
    expect(STROKE_WIDTH.pen).toEqual({ thin: 6, medium: 12, thick: 22 });
    expect(STROKE_WIDTH.marker).toEqual({ thin: 20, medium: 36, thick: 60 });
    expect(STROKE_WIDTH.highlighter).toEqual({ thin: 36, medium: 56, thick: 84 });
    expect(STROKE_WIDTH.eraser).toEqual({ thin: 24, medium: 48, thick: 96 });
    expect(HIGHLIGHTER_ALPHA).toBe(0.4);
    expect(MAX_STROKES).toBe(200);
    expect(MAX_DRAWING_POINTS).toBe(40_000);
    expect(MAX_STROKE_POINTS).toBe(3000);
    expect(MIN_POINT_GAP).toBe(2);
    expect(SIMPLIFY_TOLERANCE).toBe(0.75);
  });

  it('keep the marker and the highlighter thicker than the pen, and all three sizes growing', () => {
    for (const tool of DRAW_TOOLS) {
      const sizes = DRAW_SIZES.map((size) => STROKE_WIDTH[tool][size]);
      expect(sizes).toEqual(sizes.toSorted((a, b) => a - b));
    }
    expect(STROKE_WIDTH.marker.thin).toBeGreaterThan(STROKE_WIDTH.pen.thick - 3);
  });

  it('tell which tools leave ink: every one but the eraser', () => {
    expect(DRAW_TOOLS.filter(addsInk)).toEqual(['pen', 'marker', 'highlighter']);
  });

  it('say what the highlighter does to the meter: one pass is under the 128 the API counts, two are over', () => {
    const one = Math.round(255 * HIGHLIGHTER_ALPHA);
    const two = Math.round(255 * (1 - (1 - HIGHLIGHTER_ALPHA) ** 2));
    expect(one).toBeLessThan(128);
    expect(two).toBeGreaterThanOrEqual(128);
  });
});

describe('framePoint', () => {
  it('is the pointer as fractions of the frame, rounded to a 10,000th', () => {
    expect(framePoint(90, 160, 360, 640)).toEqual([0.25, 0.25]);
    expect(framePoint(1, 1, 3, 3)).toEqual([0.3333, 0.3333]);
  });

  it('never leaves the frame: a pointer outside is put on the edge', () => {
    expect(framePoint(-20, 700, 360, 640)).toEqual([0, 1]);
    expect(framePoint(400, -1, 360, 640)).toEqual([1, 0]);
  });
});

describe('takePoint', () => {
  it('drops a point that is less than 2 px of the 1080 frame from the last one', () => {
    const first = [at(100, 100)];
    expect(takePoint(first, at(101, 100))).toBe(first);
    expect(takePoint(first, at(100, 101.9))).toBe(first);
    expect(takePoint(first, at(102, 100))).toHaveLength(2);
  });

  it('takes at most 3,000 points: the rest are ignored', () => {
    let points: readonly StrokePoint[] = [];
    for (let n = 0; n < MAX_STROKE_POINTS + 50; n += 1) points = takePoint(points, at(n * 3, 10));
    expect(points).toHaveLength(MAX_STROKE_POINTS);
    expect(takePoint(points, at(5000, 10))).toBe(points);
  });
});

describe('simplify', () => {
  it('keeps the two ends of a straight line and drops what is on it', () => {
    const line = Array.from({ length: 50 }, (_, n) => at(n * 10, n * 10));
    expect(simplify(line)).toEqual([line[0], line[49]]);
  });

  it('keeps a corner, and a bump of more than the tolerance, and drops one of less', () => {
    const corner = [at(0, 0), at(100, 0), at(200, 0), at(200, 100), at(200, 200)];
    expect(simplify(corner)).toEqual([corner[0], corner[2], corner[4]]);
    expect(simplify([at(0, 0), at(100, 1), at(200, 0)])).toHaveLength(3);
    expect(simplify([at(0, 0), at(100, 0.5), at(200, 0)])).toHaveLength(2);
  });

  it('measures in pixels of the frame, not in fractions: the frame is taller than wide', () => {
    // 1 px of height is a smaller fraction than 1 px of width, and both are over 0.75 px.
    expect(simplify([at(0, 0), at(500, 1), at(1000, 0)])).toHaveLength(3);
    expect(
      simplify([
        [0, 0],
        [0.5, 0.0005],
        [1, 0],
      ]),
    ).toHaveLength(3);
  });

  it('is never further from the original than the tolerance', () => {
    const wave = Array.from({ length: 400 }, (_, n) => at(n * 2.5, 300 + Math.sin(n / 9) * 120));
    const kept = simplify(wave);
    expect(kept.length).toBeLessThan(wave.length);
    for (const point of wave) {
      const x = point[0] * OVERLAY_WIDTH;
      const y = point[1] * OVERLAY_HEIGHT;
      const near = kept.slice(1).some((to, n) => {
        const a = kept[n]!;
        const [ax, ay, bx, by] = [
          a[0] * OVERLAY_WIDTH,
          a[1] * OVERLAY_HEIGHT,
          to[0] * OVERLAY_WIDTH,
          to[1] * OVERLAY_HEIGHT,
        ];
        const length = Math.hypot(bx - ax, by - ay);
        const t = Math.max(
          0,
          Math.min(1, ((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / length ** 2),
        );
        return (
          Math.hypot(x - (ax + t * (bx - ax)), y - (ay + t * (by - ay))) <=
          SIMPLIFY_TOLERANCE + 1e-6
        );
      });
      expect(near).toBe(true);
    }
  });

  it('copes with thousands of points without recursing (a long scribble)', () => {
    const scribble = Array.from({ length: 3000 }, (_, n) => at((n * 7) % 1000, (n * 13) % 1900));
    expect(() => simplify(scribble)).not.toThrow();
  });
});

describe('finishPoints', () => {
  it('makes a tap a line of no length, so a cap draws a dot', () => {
    const tap = [at(40, 40)];
    expect(finishPoints(tap)).toEqual([tap[0], tap[0]]);
  });

  it('leaves a stroke with two or more points to simplify alone', () => {
    const two = [at(0, 0), at(50, 50)];
    expect(finishPoints(two)).toEqual(two);
  });
});

describe('the picture’s limits', () => {
  const many = (count: number, each = 2) =>
    Array.from({ length: count }, () => stroke(Array.from({ length: each }, () => at(1, 1))));

  it('stops at 200 strokes and at 40,000 points, and not before', () => {
    expect(strokeLimit(many(MAX_STROKES - 1))).toBeNull();
    expect(strokeLimit(many(MAX_STROKES))).toBe('strokes');
    expect(strokeLimit(many(20, MAX_DRAWING_POINTS / 20 - 1))).toBeNull();
    expect(strokeLimit(many(20, MAX_DRAWING_POINTS / 20))).toBe('points');
  });

  it('counts points over all the strokes, and says whether a new stroke still fits', () => {
    const kept = many(2, 1000);
    expect(pointCount(kept)).toBe(2000);
    const room = MAX_DRAWING_POINTS - 2000;
    expect(fits(kept, stroke(Array.from({ length: room }, () => at(1, 1))))).toBe(true);
    expect(fits(kept, stroke(Array.from({ length: room + 1 }, () => at(1, 1))))).toBe(false);
  });
});

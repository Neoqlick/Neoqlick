import { describe, expect, it } from 'vitest';
import { colorValue } from './elements';
import { OVERLAY_HEIGHT, OVERLAY_WIDTH } from './limits';
import { paintStrokes, type PaintContext } from './stroke-paint';
import type { Stroke } from './strokes';

type Call = { kind: string; args: unknown[]; state?: Record<string, unknown> };

/** A context that writes down what was asked of it, with the settings in force at each `stroke`. */
function recorder() {
  const calls: Call[] = [];
  const state: Record<string, unknown> = {};
  const saved: Record<string, unknown>[] = [];
  const context = new Proxy(
    {},
    {
      get(_, name: string) {
        if (name === 'save') {
          return () => {
            calls.push({ kind: 'save', args: [] });
            saved.push({ ...state });
          };
        }
        if (name === 'restore') {
          return () => {
            calls.push({ kind: 'restore', args: [] });
            for (const key of Object.keys(state)) delete state[key];
            Object.assign(state, saved.pop());
          };
        }
        return (...args: unknown[]) =>
          calls.push({ kind: name, args, state: name === 'stroke' ? { ...state } : undefined });
      },
      set(_, name: string, value: unknown) {
        state[name] = value;
        return true;
      },
    },
  ) as unknown as PaintContext;
  return { context, calls, state };
}

const stroke = (patch: Partial<Stroke> = {}): Stroke => ({
  id: 's',
  tool: 'pen',
  color: 'coral',
  size: 'medium',
  points: [
    [0.1, 0.2],
    [0.5, 0.6],
  ],
  ...patch,
});

const painted = (strokes: Stroke[]) => {
  const { context, calls } = recorder();
  paintStrokes(context, strokes);
  return calls.filter((call) => call.kind === 'stroke').map((call) => call.state!);
};

describe('paintStrokes', () => {
  it('walks the points in the 1080 by 1920 frame, once per stroke', () => {
    const { context, calls } = recorder();
    paintStrokes(context, [stroke()]);
    expect(calls.map((call) => call.kind)).toEqual([
      'save',
      'beginPath',
      'moveTo',
      'lineTo',
      'stroke',
      'restore',
    ]);
    expect(calls[2]!.args).toEqual([0.1 * OVERLAY_WIDTH, 0.2 * OVERLAY_HEIGHT]);
    expect(calls[3]!.args).toEqual([0.5 * OVERLAY_WIDTH, 0.6 * OVERLAY_HEIGHT]);
  });

  it('paints a pen opaque with a round cap in the colour chosen and the width of its size', () => {
    const [pen] = painted([stroke()]);
    expect(pen).toMatchObject({
      strokeStyle: colorValue('coral'),
      globalAlpha: 1,
      lineWidth: 12,
      lineCap: 'round',
      globalCompositeOperation: 'source-over',
    });
    expect(painted([stroke({ tool: 'marker', size: 'thick' })])[0]).toMatchObject({
      lineWidth: 60,
      lineCap: 'round',
      globalAlpha: 1,
    });
  });

  it('paints the highlighter at 40 % with a square cap, plain source-over, never a multiply', () => {
    const [light] = painted([stroke({ tool: 'highlighter', size: 'thin' })]);
    expect(light).toMatchObject({
      globalAlpha: 0.4,
      lineCap: 'square',
      lineWidth: 36,
      globalCompositeOperation: 'source-over',
    });
  });

  it('paints the eraser as removal of what is there, never in a colour', () => {
    const [eraser] = painted([stroke({ tool: 'eraser', size: 'thick' })]);
    expect(eraser).toMatchObject({
      globalCompositeOperation: 'destination-out',
      lineWidth: 96,
      globalAlpha: 1,
      lineCap: 'round',
    });
  });

  it('keeps the order of the strokes, so an eraser takes away only what came before it', () => {
    const order = painted([
      stroke({ tool: 'pen' }),
      stroke({ tool: 'eraser' }),
      stroke({ tool: 'marker' }),
    ]).map((state) => state.globalCompositeOperation);
    expect(order).toEqual(['source-over', 'destination-out', 'source-over']);
  });

  it('does not let one stroke’s settings leak into the next', () => {
    const [, next] = painted([stroke({ tool: 'highlighter' }), stroke({ tool: 'pen' })]);
    expect(next).toMatchObject({ globalAlpha: 1, lineCap: 'round' });
  });

  it('draws a stroke of one point as a line of no length, which the cap makes a dot', () => {
    const { context, calls } = recorder();
    paintStrokes(context, [stroke({ points: [[0.3, 0.3]] })]);
    const lines = calls.filter((call) => call.kind === 'lineTo');
    expect(lines).toHaveLength(1);
    expect(lines[0]!.args).toEqual(calls.find((call) => call.kind === 'moveTo')!.args);
  });

  it('paints nothing for a stroke with no points', () => {
    const { context, calls } = recorder();
    paintStrokes(context, [stroke({ points: [] })]);
    expect(calls).toEqual([]);
  });
});

import { describe, expect, it, vi } from 'vitest';
import { COVERAGE_LIMIT_PERCENT, OVERLAY_MAX_BYTES, OVERLAY_WIDTH } from './limits';
import { liveMeter, renderOverlay, type OverlayEnv } from './overlay';
import { textBox } from './test-elements';
import type { Stroke } from './strokes';

const stroke = (patch: Partial<Stroke> = {}): Stroke => ({
  id: 's1',
  tool: 'pen',
  color: 'white',
  size: 'medium',
  points: [
    [0.1, 0.1],
    [0.9, 0.9],
  ],
  ...patch,
});

const TOTAL = 1000;

function env(covered: number, bytes = 5000, png: Blob | null | 'none' = 'none'): OverlayEnv {
  const blob = png === 'none' ? new Blob([new Uint8Array(bytes)], { type: 'image/png' }) : png;
  return {
    load: async () => true,
    draw: () => ({ covered, total: TOTAL, png: async () => blob }),
  };
}

describe('renderOverlay', () => {
  it('draws nothing for a Flash with no element: there is no overlay part', async () => {
    const draw = vi.fn();
    const result = await renderOverlay([], { load: async () => true, draw });
    expect(result).toEqual({ kind: 'none' });
    expect(draw).not.toHaveBeenCalled();
  });

  it('draws nothing for a Flash with stickers only: they are data, never part of the picture', async () => {
    const draw = vi.fn();
    const at = { x: 0.5, y: 0.5, scale: 1, rotation: 0 };
    const result = await renderOverlay(
      [
        { id: 'a', kind: 'poll', prompt: 'Q', options: ['a', 'b'], ...at },
        { id: 'b', kind: 'mention', nickname: 'ana', ...at },
      ] as Parameters<typeof renderOverlay>[0],
      { load: async () => true, draw },
    );
    expect(result).toEqual({ kind: 'none' });
    expect(draw).not.toHaveBeenCalled();
  });

  it('draws at the full size and gives the PNG when the cover is within the limit', async () => {
    const draw = vi.fn(env(100).draw);
    const result = await renderOverlay([textBox()], { load: async () => true, draw });
    expect(draw).toHaveBeenCalledWith(expect.anything(), OVERLAY_WIDTH, []);
    expect(result.kind).toBe('ok');
  });

  it('allows exactly the limit', async () => {
    const result = await renderOverlay([textBox()], env((TOTAL * COVERAGE_LIMIT_PERCENT) / 100));
    expect(result.kind).toBe('ok');
  });

  it('stops one pixel past the limit and never encodes the PNG', async () => {
    const png = vi.fn(async () => new Blob(['x']));
    const result = await renderOverlay([textBox()], {
      load: async () => true,
      draw: () => ({ covered: (TOTAL * COVERAGE_LIMIT_PERCENT) / 100 + 1, total: TOTAL, png }),
    });
    expect(result.kind).toBe('over');
    expect(png).not.toHaveBeenCalled();
  });

  it('refuses a PNG over 3.5 MiB and takes one of exactly that size', async () => {
    const at = await renderOverlay([textBox()], env(10, OVERLAY_MAX_BYTES));
    expect(at.kind).toBe('ok');
    const past = await renderOverlay([textBox()], env(10, OVERLAY_MAX_BYTES + 1));
    expect(past).toMatchObject({ kind: 'tooBig', bytes: OVERLAY_MAX_BYTES + 1 });
  });

  it('fails when the browser cannot draw, read back or encode', async () => {
    const cannotDraw = await renderOverlay([textBox()], {
      load: async () => true,
      draw: () => null,
    });
    expect(cannotDraw.kind).toBe('failed');
    expect((await renderOverlay([textBox()], env(10, 0, null))).kind).toBe('failed');
    expect((await renderOverlay([textBox()], env(10, 0))).kind).toBe('failed');
  });

  it('waits for the fonts before it draws', async () => {
    const order: string[] = [];
    await renderOverlay([textBox()], {
      load: async () => {
        order.push('load');
        return true;
      },
      draw: () => {
        order.push('draw');
        return null;
      },
    });
    expect(order).toEqual(['load', 'draw']);
  });
});

describe('liveMeter', () => {
  it('measures what is drawn at the width given', () => {
    const draw = vi.fn(env(165).draw);
    const meter = liveMeter([textBox()], { draw }, 540);
    expect(draw).toHaveBeenCalledWith(expect.anything(), 540, []);
    expect(meter?.percent).toBe(50);
  });

  it('is empty with no element and unknown when it cannot be drawn', () => {
    expect(liveMeter([], { draw: () => null }, 540)?.percent).toBe(0);
    expect(liveMeter([textBox()], { draw: () => null }, 540)).toBeNull();
  });
});

describe('the drawing in the overlay', () => {
  it('is an overlay of its own: strokes alone are not "nothing to send"', async () => {
    const draw = vi.fn(env(100).draw);
    const strokes = [stroke()];
    const result = await renderOverlay([], { load: async () => true, draw }, strokes);
    expect(result.kind).toBe('ok');
    expect(draw).toHaveBeenCalledWith([], OVERLAY_WIDTH, strokes);
  });

  it('sends nothing when there is neither a stroke nor an element', async () => {
    const draw = vi.fn();
    expect(await renderOverlay([], { load: async () => true, draw }, [])).toEqual({ kind: 'none' });
    expect(draw).not.toHaveBeenCalled();
  });

  it('counts what the strokes cover against the same limit as the elements', async () => {
    const over = (TOTAL * COVERAGE_LIMIT_PERCENT) / 100 + 1;
    const result = await renderOverlay([], env(over), [stroke()]);
    expect(result.kind).toBe('over');
    const at = await renderOverlay([], env(over - 1), [stroke()]);
    expect(at.kind).toBe('ok');
  });

  it('measures the live meter with the strokes, and a picture of strokes only is not empty', () => {
    const draw = vi.fn(env(330).draw);
    const strokes = [stroke()];
    const meter = liveMeter([], { draw }, 540, strokes);
    expect(draw).toHaveBeenCalledWith([], 540, strokes);
    expect(meter?.full).toBe(true);
    expect(liveMeter([], { draw: () => null }, 540, [])?.percent).toBe(0);
  });
});

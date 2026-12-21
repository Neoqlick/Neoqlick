import { describe, expect, it, vi } from 'vitest';
import { COVERAGE_LIMIT_PERCENT, OVERLAY_MAX_BYTES, OVERLAY_WIDTH } from './limits';
import { liveMeter, renderOverlay, type OverlayEnv } from './overlay';
import { textBox } from './test-elements';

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

  it('draws at the full size and gives the PNG when the cover is within the limit', async () => {
    const draw = vi.fn(env(100).draw);
    const result = await renderOverlay([textBox()], { load: async () => true, draw });
    expect(draw).toHaveBeenCalledWith(expect.anything(), OVERLAY_WIDTH);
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
    expect(draw).toHaveBeenCalledWith(expect.anything(), 540);
    expect(meter?.percent).toBe(50);
  });

  it('is empty with no element and unknown when it cannot be drawn', () => {
    expect(liveMeter([], { draw: () => null }, 540)?.percent).toBe(0);
    expect(liveMeter([textBox()], { draw: () => null }, 540)).toBeNull();
  });
});

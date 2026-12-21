import { describe, expect, it } from 'vitest';
import { drawOverlay } from './overlay-canvas';
import type { Stroke } from './strokes';
import { halfEm, textBox } from './test-elements';

const families = { display: 'sans-serif', body: 'sans-serif', mono: 'monospace' };

/** A canvas whose context writes down every call, in order, and does nothing else. */
function canvas(width = 540) {
  const calls: { kind: string; args: unknown[] }[] = [];
  const context = new Proxy(
    {},
    {
      get:
        (_, kind: string) =>
        (...args: unknown[]) =>
          calls.push({ kind, args }),
      set: () => true,
    },
  );
  const element = {
    width,
    height: Math.round((width * 16) / 9),
    getContext: () => context,
  } as unknown as HTMLCanvasElement;
  return { element, calls };
}

const pen: Stroke = {
  id: 's',
  tool: 'pen',
  color: 'white',
  size: 'medium',
  points: [
    [0.1, 0.1],
    [0.8, 0.8],
  ],
};

describe('the overlay with a drawing', () => {
  it('paints the strokes first and the elements after, so the drawing is under them', () => {
    const { element, calls } = canvas();
    expect(drawOverlay(element, [textBox()], families, halfEm, [pen])).toBe(true);
    const kinds = calls.map((call) => call.kind);
    expect(kinds).toContain('stroke');
    expect(kinds).toContain('fillText');
    expect(kinds.indexOf('stroke')).toBeLessThan(kinds.indexOf('fillText'));
  });

  it('paints the strokes at the size of the canvas: the context is scaled from the 1080 frame first', () => {
    const { element, calls } = canvas(540);
    drawOverlay(element, [], families, halfEm, [pen]);
    const scale = calls.find((call) => call.kind === 'scale')!;
    expect(scale.args).toEqual([0.5, 0.5]);
    expect(calls.findIndex((call) => call.kind === 'scale')).toBeLessThan(
      calls.findIndex((call) => call.kind === 'stroke'),
    );
  });

  it('paints no stroke when there is none (a Flash of text only is as it was)', () => {
    const { element, calls } = canvas();
    drawOverlay(element, [textBox()], families, halfEm);
    expect(calls.some((call) => call.kind === 'stroke')).toBe(false);
  });

  it('a picture of strokes only is drawn', () => {
    const { element, calls } = canvas();
    expect(drawOverlay(element, [], families, halfEm, [pen])).toBe(true);
    expect(calls.filter((call) => call.kind === 'stroke')).toHaveLength(1);
  });
});

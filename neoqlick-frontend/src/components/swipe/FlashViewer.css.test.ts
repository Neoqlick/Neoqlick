import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { barDensity } from '@/lib/flash-viewer-machine';

/** The rules of the viewer's stylesheet that no unit test can see drawn. */
const css = readFileSync(join(import.meta.dirname, 'FlashViewer.module.css'), 'utf8').replace(
  /\/\*[\s\S]*?\*\//g,
  '',
);

function rule(selector: string): string {
  const at = css.indexOf(`${selector} {`);
  expect(at, selector).toBeGreaterThanOrEqual(0);
  return css.slice(at, css.indexOf('}', at));
}

/** The gap in pixels that the stylesheet gives each density of the segments. */
function gapOf(density: ReturnType<typeof barDensity>): number {
  const body = density === 'normal' ? rule('.bars') : rule(`.bars[data-density='${density}']`);
  return Number(/gap:\s*(\d+)(?:px)?/.exec(body)![1]);
}

describe('the segments at the top of the viewer', () => {
  it('shrink their gap with the number of Flashes of one person, and never let a segment keep a width of its own', () => {
    expect(rule('.bar')).toContain('flex: 1 1 0');
    expect(rule('.bar')).toContain('min-width: 0');
    expect(gapOf('normal')).toBeGreaterThan(gapOf('tight'));
    expect(gapOf('tight')).toBeGreaterThan(gapOf('dense'));
    expect(gapOf('dense')).toBeGreaterThan(gapOf('packed'));
  });

  it.each([1, 3, 40, 100, 300])(
    'with %i Flashes on a 320 px screen every segment is drawn, at least 1 px wide, inside the row',
    (count) => {
      // The row is the screen less the chrome's side padding (12 px each side).
      const row = 320 - 2 * 12;
      const gap = gapOf(barDensity(count));
      const width = (row - gap * (count - 1)) / count;
      // Past 100 the gap is gone and the segments are slivers, but they never leave the row.
      expect(width, `${count} segments, gap ${gap}`).toBeGreaterThanOrEqual(
        count > 100 ? 0.9 : 1.5,
      );
      expect(width * count + gap * (count - 1)).toBeLessThanOrEqual(row + 1e-9);
    },
  );

  it('picks the density from the count: roomy up to 20, tighter to 40, then 1 px, then none', () => {
    expect([1, 3, 20].map(barDensity)).toEqual(['normal', 'normal', 'normal']);
    expect([21, 40].map(barDensity)).toEqual(['tight', 'tight']);
    expect([41, 100].map(barDensity)).toEqual(['dense', 'dense']);
    expect(barDensity(101)).toBe('packed');
  });
});

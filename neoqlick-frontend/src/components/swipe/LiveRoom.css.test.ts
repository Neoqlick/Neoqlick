import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/** The rules of the Live room's stylesheet that no unit test can see drawn. */
const css = readFileSync(join(import.meta.dirname, 'LiveRoom.module.css'), 'utf8').replace(
  /\/\*[\s\S]*?\*\//g,
  '',
);

/** The body of the first rule whose selector is exactly `selector`, inside `from` when given. */
function rule(selector: string, from = css): string {
  const at = from.indexOf(`${selector} {`);
  expect(at, selector).toBeGreaterThanOrEqual(0);
  return from.slice(at, from.indexOf('}', at));
}

describe('the room stylesheet', () => {
  it('lets hearts rise in a lane at the side, over the picture and never in the way of a tap', () => {
    expect(rule('.floatingBar')).toContain('pointer-events: none');
    expect(rule('.floatingHeart')).toContain('animation: floatUp');
    expect(rule('.floatingHeart')).toContain('var(--lane');
  });

  it('does not float hearts with reduced motion: no animation, and only the newest few stay', () => {
    const reduced = css.slice(css.indexOf('@media (prefers-reduced-motion: reduce)'));
    expect(reduced).toContain('.floatingHeart {\n    animation: none;');
    expect(reduced).toContain('.floatingHeart:nth-last-child(n + 4)');
    expect(reduced).toContain('display: none');
    // The heart button's press is a change of colour, not a movement.
    expect(rule('button.heartButton[data-pulse]')).toContain('background');
    expect(css).not.toMatch(/\.heartButton[^{]*\{[^}]*animation/);
  });

  it('leaves what is not a comment to the picture: a tap beside a short comment is a heart', () => {
    expect(rule('.comments')).toContain('pointer-events: none');
    expect(rule('.comments > li')).toContain('pointer-events: auto');
  });

  it('keeps nothing of the five reactions', () => {
    expect(css).not.toMatch(/reactButton|reactionsRow|floatingEmoji/);
  });

  it('keeps a quick second tap from zooming the page', () => {
    expect(rule('.root')).toContain('touch-action: manipulation');
  });
});

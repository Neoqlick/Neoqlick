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

/** The text of the `@media` block whose query is exactly `query`. */
function media(query: string): string {
  const at = css.indexOf(`@media ${query} {`);
  expect(at, query).toBeGreaterThanOrEqual(0);
  let depth = 0;
  for (let i = css.indexOf('{', at); i < css.length; i += 1) {
    if (css[i] === '{') depth += 1;
    if (css[i] === '}') depth -= 1;
    if (depth === 0) return css.slice(at, i + 1);
  }
  throw new Error(query);
}

const WIDE = '(min-width: 56rem), (min-width: 35rem) and (min-aspect-ratio: 2/3)';
const UPRIGHT = '(max-width: 34.999rem), (max-width: 55.999rem) and (max-aspect-ratio: 1999/3000)';
const wide = media(WIDE);
const upright = media(UPRIGHT);
/** What is outside both blocks: the rules every layout has. */
const common = css.replace(wide, '').replace(upright, '');

describe('the pictures of a Live with guests', () => {
  it('has one place for the division: the stylesheet, by the number of tiles, with no style on the tiles', () => {
    const source = readFileSync(join(import.meta.dirname, 'LiveStageParts.tsx'), 'utf8');
    expect(source).not.toMatch(/gridTemplate|gridColumn|gridRow|style=\{\{/);
    expect(source).toContain('data-count={tiles.length}');
  });

  it('leaves a phone held upright and the wide layout nothing in common but the number of tiles', () => {
    // The two queries are each other's complement.
    expect(WIDE).toBe('(min-width: 56rem), (min-width: 35rem) and (min-aspect-ratio: 2/3)');
    expect(UPRIGHT).toContain('(max-width: 34.999rem)');
    expect(UPRIGHT).toContain('(max-width: 55.999rem) and (max-aspect-ratio: 1999/3000)');
  });

  describe('on a phone held upright', () => {
    it('puts 1 as the whole frame and 2 side by side', () => {
      expect(rule('.tiles', common)).toContain('grid-template-columns: minmax(0, 1fr)');
      expect(rule('.tiles', common)).toContain('grid-template-rows: minmax(0, 1fr)');
      expect(rule(".tiles[data-count='2']", common)).toContain(
        'grid-template-columns: repeat(2, minmax(0, 1fr))',
      );
      // Two side by side is one row: the rows of one picture are not changed.
      expect(rule(".tiles[data-count='2']", common)).not.toContain('grid-template-rows');
    });

    it('puts 3 as the host on the left at full height and the guests one above the other', () => {
      const grid = rule(".tiles[data-count='3'],\n.tiles[data-count='4']", common);
      expect(grid).toContain('grid-template-columns: repeat(2, minmax(0, 1fr))');
      expect(grid).toContain('grid-template-rows: repeat(2, minmax(0, 1fr))');
      const host = rule(".tiles[data-count='3'] > :first-child", common);
      expect(host).toContain('grid-column: 1');
      expect(host).toContain('grid-row: 1 / span 2');
    });

    it('puts 4 two by two, as the same two rules', () => {
      expect(common).toContain(".tiles[data-count='3'],\n.tiles[data-count='4'] {");
      expect(common).not.toMatch(/data-count='4'\] > /);
    });
  });

  describe('in the wide layout', () => {
    it('puts 2 one above the other', () => {
      const two = rule(".tiles[data-count='2']", wide);
      expect(two).toContain('grid-template-columns: minmax(0, 1fr)');
      expect(two).toContain('grid-template-rows: repeat(2, minmax(0, 1fr))');
    });

    it('puts the host of 3 across the top half, and keeps 4 two by two', () => {
      const host = rule(".tiles[data-count='3'] > :first-child", wide);
      expect(host).toContain('grid-column: 1 / span 2');
      expect(host).toContain('grid-row: 1');
      expect(wide).not.toMatch(/data-count='4'/);
    });
  });

  describe('with guests on a phone held upright', () => {
    it('gives the pictures a place of their own, from the top bar to the row of buttons', () => {
      const vars = rule(".root[data-stage='many']", upright);
      expect(vars).toContain('--pics-y: calc(');
      expect(vars).toContain('--bar-h');
      const height = vars.slice(vars.indexOf('--pics-h'));
      for (const part of ['--pics-y', '--row-h', '--strip-h', '--box-h', '--edge']) {
        expect(height, part).toContain(part);
      }
      // The frame takes it, and the wide layout sets its own.
      expect(rule('.root', common)).toContain('--frame-y: var(--pics-y, 0px)');
      expect(rule('.root', common)).toContain('--frame-h: var(--pics-h, var(--screen-h))');
      expect(wide).toContain('--frame-h: calc(var(--frame-w) * 16 / 9)');
    });

    it('is, from top to bottom, the bar, the pictures, one row, the strip and the box', () => {
      const chrome = rule(".root[data-stage='many'] .chrome", upright);
      expect(chrome).toContain(
        'grid-template-rows: var(--bar-h) minmax(0, 1fr) var(--row-h) var(--strip-h) var(--box-h)',
      );
      expect(rule(".root[data-stage='many'] .foot", upright)).toContain('height: var(--box-h)');
      expect(rule(".root[data-stage='many'] .comments", upright)).toContain('grid-area: 4 / 1');
    });

    it('has no shade, no title and nothing of the strip over a picture', () => {
      expect(upright).toMatch(
        /\.root\[data-stage='many'\] \.chrome::before,\s*\.root\[data-stage='many'\] \.chrome::after \{\s*content: none/,
      );
      expect(rule(".root[data-stage='many'] .title", upright)).toContain('clip-path: inset(50%)');
      // A request or an invitation sits over the strip: it never moves the pictures.
      const line = rule(".root[data-stage='many'] .foot .stageLine", upright);
      expect(line).toContain('position: absolute');
      expect(line).toContain('inset-block-end: calc(100% + var(--space-2))');
      // Solid: the comments under it must not show through its text.
      expect(line).toContain('background: var(--color-grape)');
    });

    it('measures the foot as before guests while no line is in it', () => {
      // No gap of its own: a row of the live region that is empty would still count.
      expect(rule('.foot', common)).not.toContain('gap');
      // The room under a line is the line's own, and only while there is a line.
      expect(rule('.stageSlot:not(:empty)', common)).toContain('margin-block-end: var(--space-2)');
      expect(common).not.toMatch(/\.stageSlot:empty/);
      expect(rule(".root[data-stage='many'] .stageSlot:not(:empty)", upright)).toContain(
        'margin-block-end: 0',
      );
    });

    it('puts the round buttons in one row that fits at 360 px with 44 px targets', () => {
      const row = rule(
        ".root[data-stage='many'] .controls,\n  .root[data-stage='many'][data-keyboard='open'] .controls",
        upright,
      );
      expect(row).toContain('flex-direction: row');
      expect(row).toContain('flex-wrap: nowrap');
      expect(row).toContain('grid-area: 3 / 1');
      const tokens = readFileSync(join(import.meta.dirname, '../../styles/tokens.css'), 'utf8');
      const px = (name: string) =>
        Number(new RegExp(`--${name}:\\s*([\\d.]+)rem`).exec(tokens)?.[1]) * 16;
      const gap = rule('.controls', common).includes('gap: var(--space-2)') ? px('space-2') : NaN;
      const edge = px('space-3');
      // A guest has six: microphone, camera, turn, sound, report and "Back to watching".
      expect(6 * 44 + 5 * gap).toBe(304);
      expect(6 * 44 + 5 * gap).toBeLessThanOrEqual(360 - 2 * edge);
    });
  });

  it('draws the name of a guest as one line, cut with an ellipsis, and "Off camera" in one line', () => {
    expect(rule('.pillName', common)).toContain('white-space: nowrap');
    expect(rule('.pillName', common)).toContain('text-overflow: ellipsis');
    expect(rule('button.offButton.offButton', common)).toContain('white-space: nowrap');
    expect(css).not.toContain('data-top');
  });
});

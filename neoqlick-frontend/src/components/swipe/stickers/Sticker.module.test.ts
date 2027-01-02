import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const css = readFileSync(join(import.meta.dirname, 'Sticker.module.css'), 'utf8').replace(
  /\r\n/g,
  '\n',
);
const rule = (selector: string): string => {
  const start = css.indexOf(`\n${selector} {`);
  if (start < 0) throw new Error(`no rule for ${selector}`);
  return css.slice(start, css.indexOf('}', start));
};

describe('the stickers’ stylesheet', () => {
  it('draws the notice above the stickers, so no sticker covers it', () => {
    expect(rule('.notice')).toContain('z-index: var(--z-float-top)');
  });

  it('puts the notice under the viewer’s header, not at a share of the frame that lands under it', () => {
    // The header's row ends at about 62 px and its gradient at about 94: a share of the height
    // (6 %) is 34 px on a 568 px frame, under it.
    const top = /top: (\d+)px/.exec(rule('.notice'));
    expect(top).not.toBeNull();
    expect(Number(top![1])).toBeGreaterThanOrEqual(94);
  });

  it('never makes a mention a narrow column nor wider than the frame', () => {
    const mention = rule('.mention');
    expect(mention).toContain('width: max-content');
    expect(mention).toContain('max-width: 90cqw');
  });

  it('keeps every control a finger’s size on the screen, whatever the sticker’s scale', () => {
    for (const selector of ['.option', '.action', 'button.box', '.sliderWrap', '.mention']) {
      expect(rule(selector), selector).toContain('44px * var(--inverse-scale, 1)');
    }
  });

  it('draws an open answer box under the viewer’s sheets, which are one step higher', () => {
    const viewer = readFileSync(join(import.meta.dirname, '..', 'FlashViewer.module.css'), 'utf8');
    expect(rule('.openLayer')).toContain('z-index: var(--z-float-top)');
    expect(/\.sheetHost \{[^}]*z-index: var\(--z-menu\)/.test(viewer)).toBe(true);
  });

  it('is as wide as its own content, so a sticker wider than half the frame is not squeezed', () => {
    expect(rule('.item')).toContain('width: max-content');
  });

  it('draws an open answer box upright, in a layer that takes no press but its own', () => {
    expect(rule('.openLayer')).toContain('position: fixed');
    expect(rule('.openLayer')).toContain('pointer-events: none');
    expect(rule('.openCard')).toContain('pointer-events: auto');
    expect(rule('.openLayer')).not.toContain('transform');
  });
});

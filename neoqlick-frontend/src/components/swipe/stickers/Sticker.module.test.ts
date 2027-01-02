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

  it('draws an open answer box upright, in a layer that takes no press but its own', () => {
    expect(rule('.openLayer')).toContain('position: fixed');
    expect(rule('.openLayer')).toContain('pointer-events: none');
    expect(rule('.openCard')).toContain('pointer-events: auto');
    expect(rule('.openLayer')).not.toContain('transform');
  });
});

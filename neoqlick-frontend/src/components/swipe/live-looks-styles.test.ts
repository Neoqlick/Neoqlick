import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/*
 * The looks sheet and strip are laid out by rules no unit test renders: these read the stylesheet
 * for what the owner asked to see, so a change that loses it fails here and not on a phone.
 */
const css = readFileSync(join(__dirname, 'LiveRoom.module.css'), 'utf8').replace(/\r\n/g, '\n');
const rule = (selector: string) => {
  const at = css.lastIndexOf(`\n${selector} {`);
  expect(at, selector).toBeGreaterThan(-1);
  return css.slice(at, css.indexOf('}', at));
};

describe('the looks sheet', () => {
  it('has nothing dark behind it', () => {
    expect(rule('.sheetSeeThrough::backdrop')).toMatch(/background:\s*transparent/);
    // The other sheets keep theirs.
    expect(rule('.sheet::backdrop')).toMatch(/var\(--overlay\)/);
  });

  it('sits at the bottom also on a computer, where the other sheets are in the middle', () => {
    const wide = css.indexOf('.sheet {\n    inset: 0 0 var(--kb);');
    expect(wide).toBeGreaterThan(-1);
    // After the wide rule, so it wins at the same weight.
    expect(css.lastIndexOf('\n.sheetSeeThrough {')).toBeGreaterThan(wide);
    const own = rule('.sheetSeeThrough');
    expect(own).toMatch(/inset:\s*auto 0 var\(--kb\)/);
    expect(own).toMatch(/margin:\s*0 auto/);
  });
});

describe('the strip of looks', () => {
  it('wraps instead of scrolling, so no name is cut at the edge, and leaves room for the focus', () => {
    const strip = rule('.looks');
    expect(strip).toMatch(/flex-wrap:\s*wrap/);
    expect(strip).not.toMatch(/overflow/);
    // The 3 px outline of the focused name is drawn 2 px outside it: 8 px is room for it.
    expect(strip).toMatch(/padding:\s*var\(--space-2\)/);
  });
});

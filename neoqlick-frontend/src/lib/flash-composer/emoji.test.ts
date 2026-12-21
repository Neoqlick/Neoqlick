import { describe, expect, it } from 'vitest';
import { drawable, EMOJI, EMOJI_CATEGORIES, MISSING_GLYPH } from './emoji';

describe('the emoji of the tray', () => {
  it('are four categories of fifteen, none repeated', () => {
    expect(EMOJI_CATEGORIES).toHaveLength(4);
    const all = EMOJI_CATEGORIES.flatMap((category) => EMOJI[category]);
    expect(all).toHaveLength(60);
    expect(new Set(all).size).toBe(60);
    for (const category of EMOJI_CATEGORIES) expect(EMOJI[category]).toHaveLength(15);
  });

  it('are single code points with at most a variation selector, never a joined sequence', () => {
    for (const glyph of EMOJI_CATEGORIES.flatMap((category) => EMOJI[category])) {
      const points = Array.from(glyph.replace('\uFE0F', ''));
      expect(points, glyph).toHaveLength(1);
      expect(glyph.includes('\u200D'), glyph).toBe(false);
    }
  });
});

describe('drawable', () => {
  const widths = (missing: number, wide: string[]) => (text: string) =>
    text === MISSING_GLYPH ? missing : wide.includes(text) ? 75 : missing;

  const glyphs = EMOJI.faces;

  it('leaves out the emoji the device draws as its missing-glyph box', () => {
    const width = widths(40, glyphs.slice(0, 11));
    expect(drawable(glyphs, width)).toEqual(glyphs.slice(0, 11));
  });

  it('keeps all of them when it cannot measure, or the missing glyph has no width', () => {
    expect(drawable(glyphs, null)).toEqual(glyphs);
    expect(drawable(glyphs, () => 0)).toEqual(glyphs);
  });

  it('keeps all of them when more than half measure as missing: the measure is not to be trusted', () => {
    expect(drawable(glyphs, widths(40, glyphs.slice(0, 7)))).toEqual(glyphs);
    expect(drawable(glyphs, () => 40)).toEqual(glyphs);
    // Exactly half missing is still a device that lacks some.
    expect(drawable(glyphs.slice(0, 4), widths(40, glyphs.slice(0, 2)))).toEqual(
      glyphs.slice(0, 2),
    );
  });
});

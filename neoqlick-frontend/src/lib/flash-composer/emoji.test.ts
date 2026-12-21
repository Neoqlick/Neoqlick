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
      const points = Array.from(glyph.replace('️', ''));
      expect(points, glyph).toHaveLength(1);
      expect(glyph.includes('‍'), glyph).toBe(false);
    }
  });
});

describe('drawable', () => {
  const widths = (missing: number, wide: string[]) => (text: string) =>
    text === MISSING_GLYPH ? missing : wide.includes(text) ? 75 : missing;

  it('leaves out the emoji the device draws as its missing-glyph box', () => {
    const width = widths(40, ['😀', '❤️']);
    expect(drawable(['😀', '🥳', '❤️'], width)).toEqual(['😀', '❤️']);
  });

  it('keeps all of them when it cannot measure, or the missing glyph has no width', () => {
    expect(drawable(['😀', '🥳'], null)).toEqual(['😀', '🥳']);
    expect(drawable(['😀', '🥳'], () => 0)).toEqual(['😀', '🥳']);
  });

  it('gives an empty tray on a device with no emoji font at all', () => {
    expect(drawable(['😀', '🥳'], () => 40)).toEqual([]);
  });
});

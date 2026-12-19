import { describe, expect, it } from 'vitest';
import { clip, DESCRIPTION_MAX, fitDescription, fitTitle, TITLE_MAX } from './seo-text';

describe('fitTitle', () => {
  it('uses the first wording that fits, and adds the brand only when it still fits', () => {
    expect(fitTitle(['Cruising en Madrid: 9 sitios'], 'Neoqlick')).toBe(
      'Cruising en Madrid: 9 sitios · Neoqlick',
    );
    const long = 'x'.repeat(55);
    expect(fitTitle([long], 'Neoqlick')).toBe(long);
  });

  it('falls to a shorter wording when the first is over 60', () => {
    const full = `Cruising en ${'Ciudad '.repeat(8)}: 9 sitios de cruising gay`;
    expect(full.length).toBeGreaterThan(TITLE_MAX);
    expect(fitTitle([full, 'Cruising en Ciudad: 9 sitios', 'Cruising'])).toBe(
      'Cruising en Ciudad: 9 sitios',
    );
  });

  it('cuts the last wording at a word, with an ellipsis, when none fits', () => {
    const title = fitTitle(['palabra '.repeat(20)]);
    expect(title.length).toBeLessThanOrEqual(TITLE_MAX);
    expect(title.endsWith('…')).toBe(true);
    expect(title).not.toMatch(/palab…$/);
  });
});

describe('fitDescription', () => {
  it('keeps a text of 155 or fewer and takes the shorter wording over it', () => {
    const fits = 'a'.repeat(DESCRIPTION_MAX);
    expect(fitDescription([fits, 'b'])).toBe(fits);
    expect(fitDescription(['a'.repeat(DESCRIPTION_MAX + 1), 'short one'])).toBe('short one');
  });

  it('collapses spaces and cuts at a word when nothing fits', () => {
    const text = fitDescription([`${'palabra   larga '.repeat(30)}`]);
    expect(text.length).toBeLessThanOrEqual(DESCRIPTION_MAX);
    expect(text).not.toMatch(/\s{2}/);
    expect(text.endsWith('…')).toBe(true);
  });
});

describe('clip', () => {
  it('leaves a short text and never ends on punctuation before the ellipsis', () => {
    expect(clip('hola mundo', 20)).toBe('hola mundo');
    expect(clip('uno dos, tres cuatro cinco', 14)).toBe('uno dos…');
  });
});

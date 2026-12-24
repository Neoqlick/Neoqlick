import { describe, expect, it } from 'vitest';
import { addHiddenWordsSchema, hiddenWordsQuerySchema } from './swipe-live-hidden-words.schemas.js';

const parse = (words: unknown) => addHiddenWordsSchema.safeParse({ words });

describe('addHiddenWordsSchema', () => {
  it('takes 1 to 50 words and trims them', () => {
    expect(parse([' Café '])).toMatchObject({ success: true, data: { words: ['Café'] } });
    expect(parse(Array.from({ length: 50 }, (_, i) => `w${i}`)).success).toBe(true);
    expect(parse(Array.from({ length: 51 }, (_, i) => `w${i}`)).success).toBe(false);
    expect(parse([]).success).toBe(false);
    expect(addHiddenWordsSchema.safeParse({}).success).toBe(false);
  });

  it('measures a word as typed in characters: 40 pass, 41 do not', () => {
    expect(parse(['ñ'.repeat(40)]).success).toBe(true);
    expect(parse(['ñ'.repeat(41)]).success).toBe(false);
    // Emoji are tokens joined by a space in the key: 20 fit in a key of 40, 21 do not.
    expect(parse(['😀'.repeat(20)]).success).toBe(true);
    expect(parse(['😀'.repeat(21)]).success).toBe(false);
  });

  it('refuses an entry with no word or emoji, or whose key is longer than 40', () => {
    expect(parse(['$$']).success).toBe(false);
    expect(parse(['   ']).success).toBe(false);
    expect(parse(['\u0301']).success).toBe(false);
    expect(parse(['ﬃ'.repeat(14)]).success).toBe(false);
    // One bad word refuses the request, whatever the others are.
    expect(parse(['fine', '$$']).success).toBe(false);
  });

  it('refuses text the database cannot keep: control characters and half of a pair', () => {
    for (const word of ['a\u0000b', 'a\nb', 'a\u0085b', 'a\ud800', '\udc00a']) {
      expect(parse([word]).success).toBe(false);
    }
    expect(parse(['😀 ok']).success).toBe(true);
  });

  it('never repeats a word in its messages', () => {
    const result = parse(['secret$$phrase'.repeat(5), '$$']);
    expect(result.success).toBe(false);
    expect(JSON.stringify(result.error?.issues)).not.toContain('secret');
  });

  it('accepts the same word twice, for the service to keep once', () => {
    expect(parse(['Café', 'cafe']).success).toBe(true);
  });
});

describe('hiddenWordsQuerySchema', () => {
  it('takes an optional id', () => {
    expect(hiddenWordsQuerySchema.safeParse({}).success).toBe(true);
    expect(
      hiddenWordsQuerySchema.safeParse({ after: '11111111-1111-4111-8111-111111111111' }).success,
    ).toBe(true);
    expect(hiddenWordsQuerySchema.safeParse({ after: 'nope' }).success).toBe(false);
  });
});

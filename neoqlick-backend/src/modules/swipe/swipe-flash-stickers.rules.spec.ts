import { describe, expect, it } from 'vitest';
import {
  adminStickers,
  cleanAnswer,
  parseAltText,
  parseStickers,
  parseTexts,
  readStored,
  toStored,
  withoutMentions,
} from './swipe-flash-stickers.rules.js';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const at = { x: 0.5, y: 0.5, scale: 1, rotation: 0 };
const poll = (n: number, extra: object = {}) => ({
  id: id(n),
  type: 'POLL',
  prompt: 'Tea or coffee?',
  options: ['Tea', 'Coffee'],
  ...at,
  ...extra,
});
const code = (work: () => unknown) => {
  try {
    work();
  } catch (error) {
    return (error as { getResponse(): { code: string } }).getResponse().code;
  }
  return 'accepted';
};

describe('stickers', () => {
  it('takes nothing, empty and an empty list as no stickers', () => {
    expect(parseStickers(undefined)).toBeNull();
    expect(parseStickers('')).toBeNull();
    expect(parseStickers('[]')).toBeNull();
  });

  it('takes the four kinds and keeps their positions', () => {
    const list = [
      poll(1),
      { id: id(2), type: 'QUESTION', prompt: 'Ask me', ...at },
      { id: id(3), type: 'SLIDER', prompt: 'How much', emoji: '😍', ...at },
      { id: id(4), type: 'MENTION', nickname: 'ana', ...at },
    ];
    expect(parseStickers(JSON.stringify(list))).toHaveLength(4);
  });

  it.each([
    ['not JSON', '{'],
    ['not a list', '{}'],
    ['an array part (repeated)', ['[]', '[]']],
    ['an extra key', JSON.stringify([poll(1, { extra: 1 })])],
    ['same option twice', JSON.stringify([poll(1, { options: ['Tea', 'tea'] })])],
    ['same id twice', JSON.stringify([poll(1), poll(1, { prompt: 'Other' })])],
    ['scale 0.2', JSON.stringify([poll(1, { scale: 0.2 })])],
    ['x 1.1', JSON.stringify([poll(1, { x: 1.1 })])],
    ['five interactive', JSON.stringify([1, 2, 3, 4, 5].map((n) => poll(n, { prompt: `p${n}` })))],
    ['a prompt over 80', JSON.stringify([poll(1, { prompt: 'x'.repeat(81) })])],
    [
      'two emoji',
      JSON.stringify([{ id: id(1), type: 'SLIDER', prompt: 'a', emoji: '😍😍', ...at }]),
    ],
    ['a bidi mark', JSON.stringify([poll(1, { prompt: 'a\u202Eb' })])],
    ['over 8 KB', 'x'.repeat(8193)],
  ])('refuses %s with STICKERS_INVALID', (_name, value) => {
    expect(code(() => parseStickers(value))).toBe('STICKERS_INVALID');
  });

  it('refuses a way to contact anyone', () => {
    expect(
      code(() => parseStickers(JSON.stringify([poll(1, { prompt: 'call 612 345 678' })]))),
    ).toBe('CONTACT_SHARING');
  });

  it('stores a mention with the id of the person and never the name', () => {
    const entries = parseStickers(
      JSON.stringify([{ id: id(1), type: 'MENTION', nickname: 'ana', ...at }]),
    )!;
    const stored = toStored(entries, new Map([['ana', 'user-1']]));
    expect(stored[0]).toMatchObject({ type: 'MENTION', userId: 'user-1' });
    expect(JSON.stringify(stored)).not.toContain('ana');
    expect(code(() => toStored(entries, new Map()))).toBe('MENTION_INVALID');
  });

  it('a held case copies the texts and positions, never a mention', () => {
    const stored = [
      ...toStored(parseStickers(JSON.stringify([poll(1)]))!, new Map()),
      { id: id(2), type: 'MENTION', userId: id(9), ...at },
    ];
    expect(withoutMentions(stored)).toHaveLength(1);
    expect(readStored(stored)).toHaveLength(2);
    expect(readStored('nonsense')).toEqual([]);
  });
});

describe('texts, alt text and answers', () => {
  it('checks texts and stores nothing', () => {
    expect(parseTexts(undefined)).toBeUndefined();
    expect(parseTexts(JSON.stringify(['hi', 'there']))).toBeUndefined();
    expect(code(() => parseTexts('{'))).toBe('TEXTS_INVALID');
    expect(code(() => parseTexts(JSON.stringify(Array(11).fill('a'))))).toBe('TEXTS_INVALID');
    expect(code(() => parseTexts(JSON.stringify(['x'.repeat(201)])))).toBe('TEXTS_INVALID');
    expect(code(() => parseTexts(['[]', '[]']))).toBe('TEXTS_INVALID');
    expect(code(() => parseTexts(JSON.stringify(['write me at a@b.com'])))).toBe('CONTACT_SHARING');
  });

  it('trims the alt text and refuses what is invisible, long or an array', () => {
    expect(parseAltText(undefined)).toBeNull();
    expect(parseAltText('   ')).toBeNull();
    expect(parseAltText(' A dog ')).toBe('A dog');
    expect(code(() => parseAltText('x'.repeat(201)))).toBe('ALT_TEXT_INVALID');
    expect(code(() => parseAltText('a\u0007b'))).toBe('ALT_TEXT_INVALID');
    expect(code(() => parseAltText(['a', 'b']))).toBe('ALT_TEXT_INVALID');
  });

  it('cleans an answer to a question', () => {
    expect(cleanAnswer('  yes ')).toBe('yes');
    for (const bad of ['', '   ', 'x'.repeat(201), 'a\u202Eb', 3, null]) {
      expect(cleanAnswer(bad)).toBeNull();
    }
  });
});

describe('adminStickers: the texts the team reads, never a position', () => {
  const stored = [
    poll(1),
    { id: id(2), type: 'QUESTION', prompt: 'Ask me', ...at },
    { id: id(3), type: 'SLIDER', prompt: 'How much', emoji: '😍', ...at },
    { id: id(4), type: 'MENTION', userId: id(99), ...at },
  ];

  it('keeps the texts and the id and nothing else', () => {
    const out = adminStickers(stored, new Map([[id(99), 'ben_x']]));
    expect(out).toEqual([
      { id: id(1), type: 'POLL', prompt: 'Tea or coffee?', options: ['Tea', 'Coffee'] },
      { id: id(2), type: 'QUESTION', prompt: 'Ask me' },
      { id: id(3), type: 'SLIDER', prompt: 'How much', emoji: '😍' },
      { id: id(4), type: 'MENTION', nickname: 'ben_x' },
    ]);
    for (const sticker of out) {
      for (const key of ['x', 'y', 'scale', 'rotation', 'userId']) {
        expect(sticker).not.toHaveProperty(key);
      }
    }
  });

  it('a mention without a name has a null nickname, and without names it is dropped', () => {
    expect(adminStickers(stored, new Map())[3]).toEqual({
      id: id(4),
      type: 'MENTION',
      nickname: null,
    });
    expect(adminStickers(stored).map((sticker) => sticker.type)).toEqual([
      'POLL',
      'QUESTION',
      'SLIDER',
    ]);
  });

  it('reads nothing from a value that is not a list', () => {
    expect(adminStickers(null)).toEqual([]);
    expect(adminStickers({ not: 'a list' })).toEqual([]);
  });
});

import { describe, expect, it } from 'vitest';
import {
  entriesOf,
  HIDDEN_WORD_MAX,
  keyOf,
  lookupKeys,
  MAX_LOOKUP_KEYS,
  tokensOf,
} from './swipe-live-hidden-words.rules.js';

/** Whether a comment holds an entry, as the database would: the entry's key among the lookup keys. */
const hides = (entry: string, comment: string): boolean => {
  const outcome = keyOf(entry);
  return 'key' in outcome && lookupKeys(comment).includes(outcome.key);
};

describe('tokensOf', () => {
  it.each([
    ['K1 accents and case', 'Café', ['cafe']],
    ['K1 upper case', 'CAFE', ['cafe']],
    ['K2 the tilde of the ñ stays', 'Año', ['año']],
    ['K2 without it', 'ano', ['ano']],
    ['K2 a capital Ñ', 'ÑANDÚ', ['ñandu']],
    ['K3 an apostrophe splits', "don't", ['don', 't']],
    ['K3 a hyphen splits', 'Red-Flag', ['red', 'flag']],
    ['K3 a dot and a comma split', 'a.b,c', ['a', 'b', 'c']],
    ['K4 many spaces', '  red   flag  ', ['red', 'flag']],
    ['K5 a ligature', 'ﬁsh', ['fish']],
    ['K5 a superscript', 'x²', ['x2']],
    ['K6 German', 'Straße Müller', ['straße', 'muller']],
    ['K6 French', 'Où êtes-vous, ça va ?', ['ou', 'etes', 'vous', 'ca', 'va']],
    ['K6 Portuguese', 'coração não', ['coracao', 'nao']],
    ['K6 Italian', 'perché più', ['perche', 'piu']],
    ['K6 Spanish', 'ÁÉÍÓÚ ü', ['aeiou', 'u']],
    ['K6 Catalan', 'això és la col·lecció', ['aixo', 'es', 'la', 'col', 'leccio']],
    ['K6 digits', 'room 101', ['room', '101']],
    ['K7 an emoji', '🔥', ['🔥']],
    ['K7 the skin tone does not count', '👍🏽', ['👍']],
    ['K10 a skin tone alone', '🏽', []],
    ['K7 a joined emoji is one', '👨‍👩‍👧', ['👨‍👩‍👧']],
    ['K7 a flag is one', '🇪🇸', ['🇪🇸']],
    ['K7 the variation selector does not count', '❤️', ['❤']],
    ['K7 with and without it are the same', '❤', ['❤']],
    ['K7 a keycap is one emoji', '1️⃣', ['1⃣']],
    ['K8 a plain digit is a word, not a keycap', '1', ['1']],
    ['K9 a word and an emoji', 'word 🍑', ['word', '🍑']],
    ['K9 an emoji touching letters', 'hi🔥ho', ['hi', '🔥', 'ho']],
    ['K11 a zero-width space', 'se\u200Bcret', ['secret']],
    ['K11 a soft hyphen and a joiner', 'se\u00ADcr\u200Det', ['secret']],
    ['K11 a joiner after an emoji', '🍑\u200D', ['🍑']],
    ['K11 nothing to see', '\u200B\u2060', []],
    ['K10 punctuation only', '$$ ... !?', []],
    ['K10 only combining marks', '\u0301\u0302\u0303', []],
    ['K10 empty', '', []],
  ])('%s', (_name, text, tokens) => {
    expect(tokensOf(text)).toEqual(tokens);
  });
});

describe('keyOf', () => {
  it('E1 is the tokens joined by one space', () => {
    expect(keyOf('Red   Flag')).toEqual({ key: 'red flag' });
    expect(keyOf('word 🍑')).toEqual({ key: 'word 🍑' });
    expect(keyOf('1️⃣')).toEqual({ key: '1⃣' });
  });

  it('E2 refuses an entry with no token', () => {
    expect(keyOf('$$')).toEqual({ problem: 'empty' });
    expect(keyOf('\u0301')).toEqual({ problem: 'empty' });
    expect(keyOf('   ')).toEqual({ problem: 'empty' });
  });

  it('E3 refuses a key longer than 40 characters, which NFKD can make of a shorter text', () => {
    const typed = 'ﬃ'; // one character, "ffi" once decomposed
    const long = typed.repeat(14);
    expect([...long]).toHaveLength(14);
    expect(long.normalize('NFKD').length).toBe(42);
    expect(keyOf(long)).toEqual({ problem: 'long' });
    expect('key' in keyOf('a'.repeat(40))).toBe(true);
    expect(keyOf('a'.repeat(41))).toEqual({ problem: 'long' });
    // The spaces between the tokens count: 21 one-letter words are 41 characters.
    expect(keyOf(Array.from({ length: 21 }, () => 'a').join(' '))).toEqual({ problem: 'long' });
    expect('key' in keyOf(Array.from({ length: 20 }, () => 'a').join(' '))).toBe(true);
  });

  it('E4 gives one entry for the words that normalise to the same key, the first typed', () => {
    expect(entriesOf(['Café', 'cafe', 'CAFÉ', 'año', 'ano', '$$'])).toEqual([
      { word: 'Café', key: 'cafe' },
      { word: 'año', key: 'año' },
      { word: 'ano', key: 'ano' },
    ]);
  });
});

describe('what a comment hides (L1 to L7)', () => {
  it('L1 a whole word, whatever its case or accents', () => {
    expect(hides('cafe', 'un Café, por favor')).toBe(true);
    expect(hides('Café', 'CAFE')).toBe(true);
  });

  it('L1 a word at the edges and beside punctuation', () => {
    expect(hides('bad', 'bad')).toBe(true);
    expect(hides('bad', '(bad!)')).toBe(true);
    expect(hides('bad', 'so-bad')).toBe(true);
    expect(hides('t', "don't")).toBe(true);
  });

  it('L2 only whole words: "ass" does not hide "class"', () => {
    expect(hides('ass', 'a class act')).toBe(false);
    expect(hides('ass', 'an ass')).toBe(true);
    expect(hides('cat', 'category concat')).toBe(false);
  });

  it('K2 "ano" does not hide "año" and "año" does not hide "ano"', () => {
    expect(hides('ano', 'este año')).toBe(false);
    expect(hides('año', 'este ano')).toBe(false);
    expect(hides('año', 'ESTE AÑO')).toBe(true);
  });

  it('L3 a phrase, its words one after the other, punctuation between them or not', () => {
    expect(hides('red flag', 'what a Red Flag')).toBe(true);
    expect(hides('red flag', 'red-flag')).toBe(true);
    expect(hides('red flag', 'red, flag')).toBe(true);
    expect(hides('red flag', 'a red flag and another')).toBe(true);
  });

  it('L4 and L5 not with a word between them, nor in the other order', () => {
    expect(hides('red flag', 'red big flag')).toBe(false);
    expect(hides('red flag', 'flag red')).toBe(false);
    expect(hides('red flag', 'red')).toBe(false);
  });

  it('L6 an emoji alone, in a phrase, with a skin tone, joined or a flag', () => {
    expect(hides('🔥', 'so hot 🔥')).toBe(true);
    expect(hides('🔥', 'so hot')).toBe(false);
    expect(hides('word 🍑', 'a word 🍑 here')).toBe(true);
    expect(hides('word 🍑', 'a word here 🍑')).toBe(false);
    expect(hides('👍🏽', 'ok 👍🏽')).toBe(true);
    expect(hides('👍🏽', 'ok 👍')).toBe(true);
    expect(hides('👍', 'ok 👍🏿')).toBe(true);
    expect(hides('👨‍👩‍👧', 'hi 👨‍👩‍👧')).toBe(true);
    expect(hides('🇪🇸', 'viva 🇪🇸')).toBe(true);
    expect(hides('🇪🇸', 'viva 🇫🇷')).toBe(false);
    expect(hides('❤', 'love ❤️')).toBe(true);
  });

  it('K8 a keycap hides only the keycap, a digit hides only the digit', () => {
    expect(hides('1️⃣', 'number 1 is here')).toBe(false);
    expect(hides('1️⃣', 'number 1️⃣')).toBe(true);
    expect(hides('1', 'number 1️⃣')).toBe(false);
    expect(hides('1', 'number 1')).toBe(true);
  });

  it('L7 a token longer than a key gives nothing to look for', () => {
    expect(lookupKeys('a'.repeat(41))).toEqual([]);
    expect(lookupKeys('x ' + 'a'.repeat(41) + ' y')).toEqual(['x', 'y']);
  });

  it('finds the runs of tokens that fit in a key, once each', () => {
    expect(lookupKeys('a b a b').toSorted()).toEqual([
      'a',
      'a b',
      'a b a',
      'a b a b',
      'b',
      'b a',
      'b a b',
    ]);
    expect(lookupKeys('$$ ...')).toEqual([]);
  });

  it('a run is cut where the key would pass 40 characters', () => {
    const words = Array.from({ length: 30 }, (_, i) => String.fromCharCode(97 + (i % 26)) + i);
    const longest = Math.max(...lookupKeys(words.join(' ')).map((key) => [...key].length));
    expect(longest).toBeLessThanOrEqual(HIDDEN_WORD_MAX);
  });
});

describe('the most keys of one comment', () => {
  it('is 3,810: 200 tokens of one character, 20 of them in each run', () => {
    expect(MAX_LOOKUP_KEYS).toBe(3_810);
    // A letter and a one-character symbol alternate, all different: every character is a token.
    const symbols: string[] = [];
    for (let code = 0x2000; code < 0x3300 && symbols.length < 100; code += 1) {
      const char = String.fromCharCode(code);
      if (/\p{Extended_Pictographic}/u.test(char)) symbols.push(char);
    }
    const letters = Array.from({ length: 150 }, (_, i) => String.fromCharCode(0x4e00 + i))
      .filter((char) => /^\p{L}$/u.test(char))
      .slice(0, 100);
    expect(symbols).toHaveLength(100);
    expect(letters).toHaveLength(100);
    const comment = symbols.map((symbol, i) => letters[i]! + symbol).join('');
    expect(comment.length).toBe(200);
    expect(tokensOf(comment)).toHaveLength(200);
    expect(new Set(tokensOf(comment)).size).toBe(200);
    expect(lookupKeys(comment)).toHaveLength(MAX_LOOKUP_KEYS);
  });

  it('is not passed by words either: 100 one-letter words are 1,790 keys', () => {
    const letters = Array.from(
      { length: 100 },
      (_, i) => String.fromCharCode(0x3b1 + (i % 24)) + '',
    );
    const comment = letters.join(' ');
    expect(comment.length).toBe(199);
    expect(lookupKeys(comment).length).toBeLessThanOrEqual(MAX_LOOKUP_KEYS);
  });
});

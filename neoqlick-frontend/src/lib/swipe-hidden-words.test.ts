import { describe, expect, it } from 'vitest';
import {
  appendWords,
  cleanWord,
  focusAfterRemoval,
  prependWords,
  putBack,
  wordLength,
} from './swipe-hidden-words';

const w = (id: string) => ({ id, word: id });

describe('hidden words, the plain functions', () => {
  it('cleans a word of stray spaces and counts it as a person does', () => {
    expect(cleanWord('  red \t flag\n')).toBe('red flag');
    expect(wordLength('año')).toBe(3);
    expect(wordLength('😀😀')).toBe(2);
  });

  it('adds a page without repeating a word, in the order they came', () => {
    expect(appendWords([w('a'), w('b')], [w('b'), w('c')])).toEqual([w('a'), w('b'), w('c')]);
  });

  it('puts a new word first and leaves one that is shown where it is', () => {
    expect(prependWords([w('a'), w('b')], [w('n')])).toEqual([w('n'), w('a'), w('b')]);
    expect(prependWords([w('a'), w('b')], [w('b')])).toEqual([w('a'), w('b')]);
  });

  it('puts a word back where it was, clamped to the list, and never twice', () => {
    expect(putBack([w('a'), w('c')], w('b'), 1)).toEqual([w('a'), w('b'), w('c')]);
    expect(putBack([w('a')], w('b'), 9)).toEqual([w('a'), w('b')]);
    expect(putBack([w('a')], w('b'), -3)).toEqual([w('b'), w('a')]);
    expect(putBack([w('a'), w('b')], w('b'), 0)).toEqual([w('a'), w('b')]);
  });

  it('sends the focus to the next chip, or to the line (null) after the last one', () => {
    const shown = [w('a'), w('b'), w('c')];
    expect(focusAfterRemoval(shown, 'a')).toBe('b');
    expect(focusAfterRemoval(shown, 'c')).toBeNull();
    expect(focusAfterRemoval(shown, 'zzz')).toBeNull();
  });
});

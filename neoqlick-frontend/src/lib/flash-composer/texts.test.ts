import { describe, expect, it } from 'vitest';
import { altFromTexts, buildTexts, cleanTextInput } from './texts';
import { emojiBox, textBox, timeBox } from './test-elements';
import { MAX_TEXT_BOXES, TEXT_MAX } from './limits';

describe('buildTexts', () => {
  it('is the text boxes only, in the order they were added, trimmed', () => {
    const texts = buildTexts([
      textBox({ id: 'a', text: '  first  ' }),
      emojiBox(),
      timeBox(),
      textBox({ id: 'b', text: 'second\nline' }),
    ]);
    expect(texts).toEqual(['first', 'second\nline']);
  });

  it('leaves out a box that says nothing, and sends nothing when none says anything', () => {
    expect(buildTexts([textBox({ text: '   \n ' }), textBox({ id: 'b', text: '' })])).toEqual([]);
    expect(buildTexts([emojiBox(), timeBox()])).toEqual([]);
    expect(buildTexts([])).toEqual([]);
  });

  it('keeps at most 10 strings of 200 code points each, as the API takes', () => {
    const many = Array.from({ length: 14 }, (_, at) => textBox({ id: `t${at}`, text: `n${at}` }));
    expect(buildTexts(many)).toHaveLength(MAX_TEXT_BOXES);
    expect(buildTexts(many)[9]).toBe('n9');
    const long = buildTexts([textBox({ text: '😀'.repeat(300) })]);
    expect(Array.from(long[0]!)).toHaveLength(TEXT_MAX);
  });

  it('is what goes to the API as one JSON array of plain strings', () => {
    const body = JSON.stringify(buildTexts([textBox({ text: 'Hi "you"' })]));
    expect(JSON.parse(body)).toEqual(['Hi "you"']);
  });
});

describe('cleanTextInput', () => {
  it('removes control and bidirectional-override characters, keeps line breaks', () => {
    expect(cleanTextInput('a\u0000b\u202ec\u2066d\u007fe\tf')).toBe('abcdef');
    expect(cleanTextInput('one\r\ntwo\rthree\nfour')).toBe('one\ntwo\nthree\nfour');
  });

  it('cuts at 200 code points, never in the middle of one', () => {
    const cut = cleanTextInput('😀'.repeat(250));
    expect(Array.from(cut)).toHaveLength(TEXT_MAX);
    expect(cut.endsWith('😀')).toBe(true);
  });

  it('keeps ordinary text, other scripts and emoji as they are', () => {
    expect(cleanTextInput('Ça va ? Привет 你好 😀')).toBe('Ça va ? Привет 你好 😀');
  });
});

describe('altFromTexts', () => {
  it('joins the texts with a space', () => {
    expect(altFromTexts(['Happy birthday', 'Madrid'])).toBe('Happy birthday Madrid');
  });

  it('turns line breaks into spaces and drops invisible characters', () => {
    expect(altFromTexts(['two\nlines', 'x\u202ey'])).toBe('two lines x y');
  });

  it('cuts at 200 code points, as the API refuses more', () => {
    const alt = altFromTexts(['a'.repeat(150), 'b'.repeat(150)]);
    expect(Array.from(alt)).toHaveLength(200);
  });

  it('is empty with no text', () => {
    expect(altFromTexts([])).toBe('');
  });
});

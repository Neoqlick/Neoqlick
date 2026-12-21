import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  blockOf,
  contrastOn,
  facesOf,
  fontOf,
  luminance,
  MAX_LINE,
  TEXT_PX,
  TRANSLUCENT_ALPHA,
  wrap,
} from './blocks';
import { COVERED_ALPHA } from './limits';
import { halfEm, emojiBox, textBox, timeBox } from './test-elements';

const font = fontOf('display700');

describe('wrap', () => {
  it('breaks a paragraph on spaces so no line is wider than the maximum', () => {
    // 64 px at half an em is 32 px a character: 864 px is 27 characters.
    const lines = wrap('aaaa bbbb cccc dddd eeee ffff gggg hhhh', font, MAX_LINE, halfEm);
    expect(lines.map((line) => line.text)).toEqual(['aaaa bbbb cccc dddd eeee', 'ffff gggg hhhh']);
    for (const line of lines) expect(line.width).toBeLessThanOrEqual(MAX_LINE);
  });

  it('cuts a word that is longer than a line between characters, never in a code point', () => {
    const lines = wrap('😀'.repeat(40), font, MAX_LINE, halfEm);
    expect(lines.length).toBeGreaterThan(1);
    expect(lines.map((line) => line.text).join('')).toBe('😀'.repeat(40));
    for (const line of lines) expect(line.width).toBeLessThanOrEqual(MAX_LINE);
  });

  it('keeps an empty paragraph as an empty line', () => {
    expect(wrap('', font, MAX_LINE, halfEm)).toEqual([{ text: '', width: 0 }]);
  });
});

describe('the layout of a text box', () => {
  it('keeps the author’s line breaks and sizes the box to the widest line', () => {
    const block = blockOf(textBox({ text: 'ab\nabcd\n\nx' }), halfEm);
    expect(block.lines.map((line) => line.text)).toEqual(['ab', 'abcd', '', 'x']);
    expect(block.width).toBe(4 * 32);
    expect(block.lineHeight).toBe(TEXT_PX * 1.25);
    expect(block.height).toBe(4 * TEXT_PX * 1.25);
    expect(block.background).toBeNull();
  });

  it('puts the baseline where the font’s own metrics say, inside the line', () => {
    const block = blockOf(textBox(), halfEm);
    // (80 - (51.2 + 12.8)) / 2 + 51.2
    expect(block.baseline).toBeCloseTo(59.2);
  });

  it('uses the chosen style: Montserrat in three weights, Plex and JetBrains Mono', () => {
    expect(fontOf('display600')).toMatchObject({ role: 'display', weight: 600 });
    expect(fontOf('display700')).toMatchObject({ role: 'display', weight: 700 });
    expect(fontOf('display800')).toMatchObject({ role: 'display', weight: 800 });
    expect(fontOf('body')).toMatchObject({ role: 'body', weight: 500 });
    expect(fontOf('mono')).toMatchObject({ role: 'mono', weight: 500 });
  });

  it('draws the faces from the weights the self-hosted files carry, and no others', () => {
    // The ranges are those of `fonts.ts`: Montserrat 600 to 800, IBM Plex Sans and JetBrains Mono 400 to 700.
    const source = readFileSync(join(import.meta.dirname, '../../app/fonts.ts'), 'utf8');
    expect(source).toContain("weight: '600 800'");
    expect(source.match(/weight: '400 700'/g)).toHaveLength(4);
    const ranges = { display: [600, 800], body: [400, 700], mono: [400, 700] } as const;
    for (const key of ['display600', 'display700', 'display800', 'body', 'mono'] as const) {
      const face = fontOf(key);
      const [low, high] = ranges[face.role];
      expect(face.weight).toBeGreaterThanOrEqual(low);
      expect(face.weight).toBeLessThanOrEqual(high);
    }
  });

  it('gives a solid background the chosen colour with ink or white text on it', () => {
    const white = blockOf(textBox({ color: 'white', background: 'solid' }), halfEm);
    expect(white.background).toMatchObject({ color: '#ffffff', alpha: 1 });
    expect(white.color).toBe('#160f2b');
    const grape = blockOf(textBox({ color: 'grape', background: 'solid' }), halfEm);
    expect(grape.background?.color).toBe('#2b0f4d');
    expect(grape.color).toBe('#ffffff');
    expect(white.padX).toBeGreaterThan(0);
    expect(white.width).toBe(5 * 32 + 2 * white.padX);
  });

  it('gives a translucent background that the meter counts, shaded away from the text', () => {
    // 0.55 of 255 is 140: at or above the alpha the API counts as covered.
    expect(Math.round(TRANSLUCENT_ALPHA * 255)).toBeGreaterThanOrEqual(COVERED_ALPHA);
    const light = blockOf(textBox({ color: 'white', background: 'translucent' }), halfEm);
    expect(light.background).toMatchObject({ color: '#1a1033', alpha: TRANSLUCENT_ALPHA });
    expect(light.color).toBe('#ffffff');
    const dark = blockOf(textBox({ color: 'ink', background: 'translucent' }), halfEm);
    expect(dark.background?.color).toBe('#ffffff');
    expect(dark.color).toBe('#160f2b');
  });
});

describe('emoji and time', () => {
  it('lays an emoji out as one big glyph', () => {
    const block = blockOf(emojiBox(), halfEm);
    expect(block.lines).toHaveLength(1);
    expect(block.font.px).toBe(128);
    expect(block.width).toBe(64);
    expect(block.background).toBeNull();
  });

  it('draws the three time styles: plain, on a white pill, mono on night', () => {
    const plain = blockOf(timeBox({ style: 'plain' }), halfEm);
    const pill = blockOf(timeBox({ style: 'pill' }), halfEm);
    const mono = blockOf(timeBox({ style: 'mono' }), halfEm);
    expect(plain.background).toBeNull();
    expect(pill.background).toMatchObject({ color: '#ffffff', alpha: 1 });
    expect(pill.color).toBe('#160f2b');
    expect(mono.background).toMatchObject({ color: '#1a1033' });
    expect(mono.font.role).toBe('mono');
    expect(pill.width).toBeGreaterThan(plain.width * 0 + 4 * 28);
  });
});

describe('luminance and contrast', () => {
  it('puts ink on the light colours and white on the dark ones', () => {
    expect(luminance('#ffffff')).toBeCloseTo(1);
    expect(luminance('#000000')).toBeCloseTo(0);
    for (const light of ['#ffffff', '#f1ecfd', '#ffd1db', '#f5a524']) {
      expect(contrastOn(light)).toBe('#160f2b');
    }
    for (const dark of ['#7c3aed', '#5b21b6', '#2b0f4d', '#160f2b', '#2f5fb4']) {
      expect(contrastOn(dark)).toBe('#ffffff');
    }
  });
});

describe('facesOf', () => {
  it('lists each face once with every text it must draw', () => {
    const faces = facesOf(
      [textBox({ text: 'ab' }), textBox({ id: 'b', text: 'cd' }), timeBox({ style: 'mono' })],
      halfEm,
    );
    expect([...faces.keys()].toSorted()).toEqual(['display:700', 'mono:500']);
    expect(faces.get('display:700')).toBe('abcd');
  });
});

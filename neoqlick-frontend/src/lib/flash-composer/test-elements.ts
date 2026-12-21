import type { EmojiElement, TextElement, TimeElement } from './elements';
import type { Measurer } from './blocks';

/** A measurer where every character is half the font size wide: the layouts are easy to predict. */
export const halfEm: Measurer = {
  width: (text, font) => Array.from(text).length * font.px * 0.5,
  vertical: (font) => ({ ascent: font.px * 0.8, descent: font.px * 0.2 }),
};

export const textBox = (patch: Partial<TextElement> = {}): TextElement => ({
  id: 't1',
  kind: 'text',
  text: 'Hello',
  font: 'display700',
  color: 'white',
  background: 'none',
  align: 'center',
  x: 0.5,
  y: 0.42,
  scale: 1,
  rotation: 0,
  ...patch,
});

export const emojiBox = (patch: Partial<EmojiElement> = {}): EmojiElement => ({
  id: 'e1',
  kind: 'emoji',
  glyph: '😀',
  x: 0.5,
  y: 0.5,
  scale: 1,
  rotation: 0,
  ...patch,
});

export const timeBox = (patch: Partial<TimeElement> = {}): TimeElement => ({
  id: 'c1',
  kind: 'time',
  text: '14:05',
  style: 'plain',
  x: 0.5,
  y: 0.3,
  scale: 1,
  rotation: 0,
  ...patch,
});

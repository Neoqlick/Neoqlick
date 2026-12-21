import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  addBlock,
  clampPlacement,
  colorValue,
  emojiPlace,
  EMOJI_STEP,
  newId,
  PALETTE,
  textBoxCount,
} from './elements';
import { MAX_ELEMENTS, MAX_TEXT_BOXES } from './limits';
import { emojiBox, textBox } from './test-elements';

describe('the palette', () => {
  it('has twelve colours, every one a brand token of the stylesheet', () => {
    const tokens = readFileSync(join(import.meta.dirname, '../../styles/tokens.css'), 'utf8');
    expect(PALETTE).toHaveLength(12);
    expect(new Set(PALETTE.map((color) => color.key)).size).toBe(12);
    for (const color of PALETTE) {
      expect(tokens.toLowerCase(), color.key).toContain(`${color.value};`);
    }
  });

  it('finds a colour by its key', () => {
    expect(colorValue('coral')).toBe('#ff5a7a');
  });
});

describe('addBlock', () => {
  it('allows ten text boxes and no more', () => {
    const nine = Array.from({ length: MAX_TEXT_BOXES - 1 }, (_, at) => textBox({ id: `t${at}` }));
    expect(addBlock(nine, 'text')).toBeNull();
    const ten = [...nine, textBox({ id: 'last' })];
    expect(textBoxCount(ten)).toBe(10);
    expect(addBlock(ten, 'text')).toBe('textBoxes');
    expect(addBlock(ten, 'emoji')).toBeNull();
  });

  it('allows thirty elements of all kinds and no more', () => {
    const all = Array.from({ length: MAX_ELEMENTS }, (_, at) => emojiBox({ id: `e${at}` }));
    expect(addBlock(all.slice(1), 'emoji')).toBeNull();
    expect(addBlock(all, 'emoji')).toBe('elements');
    expect(addBlock(all, 'text')).toBe('elements');
  });
});

describe('clampPlacement', () => {
  it('keeps the centre in the frame, the scale in range and the turn in [0, 1)', () => {
    expect(clampPlacement({ x: -1, y: 2, scale: 10, rotation: 1.25 })).toEqual({
      x: 0,
      y: 1,
      scale: 4,
      rotation: 0.25,
    });
    expect(clampPlacement({ x: 0.3, y: 0.3, scale: 0.01, rotation: -0.25 })).toEqual({
      x: 0.3,
      y: 0.3,
      scale: 0.25,
      rotation: 0.75,
    });
    expect(clampPlacement({ x: 0.5, y: 0.5, scale: 1, rotation: Number.NaN }).rotation).toBe(0);
  });
});

describe('emojiPlace', () => {
  it('puts each new emoji a step lower and to the right, five times, then starts again', () => {
    const placed = [] as ReturnType<typeof emojiBox>[];
    for (let at = 0; at < 6; at += 1) {
      placed.push(emojiBox({ id: `e${at}`, ...emojiPlace(placed) }));
    }
    expect(placed.map((one) => one.x)).toEqual([0.5, 0.54, 0.58, 0.62, 0.66, 0.5].map((n) => n));
    expect(EMOJI_STEP).toBe(0.04);
  });

  it('counts only the emoji, not the texts', () => {
    expect(emojiPlace([textBox(), textBox({ id: 'b' })])).toEqual({ x: 0.5, y: 0.5 });
  });
});

describe('newId', () => {
  it('is different each time', () => {
    expect(newId()).not.toBe(newId());
  });
});

import { describe, expect, it } from 'vitest';
import { percentages, resultsOf } from './swipe-flash-stickers.view.js';

const base = { id: 'x', x: 0, y: 0, scale: 1, rotation: 0 };
const poll = {
  ...base,
  type: 'POLL' as const,
  prompt: 'p',
  options: ['a', 'b'] as [string, string],
};
const slider = { ...base, type: 'SLIDER' as const, prompt: 'p', emoji: '😍' };
const question = { ...base, type: 'QUESTION' as const, prompt: 'p' };

describe('results of a sticker', () => {
  it('shows nothing under five answers and never for a question', () => {
    expect(resultsOf(poll, [{ choice: 0, n: 4 }])).toBeNull();
    expect(resultsOf(poll, [{ choice: 0, n: 5 }])).toEqual({ percent: [100, 0] });
    expect(resultsOf(question, [{ choice: null, n: 50 }])).toBeNull();
  });

  it('percentages are integers that add up to 100', () => {
    for (let a = 0; a <= 12; a += 1) {
      for (let b = 0; b <= 12; b += 1) {
        const [x, y] = percentages(a, b);
        expect(x + y).toBe(a + b > 0 ? 100 : 0);
        expect(Number.isInteger(x) && Number.isInteger(y)).toBe(true);
      }
    }
    expect(percentages(1, 2)).toEqual([33, 67]);
  });

  it('a slider shows the whole-number average', () => {
    expect(
      resultsOf(slider, [
        { choice: 10, n: 2 },
        { choice: 21, n: 3 },
      ]),
    ).toEqual({ average: 17 });
  });
});

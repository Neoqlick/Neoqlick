import { describe, expect, it } from 'vitest';
import { coveredPixels, meterOf } from './coverage';
import {
  COVERAGE_API_PERCENT,
  COVERAGE_LIMIT_PERCENT,
  COVERED_ALPHA,
  OVERLAY_MAX_BYTES,
} from './limits';

/** RGBA bytes of `total` pixels with `covered` of them at `alpha`, the rest transparent. */
function pixels(total: number, covered: number, alpha = 255): Uint8ClampedArray {
  const data = new Uint8ClampedArray(total * 4);
  for (let at = 0; at < covered; at += 1) data[at * 4 + 3] = alpha;
  return data;
}

describe('the numbers of the rule', () => {
  it('are the API’s 35 % cap, 3.5 MiB and alpha 128, and the website stops under the cap', () => {
    expect(COVERAGE_API_PERCENT).toBe(35);
    expect(COVERED_ALPHA).toBe(128);
    expect(OVERLAY_MAX_BYTES).toBe(3.5 * 1024 * 1024);
    expect(COVERAGE_LIMIT_PERCENT).toBeLessThan(COVERAGE_API_PERCENT);
  });
});

describe('coveredPixels', () => {
  it('counts a pixel from alpha 128, as the API does, and not 127', () => {
    expect(coveredPixels(pixels(10, 4, 128))).toBe(4);
    expect(coveredPixels(pixels(10, 4, 127))).toBe(0);
    expect(coveredPixels(pixels(10, 10, 255))).toBe(10);
  });

  it('reads only the alpha byte of each pixel', () => {
    const data = new Uint8ClampedArray([255, 255, 255, 0, 0, 0, 0, 255]);
    expect(coveredPixels(data)).toBe(1);
  });
});

describe('meterOf', () => {
  it('allows exactly the limit and refuses one pixel more', () => {
    const exactly = meterOf(33, 100);
    expect(exactly.over).toBe(false);
    expect(exactly.full).toBe(true);
    expect(exactly.percent).toBe(100);
    const past = meterOf(34, 100);
    expect(past.over).toBe(true);
    expect(past.full).toBe(true);
  });

  it('is not full a pixel under the limit, and says how much of the limit is used', () => {
    const under = meterOf(32, 100);
    expect(under.full).toBe(false);
    expect(under.over).toBe(false);
    expect(meterOf(16.5, 100).percent).toBe(50);
    expect(meterOf(0, 100).percent).toBe(0);
  });

  it('works on a whole frame without float surprises', () => {
    const total = 1080 * 1920;
    const limit = (total * COVERAGE_LIMIT_PERCENT) / 100;
    expect(Number.isInteger(limit)).toBe(true);
    expect(meterOf(limit, total).over).toBe(false);
    expect(meterOf(limit + 1, total).over).toBe(true);
    // The API's own cap is never what the website stops at.
    expect(meterOf((total * COVERAGE_API_PERCENT) / 100, total).over).toBe(true);
  });

  it('says nothing is used when there is nothing to measure', () => {
    expect(meterOf(0, 0)).toMatchObject({ used: 0, percent: 0, full: false, over: false });
  });
});

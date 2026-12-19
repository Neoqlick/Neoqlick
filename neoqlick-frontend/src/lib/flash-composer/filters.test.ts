import { describe, expect, it } from 'vitest';
import { applyFilterToPixels, filterColour, FLASH_FILTERS, scaleChroma } from './filters';

// The server (sharp) is the reference. Where it gives exact values for a known colour they are
// pinned here from its recipe. The backend's own 16x16 fixture (renderFiltered) is compared in
// `filters.fixture.test.ts`.

describe('the filters as per-pixel maths', () => {
  it('leaves NONE alone and never changes alpha', () => {
    const pixels = new Uint8ClampedArray([10, 20, 30, 77, 200, 100, 50, 255]);
    const before = Array.from(pixels);
    applyFilterToPixels(pixels, 'NONE');
    expect(Array.from(pixels)).toEqual(before);
    applyFilterToPixels(pixels, 'VIVID');
    expect(pixels[3]).toBe(77);
    expect(pixels[7]).toBe(255);
  });

  it('applies the recomb of WARM and COOL on the channels, clamped', () => {
    expect(filterColour('WARM', 100, 100, 100)).toEqual([110, 100, 84]);
    expect(filterColour('WARM', 250, 100, 100)).toEqual([255, 100, 84]);
    expect(filterColour('COOL', 100, 100, 100)).toEqual([86, 100, 112]);
    expect(filterColour('COOL', 100, 100, 250)).toEqual([86, 100, 255]);
  });

  it('makes MONO a grey from the linear-light luminance, not an average', () => {
    const [r, g, b] = filterColour('MONO', 255, 0, 0);
    expect(r).toBe(g);
    expect(g).toBe(b);
    // Red's luminance is 0.2127 in linear light, which is 127 in sRGB (an average would be 85).
    expect(r).toBe(127);
  });

  it('makes NOIR a MONO with its contrast: grey first, then 1.35x - 38', () => {
    const [r] = filterColour('NOIR', 255, 0, 0);
    // 127 first (the grey is a whole level), then 1.35 x 127 - 38 = 133.45, which the server truncates.
    expect(r).toBe(133);
    expect(filterColour('NOIR', 0, 0, 0)).toEqual([0, 0, 0]);
  });

  it('lifts the blacks in FADE (linear 0.78x + 34) and scales saturation before it', () => {
    expect(filterColour('FADE', 0, 0, 0)).toEqual([34, 34, 34]);
    expect(filterColour('FADE', 255, 255, 255)).toEqual(
      [Math.floor(0.78 * 255 + 34)].flatMap((v) => [v, v, v]),
    );
  });

  it('leaves greys grey under a saturation change, and boosts a colour under VIVID', () => {
    const [r, g, b] = scaleChroma(128, 128, 128, 1.45);
    expect(Math.abs(r - 128)).toBeLessThanOrEqual(1);
    expect(Math.abs(g - 128)).toBeLessThanOrEqual(1);
    expect(Math.abs(b - 128)).toBeLessThanOrEqual(1);
    const [vr, , vb] = filterColour('VIVID', 200, 100, 100);
    expect(vr - vb).toBeGreaterThan(100);
  });

  it('does the steps in the server order: grey, recomb, saturation, linear', () => {
    // FADE of a colour is not the same as its linear first and saturation after.
    const [r, g, b] = scaleChroma(200, 100, 100, 0.78).map((v) =>
      Math.floor(0.78 * Math.round(v) + 34),
    );
    expect(filterColour('FADE', 200, 100, 100)).toEqual([r, g, b]);
  });

  it('knows every filter of the API', () => {
    expect(FLASH_FILTERS).toEqual(['NONE', 'WARM', 'COOL', 'MONO', 'FADE', 'VIVID', 'NOIR']);
  });
});

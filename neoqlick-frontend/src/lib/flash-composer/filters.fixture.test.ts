import { describe, expect, it } from 'vitest';
import fixture from '../flash-filter-fixture.json';
import { applyFilterToPixels, FLASH_FILTERS, type FlashFilter } from './filters';

// The API's own 16x16 picture (the server's renderFiltered through sharp is the reference). The
// preview must reproduce every filter's output from the same input. The recomb filters are exact
// (the server truncates). The greys differ by one level on about a tenth of the pixels (libvips
// reads its luminance from a table), the saturation filters by one, and VIVID and NOIR, which
// stretch a one-level difference by 1.08 and 1.35 and by a clipped chroma, by up to two.
const TOLERANCE: Record<FlashFilter, number> = {
  NONE: 0,
  WARM: 0,
  COOL: 0,
  MONO: 1,
  FADE: 1,
  VIVID: 2,
  NOIR: 2,
};

type Fixture = {
  width: number;
  height: number;
  input: number[];
  outputs: Record<FlashFilter, number[]>;
};
const { width, height, input, outputs } = fixture as Fixture;

describe('the preview against the server fixture', () => {
  it('has the shape this test expects', () => {
    expect(width * height * 3).toBe(input.length);
    for (const name of FLASH_FILTERS) expect(outputs[name]).toHaveLength(input.length);
  });

  for (const name of FLASH_FILTERS) {
    it(`reproduces ${name} within ${TOLERANCE[name]} level${TOLERANCE[name] === 1 ? '' : 's'} a channel`, () => {
      const rgba = new Uint8ClampedArray(width * height * 4);
      for (let i = 0; i < width * height; i += 1) {
        rgba[i * 4] = input[i * 3]!;
        rgba[i * 4 + 1] = input[i * 3 + 1]!;
        rgba[i * 4 + 2] = input[i * 3 + 2]!;
        rgba[i * 4 + 3] = 255;
      }
      applyFilterToPixels(rgba, name);
      let worst = 0;
      for (let i = 0; i < width * height; i += 1) {
        for (let c = 0; c < 3; c += 1) {
          worst = Math.max(worst, Math.abs(rgba[i * 4 + c]! - outputs[name][i * 3 + c]!));
        }
      }
      expect(worst).toBeLessThanOrEqual(TOLERANCE[name]);
    });
  }
});

import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import {
  FLASH_VIDEO,
  PROFILE_VIDEO,
  UNIFORM_DEVIATION,
  lumaDeviation,
  snapVideoCrop,
} from './swipe-video.js';

describe('snapVideoCrop', () => {
  it('takes the largest centred window of the ratio when there is no crop, in units of 6x8', () => {
    expect(snapVideoCrop(1280, 720, undefined, PROFILE_VIDEO)).toEqual({
      left: 370,
      top: 0,
      width: 540,
      height: 720,
    });
    // 1081 wide: the unit cannot be cut in half, and the offset is even.
    const odd = snapVideoCrop(1081, 721, undefined, PROFILE_VIDEO)!;
    expect(odd.width % 6).toBe(0);
    expect(odd.height % 8).toBe(0);
    expect(odd.width / 3).toBe(odd.height / 4);
  });

  it('snaps a Flash to 9:16 in units of 18x32', () => {
    expect(snapVideoCrop(1920, 1080, undefined, FLASH_VIDEO)).toEqual({
      // 33 units of 18x32, centred at 663 and 12, and both offsets rounded down to even.
      left: 662,
      top: 12,
      width: 594,
      height: 1056,
    });
  });

  it('keeps every side and every offset even and the window inside the frame', () => {
    for (const [w, h] of [
      [1280, 720],
      [1081, 721],
      [3840, 2160],
      [721, 1281],
      [997, 1993],
    ]) {
      for (const crop of [
        undefined,
        { x: 0.13, y: 0.07, w: 0.61, h: 0.83 },
        { x: 0.999, y: 0, w: 1, h: 1 },
      ]) {
        for (const shape of [PROFILE_VIDEO, FLASH_VIDEO]) {
          const window = snapVideoCrop(w!, h!, crop, shape);
          if (!window) continue;
          expect([
            w,
            h,
            window.width % 2,
            window.height % 2,
            window.left % 2,
            window.top % 2,
          ]).toEqual([w, h, 0, 0, 0, 0]);
          expect(window.left).toBeGreaterThanOrEqual(0);
          expect(window.top).toBeGreaterThanOrEqual(0);
          expect(window.left + window.width).toBeLessThanOrEqual(w!);
          expect(window.top + window.height).toBeLessThanOrEqual(h!);
        }
      }
    }
  });

  it('follows the crop the person drew', () => {
    const left = snapVideoCrop(1280, 720, { x: 0, y: 0, w: 0.5, h: 1 }, PROFILE_VIDEO)!;
    const right = snapVideoCrop(1280, 720, { x: 0.5, y: 0, w: 0.5, h: 1 }, PROFILE_VIDEO)!;
    expect(left.left).toBeLessThan(right.left);
    expect(left.left + left.width).toBeLessThanOrEqual(640);
    expect(right.left).toBeGreaterThanOrEqual(640);
  });

  it('refuses a window under 300x400 or 306x544', () => {
    expect(snapVideoCrop(1280, 720, { x: 0, y: 0, w: 0.1, h: 0.1 }, PROFILE_VIDEO)).toBeUndefined();
    expect(snapVideoCrop(299, 1000, undefined, PROFILE_VIDEO)).toBeUndefined();
    expect(snapVideoCrop(1280, 720, { x: 0, y: 0, w: 1, h: 0.7 }, FLASH_VIDEO)).toBeUndefined();
    expect(snapVideoCrop(306, 544, undefined, FLASH_VIDEO)).toEqual({
      left: 0,
      top: 0,
      width: 306,
      height: 544,
    });
    expect(snapVideoCrop(300, 400, undefined, PROFILE_VIDEO)).toEqual({
      left: 0,
      top: 0,
      width: 300,
      height: 400,
    });
  });
});

describe('lumaDeviation', () => {
  // eslint-disable-next-line unicorn/consistent-function-scoping
  const frame = (pixels: (x: number, y: number) => number) => {
    const data = Buffer.alloc(200 * 200 * 3);
    for (let y = 0; y < 200; y += 1) {
      for (let x = 0; x < 200; x += 1)
        data.fill(pixels(x, y), (y * 200 + x) * 3, (y * 200 + x) * 3 + 3);
    }
    return sharp(data, { raw: { width: 200, height: 200, channels: 3 } })
      .png()
      .toBuffer();
  };

  it('is about nothing for a black or flat frame, and large for a picture', async () => {
    expect(await lumaDeviation(await frame(() => 0))).toBeLessThan(UNIFORM_DEVIATION);
    expect(await lumaDeviation(await frame(() => 128))).toBeLessThan(UNIFORM_DEVIATION);
    // A slow fade is uniform enough; a picture with an edge is not.
    expect(await lumaDeviation(await frame((x) => 20 + (x % 2)))).toBeLessThan(UNIFORM_DEVIATION);
    expect(await lumaDeviation(await frame((x) => (x < 100 ? 0 : 255)))).toBeGreaterThan(100);
  });

  it('does not depend on the size of the frame', async () => {
    const small = await sharp({
      create: { width: 64, height: 64, channels: 3, background: '#808080' },
    })
      .png()
      .toBuffer();
    const large = await sharp({
      create: { width: 2000, height: 1200, channels: 3, background: '#808080' },
    })
      .png()
      .toBuffer();
    expect(await lumaDeviation(small)).toBeCloseTo(await lumaDeviation(large), 5);
  });
});

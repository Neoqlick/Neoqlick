import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { FLASH_SHAPE, processPhoto, snapCrop } from './swipe-image.js';

/** A smooth picture with a left half that differs from its right: any crop changes it. */
async function picture(width: number, height: number): Promise<Buffer> {
  const pixels = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = (y * width + x) * 3;
      pixels[i] = 128 + 120 * Math.sin((x / width) * 9 + (y / height) * 5);
      pixels[i + 1] = 128 + 120 * Math.cos((y / height) * 13 - (x / width) * 3);
      pixels[i + 2] = x < width / 2 ? 255 : 20;
    }
  }
  return sharp(pixels, { raw: { width, height, channels: 3 } })
    .jpeg()
    .toBuffer();
}

describe('snapCrop with the Flash shape (9:16)', () => {
  it('snaps to exactly 9:16 around the centre, without a crop', () => {
    expect(snapCrop(2000, 1000, undefined, FLASH_SHAPE)).toEqual({
      left: 721,
      top: 4,
      width: 558,
      height: 992,
    });
    for (const [w, h] of [
      [1000, 1000],
      [777, 1913],
      [1920, 1080],
    ] as const) {
      const rect = snapCrop(w, h, undefined, FLASH_SHAPE)!;
      expect(rect.width * 16).toBe(rect.height * 9);
    }
  });

  it('judges the snapped rectangle: 297x528 is too small, 306x544 is the least', () => {
    expect(snapCrop(1000, 1000, { x: 0, y: 0, w: 0.2975, h: 0.5285 }, FLASH_SHAPE)).toBeUndefined();
    expect(snapCrop(1000, 1000, { x: 0, y: 0, w: 0.3065, h: 0.5445 }, FLASH_SHAPE)).toMatchObject({
      width: 306,
      height: 544,
    });
  });

  it('refuses under 306x544, the least exact 9:16 that is 300 wide', () => {
    expect(snapCrop(305, 543, undefined, FLASH_SHAPE)).toBeUndefined();
    expect(snapCrop(306, 544, undefined, FLASH_SHAPE)).toEqual({
      left: 0,
      top: 0,
      width: 306,
      height: 544,
    });
    // The same image is a 3:4 photo: the shapes do not leak into each other.
    expect(snapCrop(306, 544)).toEqual({ left: 0, top: 68, width: 306, height: 408 });
  });
});

describe('processPhoto with the Flash shape', () => {
  it('caps at 1080x1920, never enlarges, and keeps the fingerprint of the whole image', async () => {
    const image = await picture(3000, 2000);
    const whole = await processPhoto(image);
    const flash = await processPhoto(image, { x: 0, y: 0, w: 0.5, h: 1 }, FLASH_SHAPE);
    if (typeof whole !== 'object' || typeof flash !== 'object') throw new Error('not usable');
    expect([flash.width, flash.height]).toEqual([1080, 1920]);
    expect(flash.hash).toBe(whole.hash);
    const small = await processPhoto(await picture(900, 1000), undefined, FLASH_SHAPE);
    if (typeof small !== 'object') throw new Error('not usable');
    expect([small.width, small.height]).toEqual([558, 992]);
  });

  it("answers 'too-small' for a crop under the minimum, undefined for a small image without one", async () => {
    const image = await picture(2000, 2000);
    expect(await processPhoto(image, { x: 0, y: 0, w: 0.1, h: 0.2 }, FLASH_SHAPE)).toBe(
      'too-small',
    );
    expect(await processPhoto(await picture(250, 300), undefined, FLASH_SHAPE)).toBeUndefined();
  });
});

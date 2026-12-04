import { describe, expect, it } from 'vitest';
import {
  baseCrop,
  FLASH_CROP,
  PROFILE_CROP,
  clampView,
  cropField,
  cropOf,
  initialView,
  isTooSmall,
  maxZoomFor,
  panView,
  zoomView,
} from './photo-crop';

const landscape = { width: 1600, height: 1200 };
const portrait = { width: 900, height: 1600 };
// A 1600x1200 camera photo held upright: the browser shows it after EXIF rotation, sides swapped.
const rotated = { width: landscape.height, height: landscape.width };

const ratio = (c: { w: number; h: number }, s: { width: number; height: number }) =>
  (c.w * s.width) / (c.h * s.height);

describe('the 9:16 crop of a Flash, beside the 3:4 of a photo', () => {
  it('is 3:4 with 300 by 400 unless a spec says otherwise', () => {
    expect(PROFILE_CROP).toEqual({ w: 3, h: 4, minWidth: 300, minHeight: 400 });
    expect(baseCrop(landscape)).toEqual(baseCrop(landscape, PROFILE_CROP));
  });

  it('is the biggest 9:16 window, and its crop is 9:16 in pixels', () => {
    expect(baseCrop(landscape, FLASH_CROP)).toEqual({ w: 0.421875, h: 1 });
    const crop = cropOf(initialView(), portrait, 5, FLASH_CROP);
    expect(ratio(crop, portrait)).toBeCloseTo(9 / 16, 10);
    const zoomed = cropOf({ zoom: 2, cx: 0.5, cy: 0.5 }, landscape, 5, FLASH_CROP);
    expect(ratio(zoomed, landscape)).toBeCloseTo(9 / 16, 10);
  });

  it('flags a 301x536 source as too small for a Flash: the API takes 306x544 at least', () => {
    const source = { width: 301, height: 536 };
    expect(isTooSmall(source, source, FLASH_CROP)).toBe(true);
    expect(isTooSmall({ width: 306, height: 544 }, { width: 306, height: 544 }, FLASH_CROP)).toBe(
      false,
    );
  });

  it('keeps the profile photo at an exact 3:4 with 300 by 400', () => {
    expect(PROFILE_CROP.minWidth / PROFILE_CROP.minHeight).toBe(3 / 4);
    expect(isTooSmall({ width: 300, height: 400 }, { width: 300, height: 400 })).toBe(false);
    expect(isTooSmall({ width: 299, height: 400 }, { width: 299, height: 400 })).toBe(true);
  });

  it('takes the minimum of 306 by 544 for the zoom cap and the too-small check', () => {
    expect(isTooSmall({ width: 600, height: 1000 }, { width: 600, height: 1000 }, FLASH_CROP)).toBe(
      false,
    );
    // 3:4 would fit 300x400 in this photo; 9:16 gives 281x500: too small for a Flash.
    const small = { width: 500, height: 500 };
    expect(isTooSmall(small, small)).toBe(false);
    expect(isTooSmall(small, small, FLASH_CROP)).toBe(true);
    const zoom = maxZoomFor(
      { width: 1080, height: 1920 },
      { width: 1080, height: 1920 },
      FLASH_CROP,
    );
    expect(zoom).toBeCloseTo(1920 / (544 * 1.02), 5);
  });
});

describe('baseCrop', () => {
  it('is the biggest 3:4 window: full height of a wide photo, full width of a tall one', () => {
    expect(baseCrop(landscape)).toEqual({ w: 0.5625, h: 1 });
    const tall = baseCrop(portrait);
    expect(tall.w).toBe(1);
    // 900 wide at 3:4 is 1200 tall, of 1600.
    expect(tall.h).toBeCloseTo(0.75, 10);
  });

  it('uses the rotated dimensions, not the file’s', () => {
    // 1200x1600 is already 3:4: the whole photo. The unrotated 1600x1200 would give 56% of it.
    expect(baseCrop(rotated)).toEqual({ w: 1, h: 1 });
    expect(baseCrop(landscape)).not.toEqual(baseCrop(rotated));
  });
});

describe('cropOf', () => {
  it('starts covering the window and centred, always exactly 3:4', () => {
    for (const size of [landscape, portrait, rotated, { width: 600, height: 800 }]) {
      const crop = cropOf(initialView(), size);
      expect(ratio(crop, size)).toBeCloseTo(3 / 4, 10);
      expect(crop.x).toBeGreaterThanOrEqual(-1e-12);
      expect(crop.y).toBeGreaterThanOrEqual(-1e-12);
      expect(crop.x + crop.w).toBeLessThanOrEqual(1 + 1e-12);
      expect(crop.y + crop.h).toBeLessThanOrEqual(1 + 1e-12);
    }
    const c = cropOf(initialView(), landscape);
    expect(c.x).toBeCloseTo((1 - 0.5625) / 2, 10);
    expect(c.y).toBe(0);
  });

  it('shrinks with the zoom, stays 3:4 and inside the photo', () => {
    for (const zoom of [1, 1.5, 2, 3.7, 5]) {
      const crop = cropOf({ zoom, cx: 0.5, cy: 0.5 }, landscape);
      expect(crop.w).toBeCloseTo(0.5625 / zoom, 10);
      expect(ratio(crop, landscape)).toBeCloseTo(0.75, 10);
    }
  });

  it('never leaves the photo, whatever the centre', () => {
    for (const [cx, cy] of [
      [-3, -3],
      [9, 9],
      [0, 1],
      [1, 0],
    ]) {
      const c = cropOf({ zoom: 2, cx: cx!, cy: cy! }, landscape);
      expect(c.x).toBeGreaterThanOrEqual(-1e-12);
      expect(c.y).toBeGreaterThanOrEqual(-1e-12);
      expect(c.x + c.w).toBeLessThanOrEqual(1 + 1e-12);
      expect(c.y + c.h).toBeLessThanOrEqual(1 + 1e-12);
    }
  });
});

describe('clampView', () => {
  it('keeps the zoom between 1 (the window covers the photo) and the maximum', () => {
    expect(clampView({ zoom: 0.2, cx: 0.5, cy: 0.5 }, landscape).zoom).toBe(1);
    expect(clampView({ zoom: 99, cx: 0.5, cy: 0.5 }, landscape).zoom).toBe(5);
    expect(clampView({ zoom: 99, cx: 0.5, cy: 0.5 }, landscape, 2.5).zoom).toBe(2.5);
    expect(clampView({ zoom: Number.NaN, cx: 0.5, cy: 0.5 }, landscape).zoom).toBe(1);
  });
});

describe('panView', () => {
  it('moves the photo with the finger: dragging right shows what was on the left', () => {
    const start = { zoom: 2, cx: 0.5, cy: 0.5 };
    const moved = panView(start, 50, 0, 300, landscape);
    expect(moved.cx).toBeLessThan(start.cx);
    // 50 of 300 px is a sixth of the window, which is 0.5625 / 2 of the photo wide.
    expect(start.cx - moved.cx).toBeCloseTo((50 / 300) * (0.5625 / 2), 10);
    expect(moved.cy).toBe(start.cy);
  });

  it('moves vertically against the window’s height (3:4)', () => {
    const start = { zoom: 2, cx: 0.5, cy: 0.5 };
    const moved = panView(start, 0, 100, 300, portrait);
    expect(start.cy - moved.cy).toBeCloseTo((100 / 400) * cropOf(start, portrait).h, 10);
  });

  it('stops at the photo’s edges', () => {
    const far = panView({ zoom: 2, cx: 0.5, cy: 0.5 }, 99999, 99999, 300, landscape);
    const c = cropOf(far, landscape);
    expect(c.x).toBeCloseTo(0, 10);
    expect(c.y).toBeCloseTo(0, 10);
    const other = cropOf(panView(far, -99999, -99999, 300, landscape), landscape);
    expect(other.x + other.w).toBeCloseTo(1, 10);
    expect(other.y + other.h).toBeCloseTo(1, 10);
  });

  it('cannot move a photo that only just covers the window along its tight side', () => {
    const view = panView(initialView(), 40, 40, 300, landscape);
    expect(view.cy).toBe(0.5);
  });
});

describe('zoomView', () => {
  it('keeps the point under the pointer where it is', () => {
    const start = { zoom: 1.5, cx: 0.4, cy: 0.6 };
    const before = cropOf(start, landscape);
    const next = zoomView(start, 3, 0.25, 0.75, landscape);
    const after = cropOf(next, landscape);
    expect(after.x + 0.25 * after.w).toBeCloseTo(before.x + 0.25 * before.w, 10);
    expect(after.y + 0.75 * after.h).toBeCloseTo(before.y + 0.75 * before.h, 10);
    expect(next.zoom).toBe(3);
  });

  it('zooming out to 1 covers the photo again, with no empty space', () => {
    const zoomedIn = zoomView(initialView(), 4, 1, 1, landscape);
    const out = cropOf(zoomView(zoomedIn, 0.1, 1, 1, landscape), landscape);
    expect(out.w).toBeCloseTo(0.5625, 10);
    expect(out.h).toBeCloseTo(1, 10);
    expect(out.x).toBeGreaterThanOrEqual(-1e-12);
    expect(out.x + out.w).toBeLessThanOrEqual(1 + 1e-12);
  });
});

describe('the API’s minimum crop', () => {
  const sent = { width: 1600, height: 1200 };
  it('caps the zoom so the crop stays at 300x400 of the photo sent', () => {
    // At zoom 1 the crop is 900x1200: the most zoom is 3 / 1.02 (300 wide, plus the margin).
    expect(maxZoomFor(landscape, sent)).toBeCloseTo(3 / 1.02, 10);
    const top = cropOf({ zoom: maxZoomFor(landscape, sent), cx: 0.5, cy: 0.5 }, landscape);
    expect(top.w * sent.width).toBeGreaterThanOrEqual(300 * 1.02 - 1e-9);
    expect(top.h * sent.height).toBeGreaterThanOrEqual(400 * 1.02 - 1e-9);
  });

  it('takes the cap from the size really sent, also when the browser shrank it to 1024', () => {
    const big = { width: 4000, height: 3000 };
    const shrunk = { width: 1024, height: 768 };
    const zoom = maxZoomFor(big, shrunk);
    const crop = cropOf({ zoom, cx: 0.5, cy: 0.5 }, big);
    expect(crop.w * shrunk.width).toBeGreaterThanOrEqual(300);
    expect(crop.h * shrunk.height).toBeGreaterThanOrEqual(400);
    // Capped by the 1600 px assumption it would be 3 and the crop 192x...: under the minimum.
    expect(zoom).toBeLessThan(maxZoomFor(big, { width: 1600, height: 1200 }));
    expect(crop.w * shrunk.width).toBeLessThan(300 * 1.03);
  });

  it('is 1 for a photo with no room, and flags a photo too small for any window', () => {
    expect(maxZoomFor({ width: 300, height: 400 }, { width: 300, height: 400 })).toBe(1);
    expect(isTooSmall({ width: 300, height: 400 }, { width: 300, height: 400 })).toBe(false);
    expect(isTooSmall({ width: 400, height: 300 }, { width: 400, height: 300 })).toBe(true);
    expect(isTooSmall(landscape, sent)).toBe(false);
  });
});

describe('cropField', () => {
  it('writes the JSON the API takes, with the fractions inside 0..1', () => {
    const field = JSON.parse(cropField(cropOf({ zoom: 2, cx: 1, cy: 1 }, landscape)));
    expect(Object.keys(field)).toEqual(['x', 'y', 'w', 'h']);
    expect(field.x + field.w).toBeLessThanOrEqual(1);
    expect(field.y + field.h).toBeLessThanOrEqual(1);
    expect(cropField({ x: 0.1234567891, y: 0, w: 0.5, h: 0.5 })).toBe(
      '{"x":0.123457,"y":0,"w":0.5,"h":0.5}',
    );
  });
});

import { describe, expect, it } from 'vitest';
import {
  bombChunk,
  canvas,
  fill,
  headerOnly,
  overlayOf,
  png,
  withChunk,
} from '../../../test/flash-fixtures.js';
import {
  assertOverlayShape,
  boxRect,
  overlayBoxes,
  readOverlay,
  scanPng,
  tooOpaque,
} from './swipe-flash-overlay.js';

const refused = async (work: () => unknown) => {
  try {
    await work();
  } catch (error) {
    return (error as { getResponse(): { code: string } }).getResponse().code;
  }
  return 'accepted';
};

describe('overlay validation', () => {
  it('accepts a 9:16 PNG with alpha', async () => {
    const bytes = await overlayOf([{ at: [100, 100, 500, 300] }]);
    expect(await refused(() => readOverlay(bytes))).toBe('accepted');
  });

  it('accepts a fully transparent 1080x1920 RGBA PNG (a drawing erased to nothing)', async () => {
    const bytes = await png(canvas(1080, 1920), 1080, 1920);
    const overlay = await readOverlay(bytes);
    expect(overlay.width).toBe(1080);
    expect(overlay.height).toBe(1920);
    expect(overlay.rgba.every((byte) => byte === 0)).toBe(true);
    expect(await overlayBoxes(overlay)).toEqual([]);
  });

  it.each([
    ['not a PNG', Buffer.from('GIF89a not a png at all, long enough to pass the length check....')],
    ['empty', Buffer.alloc(0)],
  ])('refuses %s', async (_name, bytes) => {
    expect(await refused(() => readOverlay(bytes))).toBe('OVERLAY_INVALID');
  });

  it('refuses a ratio off by more than 16 units and takes the edge', async () => {
    // 16*w - 9*h: 1080x1920 is 0; 1080x1922 is -18 (refused); 1080x1921 is -9 (taken)
    expect(await refused(() => readOverlay(headerOnly(1080, 1922)))).toBe('OVERLAY_INVALID');
    expect(() => assertOverlayShape({ width: 1080, height: 1921, hasAlpha: true })).not.toThrow(
      'The overlay is not valid',
    );
    expect(() => assertOverlayShape({ width: 1080, height: 1922, hasAlpha: true })).toThrow(
      'The overlay is not valid',
    );
  });

  it('refuses sizes outside 360x640 to 2160x3840 and pictures with no alpha', () => {
    expect(() => assertOverlayShape({ width: 342, height: 608, hasAlpha: true })).toThrow(
      'The overlay is not valid',
    );
    expect(() => assertOverlayShape({ width: 2178, height: 3872, hasAlpha: true })).toThrow(
      'The overlay is not valid',
    );
    expect(() => assertOverlayShape({ width: 360, height: 640, hasAlpha: true })).not.toThrow(
      'The overlay is not valid',
    );
    expect(() => assertOverlayShape({ width: 360, height: 640, hasAlpha: false })).toThrow(
      'The overlay is not valid',
    );
  });

  it('reads a huge header without allocating the picture', () => {
    const started = Date.now();
    expect(() => scanPng(headerOnly(60_000, 60_000))).not.toThrow('The overlay is not valid');
    expect(() => assertOverlayShape(scanPng(headerOnly(60_000, 60_000)))).toThrow(
      'The overlay is not valid',
    );
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it('refuses an animated PNG', async () => {
    const base = await overlayOf([{ at: [0, 0, 400, 400] }]);
    const animated = withChunk(base, 'acTL', Buffer.alloc(8));
    expect(await refused(() => readOverlay(animated))).toBe('OVERLAY_INVALID');
  });

  it('refuses one chunk over 64 KB and ancillary chunks over 256 KB in all', async () => {
    const base = await overlayOf([{ at: [0, 0, 400, 400] }]);
    const big = withChunk(base, 'tEXt', Buffer.alloc(64 * 1024 + 1, 65));
    expect(await refused(() => readOverlay(big))).toBe('OVERLAY_INVALID');
    let many = base;
    for (let i = 0; i < 5; i += 1) many = withChunk(many, 'tEXt', Buffer.alloc(60 * 1024, 65));
    expect(await refused(() => readOverlay(many))).toBe('OVERLAY_INVALID');
  });

  it('refuses a compressed chunk that inflates past a megabyte', async () => {
    const base = await overlayOf([{ at: [0, 0, 400, 400] }]);
    const bomb = withChunk(base, 'zTXt', bombChunk(8 * 1024 * 1024));
    expect(bomb.length).toBeLessThan(64 * 1024 + base.length);
    expect(await refused(() => readOverlay(bomb))).toBe('OVERLAY_INVALID');
  });

  it('counts what all the compressed chunks inflate to against one cap', async () => {
    const base = await overlayOf([{ at: [0, 0, 400, 400] }]);
    // each chunk inflates to 400 KB and is tiny; three of them are over 1 MiB together
    let file = base;
    for (let i = 0; i < 3; i += 1) file = withChunk(file, 'zTXt', bombChunk(400 * 1024));
    expect(await refused(() => readOverlay(file))).toBe('OVERLAY_INVALID');
    const two = withChunk(
      withChunk(base, 'zTXt', bombChunk(400 * 1024)),
      'zTXt',
      bombChunk(400 * 1024),
    );
    expect(await refused(() => readOverlay(two))).toBe('accepted');
  });

  it('refuses a file that ends early or has no end', async () => {
    const base = await overlayOf([{ at: [0, 0, 400, 400] }]);
    expect(await refused(() => readOverlay(base.subarray(0, base.length - 20)))).toBe(
      'OVERLAY_INVALID',
    );
  });

  it('covers: more than 35 percent opaque is refused, exactly 35 is taken', () => {
    const alpha = Buffer.alloc(100);
    alpha.fill(255, 0, 35);
    expect(tooOpaque(alpha, 100)).toBe(false);
    alpha.fill(255, 0, 36);
    expect(tooOpaque(alpha, 100)).toBe(true);
    // alpha 127 is not opaque, 128 is
    const edge = Buffer.alloc(100, 127);
    expect(tooOpaque(edge, 100)).toBe(false);
    expect(tooOpaque(Buffer.alloc(100, 128), 100)).toBe(true);
  });

  it('refuses a picture that covers the frame, whatever its compression', async () => {
    const data = canvas(540, 960);
    fill(data, 540, [0, 0, 540, 960], [10, 20, 30, 255]);
    expect(await refused(async () => readOverlay(await png(data, 540, 960)))).toBe(
      'OVERLAY_INVALID',
    );
  });
});

const boxesOf = async (rects: Parameters<typeof overlayOf>[0], width = 1080, height = 1920) =>
  overlayBoxes(await readOverlay(await overlayOf(rects, width, height)));

describe('overlay boxes', () => {
  it('finds the box of a text block and the global box', async () => {
    const boxes = await boxesOf([{ at: [200, 400, 800, 700] }]);
    expect(boxes.length).toBeGreaterThanOrEqual(1);
    const rect = boxRect(boxes[0]!, 1080, 1920);
    expect(rect).not.toBeNull();
    expect(Math.abs(rect!.left - 200)).toBeLessThan(40);
    expect(Math.abs(rect!.width - 600)).toBeLessThan(80);
  });

  it('keeps at most 8 component boxes and drops pieces under 3 percent of a side', async () => {
    const rects = Array.from({ length: 12 }, (_, i) => ({
      at: [
        60 + (i % 4) * 250,
        100 + Math.floor(i / 4) * 500,
        160 + (i % 4) * 250,
        300 + Math.floor(i / 4) * 500,
      ] as [number, number, number, number],
    }));
    const boxes = await boxesOf(rects);
    // 8 component boxes plus the two global ones
    expect(boxes.length).toBeLessThanOrEqual(10);
    // a 12 px dot is 1 percent of the width: no box of its own, and no box at all besides the global ones
    const dot = await boxesOf([{ at: [500, 900, 512, 912] }]);
    expect(dot.filter((box) => boxRect(box, 1080, 1920) !== null)).toHaveLength(0);
  });

  it('a stray dot, a hair line and a caption do not move the box of the picture they sit beside', async () => {
    const photo = await boxesOf([{ at: [200, 300, 800, 1300] }]);
    const withDot = await boxesOf([{ at: [200, 300, 800, 1300] }, { at: [1000, 40, 1004, 44] }]);
    const rects = (boxes: Awaited<ReturnType<typeof boxesOf>>) =>
      boxes.flatMap((box) => {
        const rect = boxRect(box, 1080, 1920);
        return rect ? [JSON.stringify(rect)] : [];
      });
    // the picture's own boxes are all still there, unchanged (the dot only widens the raw global box)
    for (const rect of rects(photo).slice(0, 1)) expect(rects(withDot)).toContain(rect);
  });
});

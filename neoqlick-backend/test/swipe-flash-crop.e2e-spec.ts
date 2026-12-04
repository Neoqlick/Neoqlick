import 'reflect-metadata';
import sharp from 'sharp';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { Role } from '../src/generated/prisma/client.js';
import {
  dHash,
  hashDistance,
  FLASH_SHAPE,
  processPhoto,
  type CropFraction,
} from '../src/modules/swipe/swipe-image.js';
import { bootFlash, type FlashHarness, type Person } from './flash-harness.js';

/**
 * A Flash is cropped to exactly 9:16 at upload, like a story's frame (decision 52), and keeps ONE
 * fingerprint: the whole uploaded image's, taken before the crop.
 */

/** A wide (4:3, never 9:16) smooth picture of its own (`seed`). */
async function wide(seed: number, width = 1200, height = 900): Promise<Buffer> {
  const pixels = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = (y * width + x) * 3;
      pixels[i] = 128 + 120 * Math.sin((x / width) * (9 + seed) + (y / height) * 5);
      pixels[i + 1] = 128 + 120 * Math.cos((y / height) * (13 + seed) - (x / width) * 3);
      pixels[i + 2] = 128 + 120 * Math.sin((x / width) * 7 * (y / height) * (11 + seed));
    }
  }
  return sharp(pixels, { raw: { width, height, channels: 3 } })
    .jpeg()
    .toBuffer();
}

const LEFT: CropFraction = { x: 0, y: 0, w: 0.3, h: 1 };
const RIGHT: CropFraction = { x: 0.7, y: 0, w: 0.3, h: 1 };

describe('Flash crop (e2e)', () => {
  let h: FlashHarness;
  const blocked: string[] = [];

  beforeAll(async () => {
    h = await bootFlash();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    h.arrange();
    await h.clean();
    await h.prisma.swipeBlockedHash.deleteMany({ where: { hash: { in: blocked } } });
    blocked.length = 0;
  });

  afterAll(async () => {
    await h?.close();
  });

  const publish = (who: Person, file: Buffer, crop?: string) => {
    let req = request(h.server())
      .post('/v1/swipe/flashes')
      .set(who.auth)
      .field('consent', 'true')
      .field('ackScreenshots', 'true')
      .field('viewMode', 'WINDOW')
      .field('audience', 'DECK');
    if (crop !== undefined) req = req.field('crop', crop);
    return req.attach('file', file, 'flash.jpg');
  };

  const rowOf = async (who: Person) => {
    const row = await h.prisma.swipeFlash.findFirstOrThrow({
      where: { ownerId: who.id },
      orderBy: { createdAt: 'desc' },
    });
    const meta = await sharp((await h.storage.readAll(row.storageKey!))!).metadata();
    return { row, meta };
  };

  it('stores exactly 9:16 with or without crop, and the one fingerprint of the whole image', async () => {
    h.arrange();
    const image = await wide(3);
    const whole = await processPhoto(image, undefined, FLASH_SHAPE);
    if (typeof whole !== 'object') throw new Error('not usable');
    // 1200x900: the largest centred 9:16 is 504x896; a 30% strip is 360x900, so 360x640.
    const sizes: Record<string, number[]> = {
      none: [504, 896],
      left: [360, 640],
      right: [360, 640],
    };
    const crops: Record<string, string | undefined> = {
      none: undefined,
      left: JSON.stringify(LEFT),
      right: JSON.stringify(RIGHT),
    };
    for (const name of Object.keys(crops)) {
      const who = await h.member();
      const res = await publish(who, image, crops[name]);
      expect([name, res.status, res.body.detail]).toEqual([name, 201, undefined]);
      const { row, meta } = await rowOf(who);
      expect([name, row.width, row.height]).toEqual([name, ...sizes[name]!]);
      expect(row.width * 16).toBe(row.height * 9);
      expect([meta.width, meta.height]).toEqual([row.width, row.height]);
      expect(row.hash).toBe(whole.hash);
    }
  });

  it('answers 400 for a bad crop and 400 CROP_TOO_SMALL for one under 306x544', async () => {
    h.arrange();
    const image = await wide(4);
    const who = await h.member();
    const bad = await publish(who, image, '{"x":0}');
    expect([bad.status, bad.body.code]).toEqual([400, undefined]);
    const small = await publish(who, image, JSON.stringify({ x: 0, y: 0, w: 0.1, h: 0.1 }));
    expect([small.status, small.body.code]).toEqual([400, 'CROP_TOO_SMALL']);
    // The snapped rectangle is judged: 297x528 is too small, 306x544 is accepted.
    const square = await wide(4, 1000, 1000);
    const borderline = await publish(who, square, '{"x":0,"y":0,"w":0.2975,"h":0.5285}');
    expect([borderline.status, borderline.body.code]).toEqual([400, 'CROP_TOO_SMALL']);
    const least = await publish(who, square, '{"x":0,"y":0,"w":0.3065,"h":0.5445}');
    expect(least.status).toBe(201);
    const { row } = await rowOf(who);
    expect([row.width, row.height]).toEqual([306, 544]);
    // Without crop, an image under 306x544 is the usual unusable-image 400.
    const tiny = await publish(who, await wide(4, 250, 300));
    expect([tiny.status, tiny.body.code]).toEqual([400, undefined]);
    expect(await h.prisma.swipeFlash.count({ where: { ownerId: who.id } })).toBe(1);
  });

  it('refuses a team-removed Flash published again with another crop', async () => {
    h.arrange();
    const image = await wide(5);
    const admin = await h.member({ role: Role.ADMIN });
    const author = await h.member();
    expect((await publish(author, image, JSON.stringify(LEFT))).status).toBe(201);
    const { row } = await rowOf(author);
    blocked.push(row.hash);
    await request(h.server())
      .post(`/v1/admin/swipe/flashes/${row.id}/remove`)
      .set(admin.auth)
      .send({ reason: 'Non-consensual content', category: 'NON_CONSENSUAL' })
      .expect(204);
    // The two framings look different from each other: only the source's fingerprint, taken
    // before the crop, can catch the second one.
    const left = await processPhoto(image, LEFT, FLASH_SHAPE);
    const right = await processPhoto(image, RIGHT, FLASH_SHAPE);
    if (typeof left !== 'object' || typeof right !== 'object') throw new Error('not usable');
    expect(hashDistance(await dHash(left.data), await dHash(right.data))).toBeGreaterThan(6);

    for (const crop of [JSON.stringify(RIGHT), undefined]) {
      expect((await publish(author, image, crop)).status).toBe(400);
    }
    expect(await h.prisma.swipeFlash.count({ where: { ownerId: author.id } })).toBe(1);
  });
});

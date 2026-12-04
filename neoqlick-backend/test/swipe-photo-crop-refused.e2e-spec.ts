import { BadRequestException } from '@nestjs/common';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  dHash,
  hashDistance,
  processPhoto,
  type CropFraction,
  type ProcessedPhoto,
} from '../src/modules/swipe/swipe-image.js';
import { bootHidden, type Hidden } from './hidden-harness.js';

/**
 * A photo's one fingerprint is the whole uploaded image's, taken before the crop (decision 52): the
 * one rule of the refused image, the blocks and the copies see the image, whatever its framing.
 */

/** A wide, smooth picture of its own (`seed`): crops of it look nothing like each other. */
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

async function usable(image: Buffer, crop?: CropFraction): Promise<ProcessedPhoto> {
  const photo = await processPhoto(image, crop);
  if (typeof photo !== 'object') throw new Error(`not usable: ${String(photo)}`);
  return photo;
}

const LEFT: CropFraction = { x: 0, y: 0, w: 0.5, h: 1 };
const RIGHT: CropFraction = { x: 0.5, y: 0, w: 0.5, h: 1 };

/** The two framings must look different from each other and from the whole, or nothing is proved. */
async function framings(seed: number) {
  const image = await wide(seed);
  const whole = await usable(image);
  const [left, right] = [await usable(image, LEFT), await usable(image, RIGHT)];
  for (const framing of [left, right]) {
    expect(framing.hash).toBe(whole.hash);
    expect(hashDistance(await dHash(framing.data), whole.hash)).toBeGreaterThan(6);
  }
  expect(hashDistance(await dHash(left.data), await dHash(right.data))).toBeGreaterThan(6);
  return { image, whole };
}
describe('Swipe: a cropped photo is the same image as its source (e2e)', () => {
  let h: Hidden;
  const blocked: string[] = [];

  beforeAll(async () => {
    h = await bootHidden();
  });

  afterAll(async () => {
    await h.prisma.swipeBlockedHash.deleteMany({ where: { hash: { in: blocked } } });
    await h.close();
  });

  const upload = (who: { id: string }, image: Buffer, crop?: CropFraction) =>
    h.swipe.uploadPhoto(who.id, image, new Date(), false, crop);

  it('stores the whole image fingerprint and a 3:4 photo', async () => {
    const f = await framings(10);
    const owner = await h.uploader('crs');
    const photo = await upload(owner, f.image, LEFT);
    const row = await h.prisma.swipePhoto.findUniqueOrThrow({ where: { id: photo.id } });
    expect(row.hash).toBe(f.whole.hash);
    expect(row.width * 4).toBe(row.height * 3);
  });

  it('a photo the team removed (and blocked) cannot come back with another framing, from anyone', async () => {
    const f = await framings(11);
    const owner = await h.uploader('crr');
    const stranger = await h.uploader('crr2');
    const photo = await upload(owner, f.image, LEFT);
    await h.adm(`photos/${photo.id}/reject`, { reason: 'Removed', block: true }).expect(204);
    blocked.push(f.whole.hash);
    expect(await h.prisma.swipeBlockedHash.count({ where: { hash: f.whole.hash } })).toBe(1);
    // Another framing, and none at all, by the owner and by somebody else.
    for (const who of [owner, stranger]) {
      for (const crop of [RIGHT, undefined]) {
        await expect(upload(who, f.image, crop)).rejects.toBeInstanceOf(BadRequestException);
      }
    }
    // Another picture is still welcome.
    await upload(stranger, await wide(12), LEFT);
  });

  it('what the owner was told stays refused: their own removed photo, with another framing', async () => {
    const f = await framings(13);
    const owner = await h.uploader('cro');
    const photo = await upload(owner, f.image, LEFT);
    // Removed without blocking the image: the owner's own REJECTED photo still refuses it.
    await h.adm(`photos/${photo.id}/reject`, { reason: 'Removed', block: false }).expect(204);
    await expect(upload(owner, f.image, RIGHT)).rejects.toBeInstanceOf(BadRequestException);
    await expect(upload(owner, f.image)).rejects.toBeInstanceOf(BadRequestException);
  });

  it('somebody else cannot upload a picture held by an open MINOR report with another framing', async () => {
    const f = await framings(14);
    const reporter = await h.member('crmr');
    const other = await h.uploader('crm2');
    const photo = await upload(await h.uploader('crm1'), f.image, LEFT);
    await h.report(reporter, photo.id, 'MINOR').expect(204);
    await expect(upload(other, f.image, RIGHT)).rejects.toBeInstanceOf(BadRequestException);
    await expect(upload(other, f.image)).rejects.toBeInstanceOf(BadRequestException);
  });
});

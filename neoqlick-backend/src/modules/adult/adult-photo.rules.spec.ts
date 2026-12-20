import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { hashDistance } from '../swipe/swipe-image.js';
import {
  OTHER_VERIFICATION_DISTANCE,
  refusalOf,
  verificationFingerprints,
} from './adult-photo.rules.js';

/** A noisy image: many set bits in its fingerprint. */
async function noisy(seed: number): Promise<Buffer> {
  const side = 96;
  let state = (seed * 2654435761) >>> 0 || 1;
  const next = () => {
    state ^= state << 13;
    state >>>= 0;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    return state & 0xff;
  };
  const cells = Array.from({ length: 144 }, () => [next(), next(), next()]);
  const pixels = Buffer.alloc(side * side * 3);
  for (let y = 0; y < side; y += 1) {
    for (let x = 0; x < side; x += 1) {
      const cell = cells[Math.floor((y * 12) / side) * 12 + Math.floor((x * 12) / side)]!;
      pixels.set(cell as number[], (y * side + x) * 3);
    }
  }
  return sharp(pixels, { raw: { width: side, height: side, channels: 3 } })
    .png()
    .toBuffer();
}

/** A person-sized shape on a plain wall: what most verification photos look like. */
const onWall = (value: number) =>
  sharp({ create: { width: 90, height: 160, channels: 3, background: '#e6e6e6' } })
    .composite([
      {
        input: {
          create: {
            width: 24 + (value % 20),
            height: 100 + (value % 30),
            channels: 3,
            background: { r: (value * 37) % 255, g: (value * 91) % 255, b: 60 },
          },
        },
        left: 8 + (value % 40),
        top: 10 + (value % 15),
      },
    ])
    .png()
    .toBuffer();

const NONE = { blocked: [] as string[], own: [] as string[], others: [] as string[] };

describe('the fingerprints of a verification photo', () => {
  it('has one for the image and one for its mirror', async () => {
    const image = await noisy(1);
    const [plain, mirror] = await verificationFingerprints(image);
    expect(plain).toMatch(/^[0-9a-f]{16}$/);
    expect(mirror).not.toBe(plain);
    const flipped = await sharp(image).flop().png().toBuffer();
    expect((await verificationFingerprints(flipped))[0]).toBe(mirror);
  });

  it('finds a mirrored copy of a blocked image', async () => {
    const image = await noisy(2);
    const [hash] = await verificationFingerprints(image);
    const mirrored = await verificationFingerprints(await sharp(image).flop().png().toBuffer());
    expect(refusalOf(mirrored, { ...NONE, blocked: [hash!] })).toBe('REFUSED');
  });
});

describe('what a photo is refused for', () => {
  it('is a blocked image within 6 bits, and not one at 7', async () => {
    const [hash] = await verificationFingerprints(await noisy(3));
    const near = (n: number) =>
      (parseInt(hash!.slice(0, 2), 16) ^ ((1 << n) - 1)).toString(16).padStart(2, '0') +
      hash!.slice(2);
    expect(refusalOf([near(6)], { ...NONE, blocked: [hash!] })).toBe('REFUSED');
    expect(refusalOf([near(7)], { ...NONE, blocked: [hash!] })).toBeNull();
  });

  it('is a near copy of the person’s own photo, said in its own words', async () => {
    const [hash] = await verificationFingerprints(await noisy(4));
    expect(refusalOf([hash!], { ...NONE, own: [hash!] })).toBe('ALREADY_USED');
  });

  it('is another account’s verification photo within 4 bits, not 5', async () => {
    const [hash] = await verificationFingerprints(await noisy(5));
    const flip = (n: number) =>
      (parseInt(hash!.slice(0, 2), 16) ^ ((1 << n) - 1)).toString(16).padStart(2, '0') +
      hash!.slice(2);
    expect(OTHER_VERIFICATION_DISTANCE).toBe(4);
    expect(refusalOf([flip(4)], { ...NONE, others: [hash!] })).toBe('REFUSED');
    expect(refusalOf([flip(5)], { ...NONE, others: [hash!] })).toBeNull();
  });

  it('checks blocked images first, then the person’s own, then others', async () => {
    const [hash] = await verificationFingerprints(await noisy(6));
    expect(refusalOf([hash!], { blocked: [hash!], own: [hash!], others: [hash!] })).toBe('REFUSED');
    expect(refusalOf([hash!], { blocked: [], own: [hash!], others: [hash!] })).toBe('ALREADY_USED');
  });

  it('never matches a fingerprint with almost no structure against own or other photos', () => {
    expect(refusalOf(['0000000000000000'], { ...NONE, own: ['0000000000000000'] })).toBeNull();
    expect(refusalOf(['ffffffffffffffff'], { ...NONE, others: ['ffffffffffffffff'] })).toBeNull();
  });

  it('does not take two different people on a plain wall for the same photo', async () => {
    const first = await verificationFingerprints(await onWall(3));
    const second = await verificationFingerprints(await onWall(17));
    expect(refusalOf(second, { ...NONE, others: first })).toBeNull();
    expect(hashDistance(first[0]!, second[0]!)).toBeGreaterThan(OTHER_VERIFICATION_DISTANCE);
  });
});

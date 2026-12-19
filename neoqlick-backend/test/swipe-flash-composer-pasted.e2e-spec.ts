import 'reflect-metadata';
import sharp from 'sharp';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { dHash, hashDistance, processImage, setBits } from '../src/modules/swipe/swipe-image.js';
import { bootFlash, type FlashHarness, type Person } from './flash-harness.js';
import { canvas, fill, png, smoothJpeg } from './flash-fixtures.js';

const codeOf = (res: { body: { code?: string } }) => res.body.code;

/** The raw pixels of a picture of its own, `width` by `height`, as RGB. */
const pixelsOf = async (seed: number, width: number, height: number) =>
  sharp(await smoothJpeg(seed, width, height))
    .removeAlpha()
    .raw()
    .toBuffer();

/**
 * A removed picture that somebody tries to get past the refused-image rule by drawing it into the
 * overlay (or by cropping it out of a larger canvas), in the ways the spec names. Each case is run
 * twice: once with the picture blocked (it must be refused) and once without (it must publish), so a
 * refusal is the rule's and not the fixture's.
 */
describe('Flash composer: a removed image drawn into the overlay or cropped (e2e)', () => {
  let h: FlashHarness;
  const blocked: string[] = [];

  beforeAll(async () => {
    h = await bootFlash();
  });
  afterEach(async () => {
    h.arrange();
    await h.clean();
    await h.prisma.swipeBlockedHash.deleteMany({ where: { hash: { in: blocked } } });
    blocked.length = 0;
  });
  afterAll(async () => {
    await h?.close();
  });

  const publish = (who: Person, file: Buffer, extra: { overlay?: Buffer; crop?: string } = {}) => {
    let req = request(h.server())
      .post('/v1/swipe/flashes')
      .set(who.auth)
      .field('consent', 'true')
      .field('ackScreenshots', 'true')
      .field('viewMode', 'WINDOW')
      .field('audience', 'DECK');
    if (extra.crop) req = req.field('crop', extra.crop);
    if (extra.overlay) {
      req = req.attach('overlay', extra.overlay, { filename: 'o.png', contentType: 'image/png' });
    }
    return req.attach('file', file, { filename: 'f.jpg', contentType: 'image/jpeg' });
  };

  const refuse = async (hash: string) => {
    await h.prisma.swipeBlockedHash.create({ data: { hash, reason: 'ILLEGAL' } });
    blocked.push(hash);
  };

  /** 780 x 660 of the 1080 x 1920 overlay (both on the 3 px grid the analysis uses), at `alpha`. */
  const PASTE: [number, number, number, number] = [150, 600, 930, 1260];
  const pasted = async (alpha: number, extra?: (data: Buffer) => void) => {
    const [x0, y0, x1, y1] = PASTE;
    const rgb = await pixelsOf(5, x1 - x0, y1 - y0);
    const data = canvas(1080, 1920);
    for (let y = 0; y < y1 - y0; y += 1) {
      for (let x = 0; x < x1 - x0; x += 1) {
        const from = (y * (x1 - x0) + x) * 3;
        data.set(
          [rgb[from] ?? 0, rgb[from + 1] ?? 0, rgb[from + 2] ?? 0, alpha],
          ((y0 + y) * 1080 + x0 + x) * 4,
        );
      }
    }
    extra?.(data);
    return png(data, 1080, 1920);
  };

  /** The removed picture, as the team would have blocked it: the picture on its own. */
  const removedPicture = async () => {
    const [x0, y0, x1, y1] = PASTE;
    return dHash(
      await sharp(await pixelsOf(5, x1 - x0, y1 - y0), {
        raw: { width: x1 - x0, height: y1 - y0, channels: 3 },
      })
        .png()
        .toBuffer(),
    );
  };

  const cases: [string, number, ((data: Buffer) => void) | undefined][] = [
    ['pasted alone', 255, undefined],
    [
      'with a dot in the far corner, so the box of everything is nearly the frame',
      255,
      (data) => fill(data, 1080, [1074, 1914, 1077, 1917], [255, 255, 255, 255]),
    ],
    [
      'with a line of text-sized blocks elsewhere',
      255,
      (data) => {
        for (let i = 0; i < 8; i += 1) {
          fill(data, 1080, [90 + i * 40, 1500, 90 + i * 40 + 24, 1560], [255, 255, 255, 255]);
        }
      },
    ],
    [
      'joined to the far corner by two thin lines the width of a hair',
      255,
      (data) => {
        fill(data, 1080, [540, 1260, 543, 1920], [255, 255, 255, 255]);
        fill(data, 1080, [540, 1917, 1080, 1920], [255, 255, 255, 255]);
      },
    ],
    ['faint, at an alpha of 127', 127, undefined],
  ];

  it.each(cases)('is refused when it is pasted %s', async (_name, alpha, extra) => {
    const who = await h.member();
    const photo = await smoothJpeg(2);
    const overlay = await pasted(alpha, extra);
    const picture = await removedPicture();
    // The picture is worth hashing, and the photo is no match for it.
    expect(setBits(picture)).toBeGreaterThanOrEqual(12);
    expect(setBits(picture)).toBeLessThanOrEqual(52);
    expect(hashDistance((await processImage(photo))!.hash, picture)).toBeGreaterThan(6);
    // Not blocked: the same request publishes.
    const free = await publish(who, photo, { overlay });
    expect([free.status, codeOf(free)]).toEqual([201, undefined]);
    await h.prisma.swipeFlash.deleteMany({ where: { ownerId: who.id } });
    await h.clean();
    await refuse(picture);
    const res = await publish(who, photo, { overlay });
    expect(res.status).toBe(400);
    expect(res.body.detail).toMatch(/removed from Swipe/);
    expect(await h.prisma.swipeFlash.count({ where: { ownerId: who.id } })).toBe(0);
    expect((await h.storage.list()).length).toBe(0);
  });

  it('is refused when the blocked picture is the uploaded one, whatever is drawn over it', async () => {
    const who = await h.member();
    const photo = await smoothJpeg(3);
    await refuse((await processImage(photo))!.hash);
    const res = await publish(who, photo, { overlay: await pasted(255) });
    expect(res.status).toBe(400);
    expect(res.body.detail).toMatch(/removed from Swipe/);
    expect((await h.storage.list()).length).toBe(0);
  });

  it('keeps what it computed to itself: only the fingerprint of the original is stored', async () => {
    const who = await h.member();
    const photo = await smoothJpeg(4);
    const before = {
      blocked: await h.prisma.swipeBlockedHash.count(),
      held: await h.prisma.swipeHeldCase.count(),
    };
    const res = await publish(who, photo, { overlay: await pasted(255) });
    expect(res.status).toBe(201);
    const row = await h.prisma.swipeFlash.findFirstOrThrow({ where: { ownerId: who.id } });
    expect(row.hash).toBe((await processImage(photo))!.hash);
    expect(await h.prisma.swipeBlockedHash.count()).toBe(before.blocked);
    expect(await h.prisma.swipeHeldCase.count()).toBe(before.held);
    // Nothing of what was drawn is in the table: the picture's own fingerprint is nowhere.
    const rows = await h.prisma.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM swipe_flashes WHERE hash = ${await removedPicture()}`;
    expect(rows[0]?.n).toBe(0);
  });

  describe('a request from the current website, which sends only the file and a crop', () => {
    it('is refused when what the crop leaves is a blocked image placed in a larger canvas', async () => {
      const who = await h.member();
      const picture = await smoothJpeg(6, 900, 1600);
      const pictureHash = await dHash(picture);
      // The picture in the top-left quarter of a canvas four times its size, of another picture.
      const big = await sharp(await smoothJpeg(8, 1800, 3200))
        .composite([{ input: picture, left: 0, top: 0 }])
        .jpeg({ quality: 92 })
        .toBuffer();
      const whole = (await processImage(big))!.hash;
      // The test only proves the composite check when the original passes the rule on its own.
      expect(hashDistance(whole, pictureHash)).toBeGreaterThan(6);
      const crop = JSON.stringify({ x: 0, y: 0, w: 0.5, h: 0.5 });
      const free = await publish(who, big, { crop });
      expect(free.status).toBe(201);
      await h.prisma.swipeFlash.deleteMany({ where: { ownerId: who.id } });
      await h.clean();
      await refuse(pictureHash);
      const res = await publish(who, big, { crop });
      expect(res.status).toBe(400);
      expect(res.body.detail).toMatch(/removed from Swipe/);
      expect((await h.storage.list()).length).toBe(0);
      // Without the crop it is the whole canvas, which is no match: the check is on what is shown.
      const uncropped = await publish(who, big);
      expect(uncropped.status).toBe(201);
    });
  });
});

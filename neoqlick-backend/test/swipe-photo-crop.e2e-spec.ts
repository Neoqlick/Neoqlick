import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import sharp from 'sharp';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/app.setup.js';
import { AppConfigService } from '../src/config/app-config.service.js';
import { Role } from '../src/generated/prisma/client.js';
import { MailService } from '../src/modules/mail/mail.service.js';
import {
  hashDistance,
  processPhoto,
  type ProcessedPhoto,
} from '../src/modules/swipe/swipe-image.js';
import { SWIPE_TERMS_VERSION } from '../src/modules/swipe/swipe.schemas.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

/**
 * The profile photo is cropped to exactly 3:4 at upload (decision 52): `crop` is optional, the
 * default is the centred 3:4, and the refused-image rule looks at the whole image and at the crop.
 */
const tag = randomUUID().slice(0, 8);

/** A wide, smooth picture of its own (`seed`): its hash is stable and differs from the next one. */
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

async function usable(...args: Parameters<typeof processPhoto>): Promise<ProcessedPhoto> {
  const photo = await processPhoto(...args);
  if (typeof photo !== 'object') throw new Error(`not usable: ${String(photo)}`);
  return photo;
}

describe('Swipe photo crop (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let auth: { Authorization: string };
  let userId: string;
  const server = () => app.getHttpServer();
  const blockedHashes: string[] = [];

  const post = (image: Buffer, fields: Record<string, string> = {}) => {
    let req = request(server()).post('/v1/swipe/photos').set(auth).field('consent', 'true');
    for (const [key, value] of Object.entries(fields)) req = req.field(key, value);
    return req.attach('file', image, 'photo.jpg');
  };

  const stored = async (id: string) => {
    const row = await prisma.swipePhoto.findUniqueOrThrow({ where: { id } });
    const res = await request(server())
      .get(`/v1/swipe/photos/${id}/file`)
      .set(auth)
      .buffer(true)
      .parse((response, done) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('end', () => done(null, Buffer.concat(chunks)));
      })
      .expect(200);
    return { row, file: await sharp(res.body as Buffer).metadata() };
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({ bufferLogs: true });
    configureApp(app);
    await app.init();
    prisma = app.get(PrismaService);
    vi.spyOn(app.get(AppConfigService), 'disk', 'get').mockReturnValue({
      lowBytes: 0,
      minBytes: 0,
    });
    vi.spyOn(app.get(MailService), 'send').mockResolvedValue(undefined as never);
    const email = `e2e-crop-${tag}@neoqlick.test`;
    const user = await prisma.user.create({
      data: {
        email,
        name: 'Crop',
        passwordHash: 'x',
        username: `crop_${tag}`,
        birthYear: 1990,
        adultConfirmedAt: new Date(),
      },
    });
    userId = user.id;
    auth = {
      Authorization: `Bearer ${await app
        .get(JwtService)
        .signAsync({ sub: user.id, email, name: 'Crop', role: Role.CLIENT })}`,
    };
    await request(server())
      .put('/v1/swipe/me')
      .set(auth)
      .send({
        acceptTerms: true,
        consentSpecialData: true,
        termsVersion: SWIPE_TERMS_VERSION,
      })
      .expect(200);
  });

  afterAll(async () => {
    if (prisma) {
      await prisma.swipeBlockedHash.deleteMany({ where: { hash: { in: blockedHashes } } });
      await prisma.user.deleteMany({ where: { email: { contains: `-${tag}@neoqlick.test` } } });
    }
    await app?.close();
  });

  it('crops the centred 3:4 without a crop (an old website)', async () => {
    const res = await post(await wide(1)).expect(201);
    // 1200x900: the largest 3:4 is 675x900.
    expect([res.body.width, res.body.height]).toEqual([675, 900]);
    const { row, file } = await stored(res.body.id);
    expect([row.width, row.height]).toEqual([675, 900]);
    expect([file.width, file.height, file.format]).toEqual([675, 900, 'webp']);
    await request(server()).delete(`/v1/swipe/photos/${res.body.id}`).set(auth).expect(204);
  });

  it('crops what the website chose, snapped to exactly 3:4 and capped at 1200x1600', async () => {
    const res = await post(await wide(2, 3000, 2400), {
      crop: JSON.stringify({ x: 0.1, y: 0.05, w: 0.6, h: 0.9 }),
    }).expect(201);
    expect([res.body.width, res.body.height]).toEqual([1200, 1600]);
    const { row, file } = await stored(res.body.id);
    expect([row.width, row.height, file.width, file.height]).toEqual([1200, 1600, 1200, 1600]);
    expect(row.width * 4).toBe(row.height * 3);
  });

  it('applies the same rule to an album photo', async () => {
    const res = await post(await wide(3), {
      album: 'true',
      crop: JSON.stringify({ x: 0, y: 0, w: 1, h: 1 }),
    }).expect(201);
    expect(res.body.inAlbum).toBe(true);
    expect([res.body.width, res.body.height]).toEqual([675, 900]);
  });

  it('answers 400 for a bad crop, and 400 CROP_TOO_SMALL for one under 300x400', async () => {
    const image = await wide(4);
    // The shapes a bad crop can take are all in the schema unit tests; the route is throttled.
    const bad = await post(image, { crop: '{"x":0.5,"y":0,"w":0.9,"h":1}' }).expect(400);
    expect(bad.body.errors ?? bad.body.message).toBeDefined();
    const small = await post(image, { crop: '{"x":0,"y":0,"w":0.2,"h":0.3}' }).expect(400);
    expect(small.body.code).toBe('CROP_TOO_SMALL');
    expect(bad.body.code).toBeUndefined();
    // Nothing of those stayed.
    const rows = await prisma.swipePhoto.count({ where: { ownerId: userId } });
    expect(rows).toBe(2);
  });

  it('refuses a blocked image even when the crop looks nothing like it', async () => {
    const image = await wide(5);
    const crop = { x: 0, y: 0, w: 0.4, h: 0.6 };
    const whole = await usable(image);
    const part = await usable(image, crop);
    // The crop alone is far from the blocked hash: only the whole image's hash can refuse it.
    expect(hashDistance(whole!.fullHash, part!.hash)).toBeGreaterThan(6);
    blockedHashes.push(whole!.fullHash, part!.hash);
    await prisma.swipeBlockedHash.create({
      data: { hash: whole!.fullHash, reason: 'SPAM' },
    });
    const refused = await post(image, { crop: JSON.stringify(crop) }).expect(400);
    expect(JSON.stringify(refused.body)).toContain('This image was removed from Swipe');
    // The same without the crop, and a crop with its own hash blocked, are refused alike.
    await post(image).expect(400);
    await prisma.swipeBlockedHash.deleteMany({ where: { hash: { in: blockedHashes } } });
    await prisma.swipeBlockedHash.create({
      data: { hash: part!.hash, reason: 'SPAM' },
    });
    await post(image, { crop: JSON.stringify(crop) }).expect(400);
    await prisma.swipeBlockedHash.deleteMany({ where: { hash: { in: blockedHashes } } });
    const ok = await post(image, { crop: JSON.stringify(crop) }).expect(201);
    const row = await prisma.swipePhoto.findUniqueOrThrow({ where: { id: ok.body.id } });
    expect(row.hash).toBe(part!.hash);
  });
});

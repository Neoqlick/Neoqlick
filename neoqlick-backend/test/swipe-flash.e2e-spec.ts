import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { stat } from 'node:fs/promises';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import * as argon2 from 'argon2';
import sharp from 'sharp';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/app.setup.js';
import { AppConfigService } from '../src/config/app-config.service.js';
import { Role } from '../src/generated/prisma/client.js';
import { SwipeFlashRepository } from '../src/modules/swipe/swipe-flash.repository.js';
import { DEFAULT_FLASH_LIMITS, FLASH_LIMITS } from '../src/modules/swipe/swipe-flash.rules.js';
import { SOCIAL_READY } from '../src/modules/swipe/swipe-social.rules.js';
import { SwipeSocialService } from '../src/modules/swipe/swipe-social.service.js';
import { processImage } from '../src/modules/swipe/swipe-image.js';
import { SWIPE_TERMS_VERSION } from '../src/modules/swipe/swipe.schemas.js';
import { FlashStorage } from '../src/modules/swipe/swipe.storage.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

const tag = randomUUID().slice(0, 8);
const HOUR = 60 * 60 * 1000;
/**
 * The hash of rows that are not about any image. A HIDDEN, HELD or REMOVED row keeps its hash from
 * a Flash upload, so a row left by a crashed run must not sit near the hash of a test image (a flat
 * grey one hashes to 0): this one is 32 bits from 0 and from the profile photos' hash.
 */
const FAR_HASH = 'a5a5a5a5a5a5a5a5';

type Person = { id: string; auth: { Authorization: string } };

/** A JPEG with a pattern of its own (`seed`) and EXIF data that must not reach the file. */
async function jpeg(seed: number, side = 64): Promise<Buffer> {
  const pixels = Buffer.alloc(side * side * 3);
  for (let y = 0; y < side; y += 1) {
    for (let x = 0; x < side; x += 1) {
      const i = (y * side + x) * 3;
      const v = ((x * (seed + 3)) ^ (y * (seed * 7 + 1))) & 0xff;
      pixels[i] = v;
      pixels[i + 1] = (v * seed) & 0xff;
      pixels[i + 2] = 255 - v;
    }
  }
  return sharp(pixels, { raw: { width: side, height: side, channels: 3 } })
    .jpeg()
    .withMetadata({ exif: { IFD0: { Copyright: 'secret-camera' } } })
    .toBuffer();
}

describe('Flash: publishing (e2e)', () => {
  let app: NestExpressApplication;
  let off: NestExpressApplication;
  let prisma: PrismaService;
  let storage: FlashStorage;
  let admin: Person;
  let limits: { live: number; perDay: number; serverCap: number };
  let switchesBefore: {
    feature: 'FLASH' | 'NOW';
    stage: 'OFF' | 'TEAM' | 'INVITED' | 'EVERYONE';
  }[];
  let counter = 0;

  const server = () => app.getHttpServer();
  const flashFiles = async () => new Set((await storage.list()).map((file) => file.key));

  async function member(
    options: {
      role?: Role;
      entered?: boolean;
      verified?: boolean;
      nickname?: boolean;
      photo?: 'LIVE' | 'ALBUM' | 'PENDING' | 'NONE';
      active?: boolean;
      suspended?: boolean;
      password?: string;
    } = {},
  ): Promise<Person> {
    counter += 1;
    const role = options.role ?? Role.CLIENT;
    const email = `e2e-flash-${counter}-${tag}@neoqlick.test`;
    const user = await prisma.user.create({
      data: {
        email,
        name: `Flash ${counter}`,
        role,
        passwordHash: options.password ? await argon2.hash(options.password) : 'x',
        username: `flash${counter}_${tag}`,
        birthYear: 1990,
        adultConfirmedAt: new Date(),
        isActive: options.active ?? true,
      },
    });
    if (options.entered !== false) {
      await prisma.swipeProfile.create({
        data: {
          userId: user.id,
          adultConfirmedAt: new Date(),
          termsVersion: SWIPE_TERMS_VERSION,
          termsAcceptedAt: new Date(),
          nickname: options.nickname === false ? null : `flash${counter}_${tag}`,
          ...(options.suspended ? { suspendedAt: new Date(), suspensionReason: 'test' } : {}),
        },
      });
    }
    if (options.verified !== false) {
      await prisma.adultVerification.create({
        data: { userId: user.id, status: 'APPROVED', sourceApp: 'SWIPE', decidedAt: new Date() },
      });
    }
    const photo = options.photo ?? 'LIVE';
    if (photo !== 'NONE') {
      await prisma.swipePhoto.create({
        data: {
          ref: `P${counter}${tag}`.slice(0, 8).toUpperCase(),
          ownerId: user.id,
          storageKey: `${randomUUID()}.webp`,
          width: 10,
          height: 10,
          hash: 'f0f0f0f00f0f0f0f',
          status: photo === 'PENDING' ? 'PENDING' : 'LIVE',
          inAlbum: photo === 'ALBUM',
        },
      });
    }
    const token = await app.get(JwtService).signAsync({ sub: user.id, email, name: 'x', role });
    return { id: user.id, auth: { Authorization: `Bearer ${token}` } };
  }

  const publish = (
    who: Person | undefined,
    body: { file?: Buffer; fields?: Record<string, string> } = {},
    target: NestExpressApplication = app,
  ) => {
    let req = request(target.getHttpServer()).post('/v1/swipe/flashes');
    if (who) req = req.set(who.auth);
    const fields = body.fields ?? {
      consent: 'true',
      ackScreenshots: 'true',
      viewMode: 'WINDOW',
      audience: 'DECK',
    };
    for (const [key, value] of Object.entries(fields)) req = req.field(key, value);
    if (body.file) req = req.attach('file', body.file, 'flash.jpg');
    return req;
  };

  const stale = async (
    ageHours: number,
    reviewed = false,
    status: 'LIVE' | 'EXPIRED' | 'HIDDEN' = 'LIVE',
  ) => {
    const owner = await member();
    return prisma.swipeFlash.create({
      data: {
        ref: `FQ${randomUUID().replaceAll('-', '').slice(0, 8).toUpperCase()}`,
        ownerId: owner.id,
        width: 1,
        height: 1,
        hash: FAR_HASH,
        viewMode: 'WINDOW',
        audience: 'DECK',
        status,
        createdAt: new Date(Date.now() - ageHours * HOUR),
        expiresAt: new Date(Date.now() + (24 - ageHours) * HOUR),
        reviewedAt: reviewed ? new Date() : null,
      },
    });
  };
  const clean = () => prisma.swipeFlash.deleteMany({ where: { ref: { startsWith: 'FQ' } } });

  /**
   * What every test starts from: the launch confirmed, and a disk with all the room it needs (the
   * machine running the tests may be short of it: the guard has its own test).
   */
  const arrange = () => {
    const config = app.get(AppConfigService);
    vi.spyOn(config, 'socialLaunchOk', 'get').mockReturnValue(['flash']);
    vi.spyOn(config, 'disk', 'get').mockReturnValue({ lowBytes: 0, minBytes: 0 });
  };

  /** Runs `change` after the early checks, just before the insert: the moment of the race. */
  const beforeInsert = (change: () => Promise<unknown>) => {
    const repository = app.get(SwipeFlashRepository);
    const original = repository.createWithinLimits.bind(repository);
    vi.spyOn(repository, 'createWithinLimits').mockImplementationOnce(((
      ...args: Parameters<typeof original>
    ) => change().then(() => original(...args))) as typeof original);
  };

  const insert = (who: Person, count: number, status: 'LIVE' | 'EXPIRED') =>
    prisma.swipeFlash.createMany({
      data: Array.from({ length: count }, () => ({
        ref: `FW${randomUUID().replaceAll('-', '').slice(0, 8).toUpperCase()}`,
        ownerId: who.id,
        width: 1,
        height: 1,
        hash: FAR_HASH,
        viewMode: 'WINDOW' as const,
        audience: 'DECK' as const,
        status,
        expiresAt: new Date(Date.now() + HOUR),
      })),
    });

  async function refusedAfter(who: Person, status: number, change: () => Promise<unknown>) {
    await setStage('FLASH', 'EVERYONE');
    const before = await flashFiles();
    beforeInsert(change);
    const res = await publish(who, { file: await jpeg(30) });
    expect([res.status, res.body.detail]).toEqual([status, res.body.detail]);
    expect(await rowsOf(who)).toHaveLength(0);
    expect(await flashFiles()).toEqual(before);
    return res;
  }

  /** Like `refusedAfter`, for a change that adds rows of the person's own: no new file. */
  async function refusedAfterKeepingRows(
    who: Person,
    status: number,
    change: () => Promise<unknown>,
  ) {
    await setStage('FLASH', 'EVERYONE');
    const before = await flashFiles();
    const rows = (await rowsOf(who)).length;
    beforeInsert(change);
    const res = await publish(who, { file: await jpeg(31) });
    expect([res.status, res.body.detail]).toEqual([status, res.body.detail]);
    expect(await flashFiles()).toEqual(before);
    expect((await rowsOf(who)).length).toBeGreaterThanOrEqual(rows);
    return res;
  }

  const rowsOf = (who: Person) => prisma.swipeFlash.findMany({ where: { ownerId: who.id } });

  /** A publish that must change nothing: no new row, no new file. */
  async function expectRefused(who: Person, status: number, file?: Buffer) {
    const before = await flashFiles();
    const res = await publish(who, { file: file ?? (await jpeg(1)) });
    expect([res.status, res.body.detail]).toEqual([status, res.body.detail]);
    expect(await rowsOf(who)).toHaveLength(0);
    expect(await flashFiles()).toEqual(before);
    return res;
  }

  /** The switch is set in the table and the cache dropped: the admin route has a limit per minute. */
  async function setStage(feature: string, stage: string) {
    await prisma.swipeSocialSwitch.upsert({
      where: { feature: feature as 'FLASH' },
      create: { feature: feature as 'FLASH', stage: stage as 'OFF' },
      update: { stage: stage as 'OFF' },
    });
    (app.get(SwipeSocialService) as unknown as { invalidate(): void }).invalidate();
  }

  /** The switch rows as the run found them: nobody else's are deleted. */
  async function restoreSwitches() {
    await prisma.swipeSocialSwitch.deleteMany({ where: { feature: { in: ['FLASH', 'NOW'] } } });
    if (switchesBefore.length > 0) {
      await prisma.swipeSocialSwitch.createMany({ data: switchesBefore });
    }
    (app.get(SwipeSocialService) as unknown as { invalidate(): void }).invalidate();
  }

  /** The same through the admin route, for the one test that is about the route. */
  async function setStageThroughRoute(feature: string, stage: string) {
    const res = await request(server())
      .put('/v1/admin/swipe/social/switch')
      .set(admin.auth)
      .send({ feature, stage });
    expect([res.status, res.body.detail]).toEqual([200, undefined]);
  }

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(SOCIAL_READY)
      .useValue({ flash: true, now: false })
      .overrideProvider(FLASH_LIMITS)
      .useValue({ ...DEFAULT_FLASH_LIMITS })
      .compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({ bufferLogs: true });
    configureApp(app);
    await app.init();
    // An app instance with READY.flash false to verify the compile-time backstop.
    const shipped = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(SOCIAL_READY)
      .useValue({ flash: false, now: false })
      .compile();
    off = shipped.createNestApplication<NestExpressApplication>({ bufferLogs: true });
    configureApp(off);
    await off.init();

    prisma = app.get(PrismaService);
    storage = app.get(FlashStorage);
    switchesBefore = (await prisma.swipeSocialSwitch.findMany()).map(({ feature, stage }) => ({
      feature,
      stage,
    }));
    await setStage('FLASH', 'OFF');
    limits = app.get<typeof limits>(FLASH_LIMITS);
    arrange();
    admin = await member({ role: Role.ADMIN });
  });

  afterEach(async () => {
    Object.assign(limits, DEFAULT_FLASH_LIMITS);
    vi.restoreAllMocks();
    arrange();
    await setStage('FLASH', 'OFF');
  });

  afterAll(async () => {
    if (prisma) {
      const users = await prisma.user.findMany({
        where: { email: { endsWith: `${tag}@neoqlick.test` } },
        select: { id: true },
      });
      const flashes = await prisma.swipeFlash.findMany({
        where: { ownerId: { in: users.map((user) => user.id) } },
        select: { storageKey: true },
      });
      for (const flash of flashes) await storage.remove(flash.storageKey);
      await restoreSwitches();
      await prisma.activityLog.deleteMany({ where: { actorId: admin.id } });
      await prisma.user.deleteMany({ where: { id: { in: users.map((user) => user.id) } } });
    }
    await app?.close();
    await off?.close();
  });

  describe('while the feature is off', () => {
    it('answers 404 to everybody, administrators included, and 401 to nobody signed in', async () => {
      const ana = await member();
      const file = await jpeg(2);
      expect((await publish(ana, { file })).status).toBe(404);
      expect((await publish(admin, { file })).status).toBe(404);
      expect((await publish(undefined, { file })).status).toBe(401);
      expect(await rowsOf(ana)).toHaveLength(0);
    });

    it('answers 404 when READY.flash is false, even with a row that says EVERYONE', async () => {
      const ana = await member();
      await prisma.swipeSocialSwitch.upsert({
        where: { feature: 'FLASH' },
        create: { feature: 'FLASH', stage: 'EVERYONE' },
        update: { stage: 'EVERYONE' },
      });
      const res = await publish(ana, { file: await jpeg(3) }, off);
      expect(res.status).toBe(404);
      await restoreSwitches();
    });

    it('answers 404 to a member at TEAM, and publishes for the team', async () => {
      await setStageThroughRoute('FLASH', 'TEAM');
      const ana = await member();
      expect((await publish(ana, { file: await jpeg(4) })).status).toBe(404);
      expect((await publish(admin, { file: await jpeg(4) })).status).toBe(201);
    });
  });

  describe('publishing', () => {
    it('stores a WebP with no metadata, at most 1600 px, with the watermark, and answers MyFlash', async () => {
      await setStage('FLASH', 'EVERYONE');
      const ana = await member();
      const before = await flashFiles();
      const res = await publish(ana, { file: await jpeg(5, 2400) });
      expect([res.status, res.body.detail]).toEqual([201, undefined]);
      expect(res.body).toEqual({
        id: expect.any(String),
        ref: expect.stringMatching(/^F[A-HJ-NP-Z2-9]{9}$/),
        status: 'LIVE',
        viewMode: 'WINDOW',
        audience: 'DECK',
        expiresAt: expect.any(String),
      });
      const [row] = await rowsOf(ana);
      expect(row).toMatchObject({
        ref: res.body.ref,
        status: 'LIVE',
        viewMode: 'WINDOW',
        audience: 'DECK',
        watermarked: true,
        viewCount: 0,
        reviewedAt: null,
      });
      expect(row?.hash).toMatch(/^[0-9a-f]{16}$/);
      expect(row!.expiresAt.getTime() - row!.createdAt.getTime()).toBe(24 * HOUR);
      const after = await flashFiles();
      expect([...after].filter((key) => !before.has(key))).toEqual([row!.storageKey]);
      const bytes = (await storage.readAll(row!.storageKey!))!;
      const meta = await sharp(bytes).metadata();
      expect([meta.format, meta.exif, meta.width, meta.height]).toEqual([
        'webp',
        undefined,
        1600,
        1600,
      ]);
      expect(bytes.includes(Buffer.from('secret-camera'))).toBe(false);
      const mode = (await stat(storage.path(row!.storageKey!))).mode & 0o777;
      // Windows has no file modes.
      expect(process.platform === 'win32' ? 0o600 : mode).toBe(0o600);
    });

    it('burns the watermark into the bottom right corner and nowhere else', async () => {
      await setStage('FLASH', 'EVERYONE');
      const ana = await member();
      const flat = await sharp({
        create: { width: 800, height: 800, channels: 3, background: { r: 90, g: 90, b: 90 } },
      })
        .jpeg()
        .toBuffer();
      const res = await publish(ana, { file: flat });
      expect(res.status).toBe(201);
      const [row] = await rowsOf(ana);
      const stored = await sharp((await storage.readAll(row!.storageKey!))!)
        .raw()
        .toBuffer({ resolveWithObject: true });
      const plain = await sharp((await processImage(flat))!.data)
        .raw()
        .toBuffer({ resolveWithObject: true });
      const { width, channels } = stored.info;
      const region = (x0: number, y0: number, x1: number, y1: number) => {
        let sum = 0;
        let count = 0;
        for (let y = y0; y < y1; y += 1) {
          for (let x = x0; x < x1; x += 1) {
            sum += Math.abs(
              (stored.data[(y * width + x) * channels] ?? 0) -
                (plain.data[(y * width + x) * channels] ?? 0),
            );
            count += 1;
          }
        }
        return sum / count;
      };
      expect(region(0, 0, 400, 400)).toBeLessThan(1);
      expect(region(400, 700, 800, 800)).toBeGreaterThan(5);
    });

    it('takes ONCE and MATCHES as chosen', async () => {
      await setStage('FLASH', 'EVERYONE');
      const ana = await member();
      const res = await publish(ana, {
        file: await jpeg(6),
        fields: { consent: 'true', ackScreenshots: 'true', viewMode: 'ONCE', audience: 'MATCHES' },
      });
      expect(res.body).toMatchObject({ viewMode: 'ONCE', audience: 'MATCHES' });
    });

    it('answers 400 without the ticks or the choices, or with no image, and keeps nothing', async () => {
      await setStage('FLASH', 'EVERYONE');
      const ana = await member();
      const file = await jpeg(7);
      const base = {
        consent: 'true',
        ackScreenshots: 'true',
        viewMode: 'WINDOW',
        audience: 'DECK',
      };
      const before = await flashFiles();
      const bea = await member();
      const statuses = [
        (await publish(ana, { file, fields: { ...base, consent: 'false' } })).status,
        (await publish(ana, { file, fields: { ...base, ackScreenshots: '' } })).status,
        (await publish(ana, { file, fields: { consent: 'true', viewMode: 'WINDOW' } })).status,
        (await publish(bea, { file, fields: { ...base, audience: 'EVERYONE' } })).status,
        (await publish(bea, { fields: base })).status,
        (await publish(bea, { file: Buffer.from('not an image at all') })).status,
      ];
      expect(statuses).toEqual([400, 400, 400, 400, 400, 400]);
      expect([...(await rowsOf(ana)), ...(await rowsOf(bea))]).toHaveLength(0);
      expect(await flashFiles()).toEqual(before);
    });
  });

  describe('who may publish', () => {
    it('refuses with the status of each case and leaves nothing behind', async () => {
      await setStage('FLASH', 'EVERYONE');
      expect((await expectRefused(await member({ entered: false }), 409)).status).toBe(409);
      await expectRefused(await member({ suspended: true }), 403);
      const noNickname = await expectRefused(await member({ nickname: false }), 409);
      expect(noNickname.body.code).toBe('ACCOUNT_INCOMPLETE');
      await expectRefused(await member({ active: false }), 403);
    });

    it('publishes with no verification and no photo at all, whatever the photos are', async () => {
      await setStage('FLASH', 'EVERYONE');
      const unverified = await member({ verified: false, photo: 'NONE' });
      const options = [
        { verified: false },
        { photo: 'NONE' as const },
        { photo: 'ALBUM' as const },
        { photo: 'PENDING' as const },
      ];
      let seed = 70;
      const people = [unverified];
      for (const o of options) people.push(await member(o));
      for (const who of people) {
        seed += 1;
        const res = await publish(who, { file: await jpeg(seed) });
        expect([res.status, res.body.detail]).toEqual([201, undefined]);
        expect(await rowsOf(who)).toHaveLength(1);
      }
      // The other half: the Flash of a person with no badge and no photo is on the viewers' circles.
      const published = (await rowsOf(unverified))[0]!;
      const viewer = await member();
      const res = await request(server()).get('/v1/swipe/flashes').set(viewer.auth);
      const items = res.body.items as { id: string; verified: boolean }[];
      expect(items.find((item) => item.id === published.id)).toMatchObject({ verified: false });
    });

    it('refuses while a MINOR report is open, in a generic words, and lets go after 24 hours', async () => {
      await setStage('FLASH', 'EVERYONE');
      const reporter = await member();
      const report = (reported: Person, reason: 'MINOR' | 'SPAM', age: number, status = 'OPEN') =>
        prisma.swipeReport.create({
          data: {
            reporterId: reporter.id,
            reportedId: reported.id,
            reason,
            status: status as 'OPEN',
            createdAt: new Date(Date.now() - age),
          },
        });
      const fresh = await member();
      await report(fresh, 'MINOR', HOUR);
      const refused = await expectRefused(fresh, 403);
      expect(refused.body.detail).toBe('Publishing is not available');
      expect(JSON.stringify(refused.body).toLowerCase()).not.toContain('report');
      const old = await member();
      await report(old, 'MINOR', 25 * HOUR);
      const dismissed = await member();
      await report(dismissed, 'MINOR', HOUR, 'DISMISSED');
      const other = await member();
      await report(other, 'SPAM', HOUR);
      for (const who of [old, dismissed, other]) {
        expect((await publish(who, { file: await jpeg(8) })).status).toBe(201);
      }
    });
  });

  describe('the image checks', () => {
    it('refuse a blocked hash and the own photos hidden or rejected, all with one answer; the rest is the shared refused-image rule', async () => {
      await setStage('FLASH', 'EVERYONE');
      const file = await jpeg(9);
      const { hash } = (await processImage(file))!;
      const answers: unknown[] = [];
      try {
        const blocked = await member();
        await prisma.swipeBlockedHash.create({ data: { hash, reason: 'ILLEGAL' } });
        answers.push((await expectRefused(blocked, 400, file)).body.detail);
        await prisma.swipeBlockedHash.delete({ where: { hash } });

        // Somebody else's hidden, held or removed Flash with no case refuses nobody.
        const owner = await member();
        for (const status of ['HIDDEN', 'HELD', 'REMOVED'] as const) {
          await prisma.swipeFlash.create({
            data: {
              ref: `FX${randomUUID().replaceAll('-', '').slice(0, 8).toUpperCase()}`,
              ownerId: owner.id,
              width: 1,
              height: 1,
              hash,
              viewMode: 'WINDOW',
              audience: 'DECK',
              status,
              hiddenCause: 'REPORT',
              createdAt: new Date(Date.now() - 2 * HOUR),
              expiresAt: new Date(Date.now() + HOUR),
            },
          });
          expect((await publish(await member(), { file })).status).toBe(201);
        }
        await prisma.swipeFlash.deleteMany({ where: { ref: { startsWith: 'FX' } } });

        const ownPhoto = async (status: 'PENDING' | 'HIDDEN' | 'REJECTED') => {
          const who = await member({ photo: 'NONE' });
          await prisma.swipePhoto.create({
            data: {
              ref: `Q${randomUUID().replaceAll('-', '').slice(0, 7).toUpperCase()}`,
              ownerId: who.id,
              storageKey: `${randomUUID()}.webp`,
              width: 1,
              height: 1,
              hash,
              status,
            },
          });
          return who;
        };
        // Nothing was told about a photo nobody looked at: accepted.
        expect((await publish(await ownPhoto('PENDING'), { file })).status).toBe(201);
        for (const status of ['HIDDEN', 'REJECTED'] as const) {
          answers.push((await expectRefused(await ownPhoto(status), 400, file)).body.detail);
        }
      } finally {
        await prisma.swipeBlockedHash.deleteMany({ where: { hash } });
        await prisma.swipeFlash.deleteMany({ where: { ref: { startsWith: 'FX' } } });
      }
      expect(answers).toHaveLength(3);
      expect(new Set(answers).size).toBe(1);
    });

    it('lets an image through when it matches the own LIVE photo or a Flash that is LIVE or expired', async () => {
      await setStage('FLASH', 'EVERYONE');
      const file = await jpeg(10);
      const { hash } = (await processImage(file))!;
      const who = await member({ photo: 'NONE' });
      await prisma.swipePhoto.create({
        data: {
          ref: `K${counter}${tag}`.slice(0, 8).toUpperCase(),
          ownerId: who.id,
          storageKey: `${randomUUID()}.webp`,
          width: 1,
          height: 1,
          hash,
          status: 'LIVE',
        },
      });
      expect((await publish(who, { file })).status).toBe(201);
      const other = await member();
      expect((await publish(other, { file })).status).toBe(201);
    });

    it('does not refuse an image whose Flash is EXPIRED or LIVE', async () => {
      await setStage('FLASH', 'EVERYONE');
      const file = await jpeg(37);
      const { hash } = (await processImage(file))!;
      const owner = await member();
      const rows = ['EXPIRED', 'LIVE'].map((status) => ({
        ref: `FE${randomUUID().replaceAll('-', '').slice(0, 8).toUpperCase()}`,
        ownerId: owner.id,
        width: 1,
        height: 1,
        hash,
        viewMode: 'WINDOW' as const,
        audience: 'DECK' as const,
        status: status as 'EXPIRED' | 'LIVE',
        expiresAt: new Date(Date.now() + HOUR),
      }));
      await prisma.swipeFlash.createMany({ data: rows });
      expect((await publish(await member(), { file })).status).toBe(201);
    });
  });

  describe('the limits', () => {
    it('allows 3 live Flashes, refusing the 4th with 409', async () => {
      await setStage('FLASH', 'EVERYONE');
      const ana = await member();
      for (let i = 0; i < 3; i += 1) {
        expect((await publish(ana, { file: await jpeg(11) })).status).toBe(201);
      }
      const before = await flashFiles();
      const res = await publish(ana, { file: await jpeg(11) });
      expect(res.status).toBe(409);
      expect(await rowsOf(ana)).toHaveLength(3);
      expect(await flashFiles()).toEqual(before);
    });

    it('counts a Flash that has ended no more as live, but still toward the 5 a day', async () => {
      await setStage('FLASH', 'EVERYONE');
      const ana = await member();
      const old = (hours: number, status: 'LIVE' | 'EXPIRED') => ({
        ref: `FY${randomUUID().replaceAll('-', '').slice(0, 8).toUpperCase()}`,
        ownerId: ana.id,
        width: 1,
        height: 1,
        hash: FAR_HASH,
        viewMode: 'WINDOW' as const,
        audience: 'DECK' as const,
        status,
        createdAt: new Date(Date.now() - hours * HOUR),
        expiresAt: new Date(Date.now() + (24 - hours) * HOUR),
      });
      // Three that lapsed (LIVE but past their time) and one 25 hours old do not count as live.
      await prisma.swipeFlash.createMany({
        data: [
          { ...old(23, 'LIVE'), expiresAt: new Date(Date.now() - HOUR) },
          { ...old(22, 'LIVE'), expiresAt: new Date(Date.now() - HOUR) },
          { ...old(30, 'EXPIRED') },
          { ...old(5, 'EXPIRED') },
        ],
      });
      expect((await publish(ana, { file: await jpeg(12) })).status).toBe(201);
      // Now 3 rows in the day plus this one is 4; one more fits, the next is the 6th.
      expect((await publish(ana, { file: await jpeg(12) })).status).toBe(201);
      const res = await publish(ana, { file: await jpeg(12) });
      expect(res.status).toBe(429);
      expect(res.body.detail).toMatch(/today/);
    });

    it('answers 429 when the server has as many live Flashes as it takes', async () => {
      await setStage('FLASH', 'EVERYONE');
      const ana = await member();
      const live = await prisma.swipeFlash.count({
        where: { status: 'LIVE', expiresAt: { gt: new Date() } },
      });
      limits.serverCap = live;
      const before = await flashFiles();
      const res = await publish(ana, { file: await jpeg(13) });
      expect(res.status).toBe(429);
      expect(res.body.detail).toMatch(/busy/);
      expect(await flashFiles()).toEqual(before);
    });

    it('holds under 5 publishes at the same time: 3 pass, 2 do not, 3 files remain', async () => {
      await setStage('FLASH', 'EVERYONE');
      for (let round = 0; round < 3; round += 1) {
        const ana = await member();
        const before = await flashFiles();
        const file = await jpeg(14 + round);
        const results = await Promise.all(Array.from({ length: 5 }, () => publish(ana, { file })));
        const statuses = results.map((res) => res.status).toSorted();
        expect(statuses).toEqual([201, 201, 201, 409, 409]);
        const rows = await rowsOf(ana);
        expect(rows).toHaveLength(3);
        const added = [...(await flashFiles())].filter((key) => !before.has(key)).toSorted();
        expect(added).toEqual(rows.map((row) => row.storageKey!).toSorted());
      }
    });

    it('holds the 5 a day under simultaneous publishes', async () => {
      await setStage('FLASH', 'EVERYONE');
      const ana = await member();
      limits.live = 100;
      await prisma.swipeFlash.createMany({
        data: Array.from({ length: 3 }, (_, i) => ({
          ref: `FZ${randomUUID().replaceAll('-', '').slice(0, 8).toUpperCase()}`,
          ownerId: ana.id,
          width: 1,
          height: 1,
          hash: FAR_HASH,
          viewMode: 'WINDOW' as const,
          audience: 'DECK' as const,
          status: 'EXPIRED' as const,
          createdAt: new Date(Date.now() - (i + 1) * HOUR),
          expiresAt: new Date(Date.now() - HOUR),
        })),
      });
      const before = await flashFiles();
      const file = await jpeg(20);
      const results = await Promise.all(Array.from({ length: 4 }, () => publish(ana, { file })));
      expect(results.map((res) => res.status).toSorted()).toEqual([201, 201, 429, 429]);
      expect(await prisma.swipeFlash.count({ where: { ownerId: ana.id } })).toBe(5);
      expect([...(await flashFiles())].filter((key) => !before.has(key))).toHaveLength(2);
    });
  });

  describe('no review queue pause', () => {
    it('lets everybody publish at every stage while an unreviewed Flash is 13 hours old', async () => {
      await clean();
      try {
        await stale(13);
        let seed = 20;
        for (const stage of ['EVERYONE', 'INVITED', 'TEAM']) {
          await setStage('FLASH', stage);
          const ana = stage === 'TEAM' ? admin : await member();
          await prisma.swipeSocialInvite.create({ data: { userId: ana.id, feature: 'FLASH' } });
          seed += 1;
          const res = await publish(ana, { file: await jpeg(seed) });
          expect([res.status, res.body.code]).toEqual([201, undefined]);
        }
      } finally {
        await clean();
      }
    });
  });

  describe('the disk and failures', () => {
    it('answers 507 when the disk is under the floor, with nothing kept', async () => {
      await setStage('FLASH', 'EVERYONE');
      vi.spyOn(app.get(AppConfigService), 'disk', 'get').mockReturnValue({
        lowBytes: Number.MAX_SAFE_INTEGER,
        minBytes: Number.MAX_SAFE_INTEGER,
      });
      const res = await expectRefused(await member(), 507);
      expect(res.body.detail).toMatch(/paused/);
    });

    it('leaves no file when the insert fails after the file was written', async () => {
      await setStage('FLASH', 'EVERYONE');
      const ana = await member();
      const before = await flashFiles();
      vi.spyOn(app.get(SwipeFlashRepository), 'createWithinLimits').mockRejectedValueOnce(
        new Error('database down'),
      );
      const res = await publish(ana, { file: await jpeg(23) });
      expect(res.status).toBe(500);
      expect(await rowsOf(ana)).toHaveLength(0);
      expect(await flashFiles()).toEqual(before);
    });
  });

  describe('the account', () => {
    it('exports the Flashes with nothing about who opened them, and deletes them with the account', async () => {
      await setStage('FLASH', 'EVERYONE');
      const ana = await member({ password: 'flash-password-1' });
      const res = await publish(ana, { file: await jpeg(24) });
      expect(res.status).toBe(201);
      await prisma.swipeFlash.update({ where: { ref: res.body.ref }, data: { viewCount: 7 } });
      await prisma.swipeFlash.create({
        data: {
          ref: `FE${randomUUID().replaceAll('-', '').slice(0, 8).toUpperCase()}`,
          ownerId: ana.id,
          width: 1,
          height: 1,
          hash: '1111111111111111',
          viewMode: 'ONCE',
          audience: 'MATCHES',
          status: 'EXPIRED',
          endReason: 'TIME',
          viewCount: 4,
          createdAt: new Date(Date.now() - 30 * HOUR),
          expiresAt: new Date(Date.now() - 6 * HOUR),
          endedAt: new Date(Date.now() - 6 * HOUR),
        },
      });
      const exported = await request(server()).get('/v1/auth/me/export').set(ana.auth).expect(200);
      const flashes = exported.body.swipe.flashes as Record<string, unknown>[];
      expect(flashes).toHaveLength(2);
      expect(flashes.find((flash) => flash.ref === res.body.ref)).toMatchObject({ status: 'LIVE' });
      expect(flashes.find((flash) => flash.ref !== res.body.ref)).toMatchObject({
        status: 'EXPIRED',
        endReason: 'TIME',
      });
      for (const flash of flashes) {
        expect(Object.keys(flash).toSorted()).toEqual([
          'audience',
          'createdAt',
          'endReason',
          'endedAt',
          'expiresAt',
          'ref',
          'status',
          'viewMode',
        ]);
      }
      expect(JSON.stringify(exported.body)).not.toContain('storageKey');
      expect(JSON.stringify(exported.body)).not.toContain('hash');
      const key = (await rowsOf(ana)).find((row) => row.ref === res.body.ref)!.storageKey!;
      const gone = await request(server())
        .delete('/v1/auth/me')
        .set(ana.auth)
        .send({ password: 'flash-password-1' });
      expect(gone.status).toBe(204);
      expect(await prisma.swipeFlash.count({ where: { ownerId: ana.id } })).toBe(0);
      await storage.remove(key);
    });

    it('leaves the reports as they were: a photo report, a chat report and a takedown', async () => {
      const reporter = await member();
      const reported = await member();
      const photo = await prisma.swipePhoto.findFirstOrThrow({ where: { ownerId: reported.id } });
      const [a, b] = [reporter.id, reported.id].toSorted();
      const match = await prisma.swipeMatch.create({ data: { userAId: a!, userBId: b! } });
      const photoReport = await request(server())
        .post('/v1/swipe/reports')
        .set(reporter.auth)
        .send({ photoId: photo.id, reason: 'SPAM' });
      const chatReport = await request(server())
        .post('/v1/swipe/reports')
        .set(reporter.auth)
        .send({ matchId: match.id, reason: 'HARASSMENT', details: 'rude' });
      const takedown = await request(server())
        .post('/v1/swipe/takedown')
        .send({
          email: `victim-${tag}@example.com`,
          photoRef: photo.ref,
          reason: 'OTHER',
          details: 'It is me, take it down please',
        });
      expect([photoReport.status, chatReport.status, takedown.status]).toEqual([204, 204, 200]);
      const reports = await prisma.swipeReport.findMany({ where: { reporterId: reporter.id } });
      expect(reports).toHaveLength(2);
      for (const report of reports) expect(report).toMatchObject({ about: 'OTHER', flashId: null });
      expect(new Set(reports.map((report) => report.photoId))).toEqual(new Set([null, photo.id]));
      expect(
        await prisma.swipeTakedown.findFirstOrThrow({ where: { photoId: photo.id } }),
      ).toMatchObject({
        flashId: null,
      });
    });
  });
  describe('what changes while a publish is under way', () => {
    it('refuses, and keeps no file, when the person is suspended in the meantime', async () => {
      const ana = await member();
      const res = await refusedAfter(ana, 403, () =>
        prisma.swipeProfile.update({
          where: { userId: ana.id },
          data: { suspendedAt: new Date(), suspensionReason: 'test' },
        }),
      );
      expect(res.body.detail).toBe('Your account is suspended');
    });

    it('refuses when a shared suspension lands in the meantime', async () => {
      const ana = await member();
      const res = await refusedAfter(ana, 403, () =>
        prisma.adultSuspension.create({
          data: { userId: ana.id, category: 'MINOR', sourceApp: 'SWIPE', reason: 'test' },
        }),
      );
      expect(res.body.detail).toBe('Your account is suspended');
    });

    it('publishes all the same when the only photo is removed or moved in the meantime: no photo is asked', async () => {
      await setStage('FLASH', 'EVERYONE');
      const ana = await member();
      beforeInsert(() =>
        prisma.swipePhoto.updateMany({ where: { ownerId: ana.id }, data: { status: 'REJECTED' } }),
      );
      expect((await publish(ana, { file: await jpeg(61) })).status).toBe(201);
      const bea = await member();
      beforeInsert(() =>
        prisma.swipePhoto.updateMany({ where: { ownerId: bea.id }, data: { inAlbum: true } }),
      );
      expect((await publish(bea, { file: await jpeg(62) })).status).toBe(201);
    });

    it('refuses with the generic answer when a MINOR report lands in the meantime', async () => {
      const ana = await member();
      const other = await member();
      const res = await refusedAfter(ana, 403, () =>
        prisma.swipeReport.create({
          data: { reporterId: other.id, reportedId: ana.id, reason: 'MINOR' },
        }),
      );
      expect(res.body.detail).toBe('Publishing is not available');
    });

    it('refuses when the terms changed, the profile went, the account was switched off or the nickname went; not when the badge is withdrawn', async () => {
      const terms = await member();
      const noProfile = await member();
      const inactive = await member();
      const nickname = await member();
      const answers = [
        await refusedAfter(terms, 409, () =>
          prisma.swipeProfile.update({
            where: { userId: terms.id },
            data: { termsVersion: 'old' },
          }),
        ),
        await refusedAfter(noProfile, 409, () =>
          prisma.swipeProfile.delete({ where: { userId: noProfile.id } }),
        ),
        await refusedAfter(inactive, 403, () =>
          prisma.user.update({ where: { id: inactive.id }, data: { isActive: false } }),
        ),
        await refusedAfter(nickname, 409, () =>
          prisma.swipeProfile.update({ where: { userId: nickname.id }, data: { nickname: null } }),
        ),
      ];
      expect(answers.map((res) => res.status)).toEqual([409, 409, 403, 409]);
      expect(answers[3]!.body.code).toBe('ACCOUNT_INCOMPLETE');
      // The badge is no rule: withdrawn in the meantime, the Flash is published.
      await setStage('FLASH', 'EVERYONE');
      const badge = await member();
      beforeInsert(() =>
        prisma.adultVerification.update({ where: { userId: badge.id }, data: { status: 'NONE' } }),
      );
      expect((await publish(badge, { file: await jpeg(63) })).status).toBe(201);
    });

    it('refuses cleanly when the account is deleted in the meantime', async () => {
      const ana = await member();
      const res = await refusedAfter(ana, 403, () => prisma.user.delete({ where: { id: ana.id } }));
      expect(res.body.detail).toBe('Publishing is not available');
    });

    it('counts the limits again inside the lock: the author, the day and the server', async () => {
      const filled = await member();
      const live = await refusedAfterKeepingRows(filled, 409, () => insert(filled, 3, 'LIVE'));
      expect(live.body.detail).toMatch(/most Flashes/);
      const busy = await member();
      const res = await refusedAfter(busy, 429, async () => {
        limits.serverCap = await prisma.swipeFlash.count({
          where: { status: 'LIVE', expiresAt: { gt: new Date() } },
        });
      });
      expect(res.body.detail).toMatch(/busy/);
      limits.serverCap = DEFAULT_FLASH_LIMITS.serverCap;
      const tired = await member();
      const day = await refusedAfterKeepingRows(tired, 429, () => insert(tired, 5, 'EXPIRED'));
      expect(day.body.detail).toMatch(/today/);
    });

    it('does not wait on an account deletion in the opposite order: a clean refusal, no deadlock', async () => {
      await setStage('FLASH', 'EVERYONE');
      const ana = await member();
      const before = await flashFiles();
      // The deletion's order: the account row, then the profile, then the delete itself.
      const deletion = prisma.$transaction(
        async (tx) => {
          await tx.$queryRaw`SELECT id FROM users WHERE id = ${ana.id}::uuid FOR UPDATE`;
          await new Promise((resolve) => setTimeout(resolve, 2000));
          await tx.$queryRaw`SELECT 1 FROM swipe_profiles WHERE user_id = ${ana.id}::uuid FOR UPDATE`;
          await tx.user.delete({ where: { id: ana.id } });
        },
        { timeout: 20_000 },
      );
      await new Promise((resolve) => setTimeout(resolve, 300));
      const published = publish(ana, { file: await jpeg(32) });
      const [deleted, res] = await Promise.all([deletion.then(() => 'done'), published]);
      expect(deleted).toBe('done');
      expect([res.status, res.body.detail]).toEqual([403, 'Publishing is not available']);
      expect(await prisma.swipeFlash.count({ where: { ownerId: ana.id } })).toBe(0);
      expect(await flashFiles()).toEqual(before);
    }, 30_000);
  });

  describe('what else the checks must catch', () => {
    it('refuses a shared suspension, but not one that was lifted or has ended', async () => {
      await setStage('FLASH', 'EVERYONE');
      const active = await member();
      await prisma.adultSuspension.create({
        data: { userId: active.id, category: 'MINOR', sourceApp: 'SWIPE', reason: 'test' },
      });
      await expectRefused(active, 403);
      const lifted = await member();
      await prisma.adultSuspension.create({
        data: {
          userId: lifted.id,
          category: 'MINOR',
          sourceApp: 'SWIPE',
          reason: 'test',
          liftedAt: new Date(),
        },
      });
      const ended = await member();
      await prisma.adultSuspension.create({
        data: {
          userId: ended.id,
          category: 'MINOR',
          sourceApp: 'SWIPE',
          reason: 'test',
          until: new Date(Date.now() - HOUR),
        },
      });
      for (const who of [lifted, ended]) {
        expect((await publish(who, { file: await jpeg(33) })).status).toBe(201);
      }
    });

    it('answers 409 to someone who entered with older terms', async () => {
      await setStage('FLASH', 'EVERYONE');
      const ana = await member();
      await prisma.swipeProfile.update({
        where: { userId: ana.id },
        data: { termsVersion: 'old' },
      });
      const res = await expectRefused(ana, 409);
      expect(res.body.detail).toMatch(/rules/);
    });

    it('takes an image for a removed one when it is within 6 bits, not at 7', async () => {
      await setStage('FLASH', 'EVERYONE');
      const file = await jpeg(34);
      const { hash } = (await processImage(file))!;
      const flipped = (bits: number) =>
        (BigInt(`0x${hash}`) ^ ((1n << BigInt(bits)) - 1n)).toString(16).padStart(16, '0');
      try {
        await prisma.swipeBlockedHash.create({ data: { hash: flipped(6), reason: 'ILLEGAL' } });
        await expectRefused(await member(), 400, file);
        await prisma.swipeBlockedHash.deleteMany({ where: { hash: flipped(6) } });
        await prisma.swipeBlockedHash.create({ data: { hash: flipped(7), reason: 'ILLEGAL' } });
        expect((await publish(await member(), { file })).status).toBe(201);
      } finally {
        await prisma.swipeBlockedHash.deleteMany({
          where: { hash: { in: [flipped(6), flipped(7)] } },
        });
      }
    });

    it('does not count lapsed Flashes toward the server cap', async () => {
      await setStage('FLASH', 'EVERYONE');
      const owner = await member();
      const live = await prisma.swipeFlash.count({
        where: { status: 'LIVE', expiresAt: { gt: new Date() } },
      });
      await prisma.swipeFlash.createMany({
        data: Array.from({ length: 4 }, () => ({
          ref: `FL${randomUUID().replaceAll('-', '').slice(0, 8).toUpperCase()}`,
          ownerId: owner.id,
          width: 1,
          height: 1,
          hash: FAR_HASH,
          viewMode: 'WINDOW' as const,
          audience: 'DECK' as const,
          status: 'LIVE' as const,
          createdAt: new Date(Date.now() - 30 * HOUR),
          expiresAt: new Date(Date.now() - 6 * HOUR),
        })),
      });
      limits.serverCap = live + 1;
      expect((await publish(await member(), { file: await jpeg(35) })).status).toBe(201);
      expect((await publish(await member(), { file: await jpeg(35) })).status).toBe(429);
    });

    it('limits the route to 5 a minute for each member', async () => {
      await setStage('FLASH', 'EVERYONE');
      const ana = await member({ entered: false });
      const statuses: number[] = [];
      for (let i = 0; i < 6; i += 1)
        statuses.push((await publish(ana, { file: await jpeg(36) })).status);
      expect(statuses).toEqual([409, 409, 409, 409, 409, 429]);
      expect(
        (await publish(await member({ entered: false }), { file: await jpeg(36) })).status,
      ).toBe(409);
    });

    it('exports the status the author is told and only what is still listed, as `mine` does', async () => {
      const ana = await member();
      const row = (status: 'LIVE' | 'HIDDEN' | 'REMOVED' | 'EXPIRED' | 'HELD', extra = {}) => ({
        ref: `FV${randomUUID().replaceAll('-', '').slice(0, 8).toUpperCase()}`,
        ownerId: ana.id,
        width: 1,
        height: 1,
        hash: FAR_HASH,
        viewMode: 'WINDOW' as const,
        audience: 'DECK' as const,
        status,
        createdAt: new Date(Date.now() - 2 * HOUR),
        expiresAt: new Date(Date.now() + 20 * HOUR),
        ...extra,
      });
      const old = new Date(Date.now() - 31 * 24 * HOUR);
      const ended = { endedAt: new Date(), expiresAt: new Date(Date.now() - HOUR) };
      const cases: [ReturnType<typeof row>, string | null][] = [
        [row('LIVE'), 'LIVE'],
        [row('LIVE', { expiresAt: new Date(Date.now() - HOUR) }), 'EXPIRED'],
        [row('HIDDEN', { hiddenCause: 'REPORT' }), 'HIDDEN'],
        [row('REMOVED', ended), 'REMOVED'],
        [row('EXPIRED', ended), 'EXPIRED'],
        [row('HELD', { ...ended, hiddenCause: 'TEAM' }), 'HELD'],
        // A hold the author must not learn of: a case opened on it, or a suspension.
        [row('HELD', { ...ended, hiddenCause: null }), 'EXPIRED'],
        [row('HELD', { ...ended, hiddenCause: 'SUSPENSION' }), 'EXPIRED'],
        // Ended early: the end counts, not the time.
        [row('EXPIRED', { endedAt: new Date(), endReason: 'AUTHOR' as const }), 'EXPIRED'],
        // Not listed 30 days after the end, unless it is told as something else.
        [row('EXPIRED', { endedAt: old, expiresAt: old }), null],
        [row('HELD', { endedAt: old, expiresAt: old, hiddenCause: null }), null],
        [row('HELD', { endedAt: old, expiresAt: old, hiddenCause: 'REPORT' }), 'HELD'],
        [row('REMOVED', { endedAt: old, expiresAt: old }), null],
      ];
      await prisma.swipeFlash.createMany({ data: cases.map(([data]) => data) });
      const exported = await request(server()).get('/v1/auth/me/export').set(ana.auth).expect(200);
      const told = new Map(
        (exported.body.swipe.flashes as { ref: string; status: string }[]).map((flash) => [
          flash.ref,
          flash.status,
        ]),
      );
      expect(cases.map(([data]) => told.get(data.ref) ?? null)).toEqual(
        cases.map(([, want]) => want),
      );
      const listed = await request(server())
        .get('/v1/swipe/flashes/mine')
        .set(ana.auth)
        .expect(200);
      const same = new Map(
        (listed.body.items as { ref: string; status: string }[]).map((flash) => [
          flash.ref,
          flash.status,
        ]),
      );
      expect(cases.map(([data]) => same.get(data.ref) ?? null)).toEqual(
        cases.map(([, want]) => want),
      );
    });
  });
});

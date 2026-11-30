import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { stat } from 'node:fs/promises';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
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
import { processImage } from '../src/modules/swipe/swipe-image.js';
import { SWIPE_TERMS_VERSION } from '../src/modules/swipe/swipe.schemas.js';
import { FlashStorage } from '../src/modules/swipe/swipe.storage.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

const tag = randomUUID().slice(0, 8);
const HOUR = 60 * 60 * 1000;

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
        passwordHash: 'x',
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

  const stale = async (ageHours: number, reviewed = false) => {
    const owner = await member();
    return prisma.swipeFlash.create({
      data: {
        ref: `FQ${randomUUID().replaceAll('-', '').slice(0, 8).toUpperCase()}`,
        ownerId: owner.id,
        width: 1,
        height: 1,
        hash: '0000000000000000',
        viewMode: 'WINDOW',
        audience: 'DECK',
        status: 'LIVE',
        createdAt: new Date(Date.now() - ageHours * HOUR),
        expiresAt: new Date(Date.now() + (24 - ageHours) * HOUR),
        reviewedAt: reviewed ? new Date() : null,
      },
    });
  };
  const clean = () => prisma.swipeFlash.deleteMany({ where: { ref: { startsWith: 'FQ' } } });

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

  async function setStage(feature: string, stage: string) {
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
    // The app as shipped: the READY flag is false.
    const shipped = await Test.createTestingModule({ imports: [AppModule] }).compile();
    off = shipped.createNestApplication<NestExpressApplication>({ bufferLogs: true });
    configureApp(off);
    await off.init();

    prisma = app.get(PrismaService);
    storage = app.get(FlashStorage);
    limits = app.get<typeof limits>(FLASH_LIMITS);
    vi.spyOn(app.get(AppConfigService), 'socialLaunchOk', 'get').mockReturnValue(['flash']);
    admin = await member({ role: Role.ADMIN });
  });

  afterEach(async () => {
    Object.assign(limits, DEFAULT_FLASH_LIMITS);
    vi.restoreAllMocks();
    vi.spyOn(app.get(AppConfigService), 'socialLaunchOk', 'get').mockReturnValue(['flash']);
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
      await prisma.swipeSocialSwitch.deleteMany({});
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

    it('answers 404 in the app as shipped, even with a row that says EVERYONE', async () => {
      const ana = await member();
      await prisma.swipeSocialSwitch.upsert({
        where: { feature: 'FLASH' },
        create: { feature: 'FLASH', stage: 'EVERYONE' },
        update: { stage: 'EVERYONE' },
      });
      const res = await publish(ana, { file: await jpeg(3) }, off);
      expect(res.status).toBe(404);
      await prisma.swipeSocialSwitch.deleteMany({});
    });

    it('answers 404 to a member at TEAM, and publishes for the team', async () => {
      await setStage('FLASH', 'TEAM');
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
        views: null,
        reactions: null,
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
      // Burnt in, so it differs from the same image re-encoded without it.
      const plain = await processImage(await jpeg(5, 2400));
      expect(bytes.equals(plain!.data)).toBe(false);
      const mode = (await stat(storage.path(row!.storageKey!))).mode & 0o777;
      // Windows has no file modes.
      expect(process.platform === 'win32' ? 0o600 : mode).toBe(0o600);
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
      await expectRefused(await member({ verified: false }), 403);
      await expectRefused(await member({ nickname: false }), 403);
      await expectRefused(await member({ photo: 'NONE' }), 403);
      await expectRefused(await member({ photo: 'ALBUM' }), 403);
      await expectRefused(await member({ photo: 'PENDING' }), 403);
      await expectRefused(await member({ active: false }), 403);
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
    it('refuse a blocked hash, a Flash taken down, and the own photos pending, hidden or rejected, all with one answer', async () => {
      await setStage('FLASH', 'EVERYONE');
      const file = await jpeg(9);
      const { hash } = (await processImage(file))!;
      const answers: unknown[] = [];

      const blocked = await member();
      await prisma.swipeBlockedHash.create({ data: { hash, reason: 'ILLEGAL' } });
      answers.push((await expectRefused(blocked, 400, file)).body.detail);
      await prisma.swipeBlockedHash.delete({ where: { hash } });

      const owner = await member();
      for (const status of ['HIDDEN', 'HELD', 'REMOVED'] as const) {
        const taken = await prisma.swipeFlash.create({
          data: {
            ref: `FX${randomUUID().replaceAll('-', '').slice(0, 8).toUpperCase()}`,
            ownerId: owner.id,
            storageKey: `${randomUUID()}.webp`,
            width: 1,
            height: 1,
            hash,
            viewMode: 'WINDOW',
            audience: 'DECK',
            status,
            createdAt: new Date(Date.now() - 2 * HOUR),
            expiresAt: new Date(Date.now() + HOUR),
          },
        });
        const who = await member();
        answers.push((await expectRefused(who, 400, file)).body.detail);
        await prisma.swipeFlash.delete({ where: { id: taken.id } });
      }

      for (const status of ['PENDING', 'HIDDEN', 'REJECTED'] as const) {
        const who = await member({ photo: 'NONE' });
        await prisma.swipePhoto.create({
          data: {
            ref: `Q${status}${counter}`.slice(0, 8),
            ownerId: who.id,
            storageKey: `${randomUUID()}.webp`,
            width: 1,
            height: 1,
            hash,
            status,
          },
        });
        await prisma.swipePhoto.create({
          data: {
            ref: `L${counter}${tag}`.slice(0, 8).toUpperCase(),
            ownerId: who.id,
            storageKey: `${randomUUID()}.webp`,
            width: 1,
            height: 1,
            hash: 'f0f0f0f00f0f0f0f',
            status: 'LIVE',
          },
        });
        answers.push((await expectRefused(who, 400, file)).body.detail);
      }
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
        hash: '0000000000000000',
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
          hash: '0000000000000000',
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

  describe('the review queue pause (O5)', () => {
    it('answers 503 FLASH_PAUSED at EVERYONE and INVITED while the oldest unreviewed is over 12 hours', async () => {
      await clean();
      await stale(13);
      for (const stage of ['EVERYONE', 'INVITED']) {
        await setStage('FLASH', stage);
        const ana = await member();
        const invited = await prisma.swipeSocialInvite.create({
          data: { userId: ana.id, feature: 'FLASH' },
        });
        const res = await expectRefused(ana, 503);
        expect(res.body.code).toBe('FLASH_PAUSED');
        await prisma.swipeSocialInvite.delete({
          where: { userId_feature: { userId: invited.userId, feature: 'FLASH' } },
        });
      }
      await clean();
    });

    it('does not pause under 12 hours, when the old one was reviewed, or at TEAM', async () => {
      await clean();
      await setStage('FLASH', 'EVERYONE');
      await stale(11);
      await stale(20, true);
      expect((await publish(await member(), { file: await jpeg(21) })).status).toBe(201);
      await stale(13);
      await setStage('FLASH', 'TEAM');
      expect((await publish(admin, { file: await jpeg(22) })).status).toBe(201);
      await clean();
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
    it('exports the Flashes without a live count, and deletes them with the account', async () => {
      await setStage('FLASH', 'EVERYONE');
      const ana = await member();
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
      const flashes = exported.body.swipe.flashes as { ref: string; views: number | null }[];
      expect(flashes).toHaveLength(2);
      expect(flashes.find((flash) => flash.ref === res.body.ref)).toMatchObject({
        status: 'LIVE',
        views: null,
      });
      expect(flashes.find((flash) => flash.ref !== res.body.ref)).toMatchObject({
        status: 'EXPIRED',
        views: 4,
        endReason: 'TIME',
      });
      expect(JSON.stringify(exported.body)).not.toContain('storageKey');
      expect(JSON.stringify(exported.body)).not.toContain('hash');
      const key = (await rowsOf(ana)).find((row) => row.ref === res.body.ref)!.storageKey!;
      await prisma.user.delete({ where: { id: ana.id } });
      expect(await prisma.swipeFlash.count({ where: { ownerId: ana.id } })).toBe(0);
      await storage.remove(key);
    });

    it('leaves the reports as they were: about OTHER, no Flash', async () => {
      const a = await member();
      const b = await member();
      const report = await prisma.swipeReport.create({
        data: { reporterId: a.id, reportedId: b.id, reason: 'SPAM' },
      });
      expect(report).toMatchObject({ about: 'OTHER', flashId: null });
      const takedown = await prisma.swipeTakedown.create({
        data: { email: 'x@neoqlick.test', reason: 'OTHER', details: 'x' },
      });
      expect(takedown.flashId).toBeNull();
    });
  });
});

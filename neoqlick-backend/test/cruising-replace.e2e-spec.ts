import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import sharp from 'sharp';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/app.setup.js';
import { AppConfigService } from '../src/config/app-config.service.js';
import { Role } from '../src/generated/prisma/client.js';
import { CruisingMediaService } from '../src/modules/cruising/cruising-media.service.js';
import { CruisingMediaStorage } from '../src/modules/cruising/cruising-media.storage.js';
import { dHash, processImage } from '../src/modules/swipe/swipe-image.js';
import { newRef } from '../src/modules/swipe/swipe.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

const tag = randomUUID().slice(0, 8);

type Person = { id: string; auth: { Authorization: string; 'X-Forwarded-For': string } };

/** A distinct photo for each seed (blocked hashes compare what images look like). */
async function photo(seed: number): Promise<Buffer> {
  const stripes = Array.from(
    { length: 8 },
    (_, i) =>
      `<rect x="${i * 20}" y="0" width="10" height="120" fill="#${(((seed * 37 + i * 53) % 255) + 256).toString(16).slice(1)}${(seed * 11) % 10}${i}a0"/>`,
  ).join('');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="160" height="120"><rect width="160" height="${20 + ((seed * 13) % 90)}" fill="#fff"/>${stripes}</svg>`;
  return sharp(Buffer.from(svg)).jpeg().toBuffer();
}

/**
 * New Cruising photos carry no mark (`watermarked = false`); a photo that still carries the old one
 * is replaced by `POST /cruising/media` with `replaces`, in its album, position and cover. Photos
 * only. Open reports are no condition.
 */
describe('Cruising: replacing a photo with the old mark (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let storage: CruisingMediaStorage;
  let version: string;
  let made = 0;
  let seeds = 100;
  const server = () => app.getHttpServer();

  async function member(name: string): Promise<Person> {
    made += 1;
    const email = `e2e-cruising-replace-${name}-${made}-${tag}@neoqlick.test`;
    const user = await prisma.user.create({
      data: { email, name, role: Role.CLIENT, passwordHash: 'x' },
    });
    const token = await app
      .get(JwtService)
      .signAsync({ sub: user.id, email, name, role: Role.CLIENT });
    await prisma.cruisingProfile.create({
      data: {
        userId: user.id,
        birthYear: 1990,
        termsVersion: version,
        acceptedAt: new Date(),
        nickname: `${name.toLowerCase().slice(0, 5)}_${tag.slice(0, 6)}_${made}`,
      },
    });
    return {
      id: user.id,
      auth: { Authorization: `Bearer ${token}`, 'X-Forwarded-For': `10.88.${made}.1` },
    };
  }

  /** A LIVE photo row with a real file and the old mark (or not). */
  async function row(
    owner: Person,
    options: {
      marked?: boolean;
      status?: 'LIVE' | 'HIDDEN' | 'PROCESSING';
      kind?: 'PHOTO' | 'VIDEO';
      album?: 'PUBLIC' | 'PRIVATE';
      position?: number;
      cover?: boolean;
    } = {},
  ) {
    seeds += 1;
    const storageKey = await storage.write(
      await sharp(await photo(seeds))
        .webp()
        .toBuffer(),
    );
    return prisma.cruisingMedia.create({
      data: {
        ref: newRef(),
        ownerId: owner.id,
        kind: options.kind ?? 'PHOTO',
        album: options.album ?? 'PUBLIC',
        status: options.status ?? 'LIVE',
        storageKey,
        width: 160,
        height: 120,
        hash: (await dHash(await photo(seeds))).toString(),
        position: options.position ?? 0,
        cover: options.cover ?? false,
        watermarked: options.marked ?? true,
      },
    });
  }

  const post = async (who: Person, seed: number, fields: Record<string, string> = {}) => {
    let req = request(server()).post('/v1/cruising/media').set(who.auth).field('consent', 'true');
    for (const [key, value] of Object.entries(fields)) req = req.field(key, value);
    return req.attach('file', await photo(seed), 'photo.jpg');
  };
  const fresh = () => (seeds += 1);
  const rowsOf = (ownerId: string) =>
    prisma.cruisingMedia.findMany({ where: { ownerId }, orderBy: { createdAt: 'asc' } });
  const exists = async (key: string | null) => !!key && (await storage.size(key)) !== undefined;

  const unchanged = async (ownerId: string, files: number) => {
    expect((await storage.listStrict()).length).toBe(files);
    const profile = await prisma.cruisingProfile.findUniqueOrThrow({
      where: { userId: ownerId },
    });
    expect(profile.uploads).toBe(0);
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({ bufferLogs: true });
    configureApp(app);
    await app.init();
    prisma = app.get(PrismaService);
    storage = app.get(CruisingMediaStorage);
    version = app.get(AppConfigService).cruisingTermsVersion;
  });

  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(storage, 'diskLow').mockResolvedValue(false);
  });

  afterAll(async () => {
    if (prisma) {
      await prisma.user.deleteMany({ where: { email: { contains: `-${tag}@neoqlick.test` } } });
      await prisma.cruisingBlockedHash.deleteMany({ where: { reason: { contains: tag } } });
    }
    await app?.get(CruisingMediaService).idle();
    await app?.close();
  });

  it('writes a new photo with watermarked false, shown to its owner', async () => {
    const ana = await member('ana');
    const res = await post(ana, fresh());
    expect([res.status, res.body.watermarked]).toEqual([202, false]);
    const [stored] = await rowsOf(ana.id);
    expect(stored!.watermarked).toBe(false);
    // The stored pixels are the processed image's: no overlay.
    const plain = await processImage(await photo(seeds));
    expect((await storage.readAll(stored!.storageKey!))!.equals(plain!.data)).toBe(true);
    const mine = await request(server()).get('/v1/cruising/media').set(ana.auth).expect(200);
    expect(mine.body.items[0]).toMatchObject({ watermarked: false });
  });

  it('replaces a marked photo with every slot full: place, album, position and cover carry over', async () => {
    const ana = await member('bea');
    const old = await row(ana, { position: 5, cover: true });
    for (let i = 0; i < 11; i += 1) await row(ana, { marked: false, position: 10 + i });
    const res = await post(ana, fresh(), { replaces: old.id, album: 'PRIVATE' });
    expect([res.status, res.body.detail]).toEqual([202, undefined]);
    const rows = await rowsOf(ana.id);
    expect(rows).toHaveLength(12);
    expect(rows.find((one) => one.id === old.id)).toBeUndefined();
    const added = rows.find((one) => one.id === res.body.id)!;
    expect(added).toMatchObject({
      album: 'PUBLIC',
      position: 5,
      cover: true,
      watermarked: false,
      status: 'LIVE',
    });
    expect(added.ref).not.toBe(old.ref);
    expect(await exists(old.storageKey)).toBe(false);
    expect(await exists(added.storageKey)).toBe(true);
    // It is one upload of the day.
    const profile = await prisma.cruisingProfile.findUniqueOrThrow({ where: { userId: ana.id } });
    expect(profile.uploads).toBe(1);
  });

  it('replaces a private-album photo in the private album', async () => {
    const ana = await member('cleo');
    const old = await row(ana, { album: 'PRIVATE' });
    const res = await post(ana, fresh(), { replaces: old.id });
    expect(res.status).toBe(202);
    expect((await rowsOf(ana.id))[0]).toMatchObject({ album: 'PRIVATE', watermarked: false });
  });

  it('replaces a photo that has an open report: nobody is told, the old one goes', async () => {
    const ana = await member('dora');
    const reporter = await member('eva');
    const old = await row(ana);
    await prisma.cruisingReport.create({
      data: {
        reporterId: reporter.id,
        targetType: 'MEDIA',
        mediaId: old.id,
        reportedId: ana.id,
        reason: 'OTHER',
      },
    });
    const res = await post(ana, fresh(), { replaces: old.id });
    expect(res.status).toBe(202);
    expect(await prisma.cruisingMedia.findUnique({ where: { id: old.id } })).toBeNull();
  });

  describe('refusals leave everything as it was', () => {
    it.each([
      ['unknown id', 404],
      ['someone else’s photo', 404],
      ['a video', 400],
      ['a photo that is not live', 409],
      ['a photo with no old mark', 409],
    ])('%s answers %i', async (name, code) => {
      const ana = await member('fay');
      const other = await member('gus');
      const target = {
        'unknown id': async () => '99999999-9999-4999-8999-999999999999',
        'someone else’s photo': async () => (await row(other)).id,
        'a video': async () => (await row(ana, { kind: 'VIDEO' })).id,
        'a photo that is not live': async () => (await row(ana, { status: 'HIDDEN' })).id,
        'a photo with no old mark': async () => (await row(ana, { marked: false })).id,
      }[name as 'unknown id']!;
      const id = await target();
      const files = (await storage.listStrict()).length;
      const res = await post(ana, fresh(), { replaces: id });
      expect(res.status).toBe(code);
      await unchanged(ana.id, files);
    });

    it('a blocked image keeps the old photo', async () => {
      const ana = await member('hana');
      const old = await row(ana);
      const seed = fresh();
      const processed = await processImage(await photo(seed));
      await prisma.cruisingBlockedHash.create({
        data: { hash: processed!.hash, reason: `e2e ${tag}` },
      });
      const files = (await storage.listStrict()).length;
      const res = await post(ana, seed, { replaces: old.id });
      expect(res.status).toBe(400);
      expect(await prisma.cruisingMedia.findUnique({ where: { id: old.id } })).not.toBeNull();
      await unchanged(ana.id, files);
    });

    it('a malformed id is a 400', async () => {
      const ana = await member('ines');
      expect((await post(ana, fresh(), { replaces: 'nope' })).status).toBe(400);
    });
  });

  it('two concurrent replaces of the same photo: one new photo, no orphan file', async () => {
    const ana = await member('jana');
    const old = await row(ana);
    const before = (await storage.listStrict()).length;
    const [a, b] = await Promise.all([
      post(ana, fresh(), { replaces: old.id }),
      post(ana, fresh(), { replaces: old.id }),
    ]);
    const statuses = [a.status, b.status];
    // The loser finds the old photo gone (404) or already replaced (409).
    expect(statuses.filter((code) => code === 202)).toHaveLength(1);
    expect(statuses.filter((code) => code === 404 || code === 409)).toHaveLength(1);
    const rows = await rowsOf(ana.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.id).toBe([a, b].find((res) => res.status === 202)!.body.id);
    // The old file is gone and only the winner's is left: one file in, one out.
    expect(await exists(old.storageKey)).toBe(false);
    expect((await storage.listStrict()).length).toBe(before);
  });

  describe('the migration backfill', () => {
    const sql = readFileSync(
      join(
        import.meta.dirname,
        '..',
        'prisma',
        'migrations',
        '20261204160000_no_visible_watermark',
        'migration.sql',
      ),
      'utf8',
    );
    const backfill = sql
      .slice(sql.indexOf('-- backfill:begin') + 17, sql.indexOf('-- backfill:end'))
      .split('\n')
      .filter((line) => !line.trim().startsWith('--'))
      .join('\n');

    class Rollback extends Error {}

    it('marks only the items that have a file (LIVE and HIDDEN)', async () => {
      const ana = await member('kira');
      const ids: Record<string, string> = {};
      try {
        await prisma.$transaction(async (tx) => {
          for (const status of ['LIVE', 'HIDDEN', 'PROCESSING', 'FAILED'] as const) {
            const created = await tx.cruisingMedia.create({
              data: { ref: newRef(), ownerId: ana.id, kind: 'PHOTO', status, watermarked: false },
            });
            ids[status] = created.id;
          }
          await tx.$executeRawUnsafe(backfill);
          const after = await tx.cruisingMedia.findMany({
            where: { ownerId: ana.id },
            select: { id: true, status: true, watermarked: true },
          });
          expect(Object.fromEntries(after.map((one) => [one.status, one.watermarked]))).toEqual({
            LIVE: true,
            HIDDEN: true,
            PROCESSING: false,
            FAILED: false,
          });
          throw new Rollback();
        });
      } catch (error) {
        if (!(error instanceof Rollback)) throw error;
      }
      expect(await prisma.cruisingMedia.count({ where: { ownerId: ana.id } })).toBe(0);
    });
  });
});

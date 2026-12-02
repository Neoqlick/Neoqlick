import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JwtService } from '@nestjs/jwt';
import { Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import sharp from 'sharp';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/app.setup.js';
import { AppConfigService } from '../src/config/app-config.service.js';
import { Role, type Prisma } from '../src/generated/prisma/client.js';
import { SwipeFlashLifeRepository } from '../src/modules/swipe/swipe-flash-life.repository.js';
import { SwipeFlashLifeService } from '../src/modules/swipe/swipe-flash-life.service.js';
import { AdultSafetyService } from '../src/modules/adult/adult-safety.service.js';
import type { AuthUser } from '../src/common/types/auth-user.js';
import {
  CIRCLES_MAX,
  DEFAULT_FLASH_LIMITS,
  FLASH_HELD_TERM_MS,
  FLASH_LIMITS,
  FLASH_ROW_KEEP_MS,
  JOB_BATCH,
  JOB_MAX_BATCHES,
  MINE_MAX,
  ORPHAN_MAX_PER_RUN,
} from '../src/modules/swipe/swipe-flash.rules.js';
import { SOCIAL_READY } from '../src/modules/swipe/swipe-social.rules.js';
import { SwipeSocialService } from '../src/modules/swipe/swipe-social.service.js';
import { SwipeRepository } from '../src/modules/swipe/swipe.repository.js';
import { SWIPE_TERMS_VERSION } from '../src/modules/swipe/swipe.schemas.js';
import { FlashStorage } from '../src/modules/swipe/swipe.storage.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

const tag = randomUUID().slice(0, 8);
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
/** Far from every image a test makes (see `swipe-flash.e2e-spec.ts`). */
const FAR_HASH = 'a5a5a5a5a5a5a5a5';
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

type Person = { id: string; auth: { Authorization: string } };
type Stage = 'OFF' | 'TEAM' | 'INVITED' | 'EVERYONE';
type FlashData = Partial<Prisma.SwipeFlashUncheckedCreateInput> & { file?: boolean };

/** What an error answers, without what is different each time (its path and request id). */
const same = ({ status, title, detail, type }: Record<string, unknown>) => ({
  status,
  title,
  detail,
  type,
});

/** A time already past, for a Flash that is due. */
const past = () => ({ expiresAt: new Date(Date.now() - 2 * HOUR) });

async function jpeg(seed: number): Promise<Buffer> {
  const side = 64;
  const pixels = Buffer.alloc(side * side * 3);
  for (let i = 0; i < pixels.length; i += 1) pixels[i] = (i * (seed + 3) + (i >> 5) * seed) & 0xff;
  return sharp(pixels, { raw: { width: side, height: side, channels: 3 } })
    .jpeg()
    .toBuffer();
}

/** A transaction that holds a Flash's lock and runs `inside`, until `release` is called. */
function holdLock(
  prisma: PrismaService,
  flashId: string,
  inside: (tx: Prisma.TransactionClient) => Promise<void>,
) {
  let release!: () => void;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  let locked!: () => void;
  const hasLock = new Promise<void>((resolve) => {
    locked = resolve;
  });
  const done = prisma.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT id FROM swipe_flashes WHERE id = ${flashId}::uuid FOR UPDATE`;
      await inside(tx);
      locked();
      await released;
    },
    { timeout: 30_000 },
  );
  return { hasLock, release, done };
}

async function statuses(count: number, call: () => PromiseLike<{ status: number }>) {
  const out: number[] = [];
  for (let i = 0; i < count; i += 1) out.push((await call()).status);
  return out;
}

const adminUser = (who: { id: string; email: string }): AuthUser => ({
  id: who.id,
  email: who.email,
  name: 'Admin',
  role: 'ADMIN',
});

describe('Flash: list, delete, transitions and jobs (e2e)', () => {
  let app: NestExpressApplication;
  let shipped: NestExpressApplication;
  let prisma: PrismaService;
  let storage: FlashStorage;
  let life: SwipeFlashLifeService;
  let uploads: string;
  let counter = 0;
  let admin: Person & { email: string };
  let switchesBefore: { feature: 'FLASH' | 'NOW'; stage: Stage }[];

  const server = () => app.getHttpServer();

  async function member(
    options: {
      role?: Role;
      entered?: boolean;
      verified?: boolean;
      nickname?: boolean;
      photo?: boolean;
      active?: boolean;
      suspended?: boolean;
      terms?: string;
      gender?: 'WOMAN' | 'MAN' | 'NONBINARY';
      seeking?: ('WOMAN' | 'MAN' | 'NONBINARY')[];
      birthYear?: number;
      country?: string;
      sameCountry?: boolean;
      ageMin?: number;
      ageMax?: number;
    } = {},
  ): Promise<Person> {
    counter += 1;
    const role = options.role ?? Role.CLIENT;
    const email = `e2e-flashlife-${counter}-${tag}@neoqlick.test`;
    const user = await prisma.user.create({
      data: {
        email,
        name: `Life ${counter}`,
        role,
        passwordHash: 'x',
        username: `life${counter}_${tag}`,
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
          termsVersion: options.terms ?? SWIPE_TERMS_VERSION,
          termsAcceptedAt: new Date(),
          nickname: options.nickname === false ? null : `life${counter}_${tag}`,
          gender: options.gender,
          seeking: options.seeking ?? [],
          birthYear: options.birthYear ?? 1990,
          country: options.country,
          sameCountry: options.sameCountry ?? false,
          ageMin: options.ageMin ?? 18,
          ageMax: options.ageMax ?? 99,
          ...(options.suspended ? { suspendedAt: new Date(), suspensionReason: 'test' } : {}),
        },
      });
    }
    if (options.verified !== false) {
      await prisma.adultVerification.create({
        data: { userId: user.id, status: 'APPROVED', sourceApp: 'SWIPE', decidedAt: new Date() },
      });
    }
    if (options.photo !== false) {
      await prisma.swipePhoto.create({
        data: {
          ref: `P${counter}${tag}`.slice(0, 8).toUpperCase(),
          ownerId: user.id,
          storageKey: `${randomUUID()}.webp`,
          width: 10,
          height: 10,
          hash: 'f0f0f0f00f0f0f0f',
          status: 'LIVE',
        },
      });
    }
    const token = await app.get(JwtService).signAsync({ sub: user.id, email, name: 'x', role });
    return { id: user.id, auth: { Authorization: `Bearer ${token}` } };
  }

  /** A Flash row with a real file under it (unless `file: false`). */
  async function flash(owner: Person, extra: FlashData = {}) {
    const { file, ...data } = extra;
    const storageKey =
      file === false || data.storageKey === null
        ? null
        : (data.storageKey ?? (await storage.write(Buffer.from(`flash-${randomUUID()}`))));
    return prisma.swipeFlash.create({
      data: {
        ref: `FL${randomUUID().replaceAll('-', '').slice(0, 8).toUpperCase()}`,
        ownerId: owner.id,
        width: 1,
        height: 1,
        hash: FAR_HASH,
        viewMode: 'WINDOW',
        audience: 'DECK',
        status: 'LIVE',
        createdAt: new Date(Date.now() - HOUR),
        expiresAt: new Date(Date.now() + 10 * HOUR),
        ...data,
        storageKey,
      },
    });
  }

  /** `count` rows of one owner, all alike, in one statement; their ids come back. */
  async function many(owner: Person, count: number, extra: FlashData = {}, keys = false) {
    const { file: _file, ...data } = extra;
    const rows = await prisma.swipeFlash.createManyAndReturn({
      data: Array.from({ length: count }, (_, i) => ({
        ref: `FM${randomUUID().replaceAll('-', '').slice(0, 8).toUpperCase()}`,
        ownerId: owner.id,
        width: 1,
        height: 1,
        hash: FAR_HASH,
        viewMode: 'WINDOW' as const,
        audience: 'DECK' as const,
        status: 'LIVE' as const,
        createdAt: new Date(Date.now() - 20 * HOUR + i),
        expiresAt: new Date(Date.now() + 10 * HOUR),
        storageKey: keys ? `${randomUUID()}.webp` : null,
        ...data,
      })),
      select: { id: true },
    });
    return rows.map((row) => row.id);
  }

  /** An open report about each of these Flashes. */
  const reportAll = (ids: string[], reporter: Person, owner: Person) =>
    prisma.swipeReport.createMany({
      data: ids.map((flashId) => ({
        reporterId: reporter.id,
        reportedId: owner.id,
        flashId,
        reason: 'OTHER' as const,
        about: 'FLASH' as const,
      })),
    });

  const reload = (id: string) => prisma.swipeFlash.findUnique({ where: { id } });
  const fileOf = async (key: string | null | undefined) =>
    key ? await storage.size(key) : undefined;
  const gone = async (key: string | null | undefined) => (await fileOf(key)) === undefined;

  const openReport = (about: { id: string }, reporter: Person, owner: Person) =>
    prisma.swipeReport.create({
      data: {
        reporterId: reporter.id,
        reportedId: owner.id,
        flashId: about.id,
        reason: 'OTHER',
        about: 'FLASH',
      },
    });

  const openTakedown = (about: { id: string }) =>
    prisma.swipeTakedown.create({
      data: {
        email: `takedown-${tag}@neoqlick.test`,
        reason: 'OTHER',
        details: 'test',
        flashId: about.id,
      },
    });

  const match = (a: Person, b: Person) =>
    prisma.swipeMatch.create({
      data: a.id < b.id ? { userAId: a.id, userBId: b.id } : { userAId: b.id, userBId: a.id },
    });

  /** A card report: `voter` reported `owner` from the deck. */
  const card = (voter: Person, owner: Person) =>
    prisma.swipePersonVote.create({
      data: { voterId: voter.id, ownerId: owner.id, like: false, reportedAt: new Date() },
    });

  const circles = (who: Person, target: NestExpressApplication = app) =>
    request(target.getHttpServer()).get('/v1/swipe/flashes').set(who.auth);
  const mine = (who: Person, target: NestExpressApplication = app) =>
    request(target.getHttpServer()).get('/v1/swipe/flashes/mine').set(who.auth);
  const del = (who: Person, id: string, target: NestExpressApplication = app) =>
    request(target.getHttpServer()).delete(`/v1/swipe/flashes/${id}`).set(who.auth);

  const circleIds = async (who: Person) => {
    const res = await circles(who);
    expect([res.status, res.body.detail]).toEqual([200, undefined]);
    return (res.body.items as { id: string }[]).map((item) => item.id);
  };

  async function setStage(feature: string, stage: Stage) {
    await prisma.swipeSocialSwitch.upsert({
      where: { feature: feature as 'FLASH' },
      create: { feature: feature as 'FLASH', stage },
      update: { stage },
    });
    (app.get(SwipeSocialService) as unknown as { invalidate(): void }).invalidate();
  }

  /** The launch confirmed, a disk with room, and this file's own folder for the files. */
  const arrange = () => {
    const config = app.get(AppConfigService);
    vi.spyOn(config, 'socialLaunchOk', 'get').mockReturnValue(['flash']);
    vi.spyOn(config, 'disk', 'get').mockReturnValue({ lowBytes: 0, minBytes: 0 });
    vi.spyOn(config, 'swipeUploadsDir', 'get').mockReturnValue(uploads);
    vi.spyOn(shipped.get(AppConfigService), 'swipeUploadsDir', 'get').mockReturnValue(uploads);
  };

  /** A second API instance: its own service object over the same database and folder. */
  const secondInstance = () =>
    new SwipeFlashLifeService(
      app.get(SwipeFlashLifeRepository),
      app.get(SwipeRepository),
      app.get(FlashStorage),
      app.get(AppConfigService),
    );

  beforeAll(async () => {
    uploads = await mkdtemp(join(tmpdir(), 'neoqlick-flashlife-'));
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
    shipped = (
      await Test.createTestingModule({ imports: [AppModule] })
        .overrideProvider(SOCIAL_READY)
        .useValue({ flash: false, now: false })
        .compile()
    ).createNestApplication<NestExpressApplication>({ bufferLogs: true });
    configureApp(shipped);
    await shipped.init();
    prisma = app.get(PrismaService);
    storage = app.get(FlashStorage);
    life = app.get(SwipeFlashLifeService);
    switchesBefore = (await prisma.swipeSocialSwitch.findMany()).map(({ feature, stage }) => ({
      feature,
      stage,
    }));
    await setStage('FLASH', 'OFF');
    arrange();
    const root = await member({ role: Role.ADMIN });
    admin = {
      ...root,
      email: (await prisma.user.findUniqueOrThrow({ where: { id: root.id } })).email,
    };
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    arrange();
    await setStage('FLASH', 'OFF');
    // Nothing a test made is left for the next one, whatever the order they run in.
    await prisma.swipeFlash.deleteMany({
      where: { owner: { email: { endsWith: `${tag}@neoqlick.test` } } },
    });
  });

  afterAll(async () => {
    if (prisma) {
      await prisma.swipeSocialSwitch.deleteMany({ where: { feature: { in: ['FLASH', 'NOW'] } } });
      if (switchesBefore.length > 0) {
        await prisma.swipeSocialSwitch.createMany({ data: switchesBefore });
      }
      await prisma.swipeTakedown.deleteMany({ where: { email: `takedown-${tag}@neoqlick.test` } });
      await prisma.user.deleteMany({ where: { email: { endsWith: `${tag}@neoqlick.test` } } });
    }
    await app?.close();
    await shipped?.close();
    if (uploads) await rm(uploads, { recursive: true, force: true });
  });

  // ---- The switch --------------------------------------------------------------------------------

  describe('the switch', () => {
    it('answers 404 to the circles while Flash is off, and 200 once it is on', async () => {
      const ana = await member();
      expect((await circles(ana)).status).toBe(404);
      await setStage('FLASH', 'EVERYONE');
      expect((await circles(ana)).status).toBe(200);
      expect((await request(server()).get('/v1/swipe/flashes')).status).toBe(401);
    });

    it('answers my list and my delete whatever the stage, in the app as shipped too', async () => {
      const ana = await member();
      const row = await flash(ana);
      // The stage is OFF here and READY.flash is false in the shipped app.
      expect((await mine(ana, shipped)).status).toBe(200);
      expect((await circles(ana, shipped)).status).toBe(404);
      expect((await del(ana, row.id, shipped)).status).toBe(204);
      expect(await gone(row.storageKey)).toBe(true);
      expect((await reload(row.id))?.status).toBe('EXPIRED');
    });

    it('answers my list and my delete while suspended or on old terms, but not the circles', async () => {
      await setStage('FLASH', 'EVERYONE');
      const suspended = await member({ suspended: true });
      const old = await member({ terms: 'old' });
      for (const who of [suspended, old]) {
        const row = await flash(who);
        expect((await mine(who)).status).toBe(200);
        expect((await del(who, row.id)).status).toBe(204);
        expect(await gone(row.storageKey)).toBe(true);
      }
      expect((await circles(suspended)).status).toBe(403);
      expect((await circles(old)).status).toBe(409);
    });
  });

  // ---- The circles -------------------------------------------------------------------------------

  describe('the circles', () => {
    it('lists a Flash with what the viewer needs and nothing else, never the file', async () => {
      await setStage('FLASH', 'EVERYONE');
      const owner = await member();
      const viewer = await member();
      const row = await flash(owner, { viewMode: 'ONCE' });
      const res = await circles(viewer);
      const item = (res.body.items as Record<string, unknown>[]).find((one) => one.id === row.id);
      expect(item).toEqual({
        id: row.id,
        nickname: `life${counter - 1}_${tag}`,
        verified: true,
        fromMatch: false,
        once: true,
        seen: false,
      });
      expect(JSON.stringify(res.body)).not.toContain(row.storageKey!);
      expect(JSON.stringify(res.body)).not.toContain(row.ref);
      expect(res.headers['content-type']).toMatch(/json/);
    });

    it('does not list my own Flash', async () => {
      await setStage('FLASH', 'EVERYONE');
      const owner = await member();
      const row = await flash(owner);
      expect(await circleIds(owner)).not.toContain(row.id);
    });

    it('enforces expiry on the read with no job at all: a LIVE row past its time is not listed', async () => {
      await setStage('FLASH', 'EVERYONE');
      const owner = await member();
      const viewer = await member();
      const live = await flash(owner);
      const late = await flash(owner, { expiresAt: new Date(Date.now() - 1000) });
      expect(await circleIds(viewer)).toEqual(expect.arrayContaining([live.id]));
      expect(await circleIds(viewer)).not.toContain(late.id);
      // The job never ran: the row is still LIVE and the file is still on disk.
      expect((await reload(late.id))?.status).toBe('LIVE');
      expect(await gone(late.storageKey)).toBe(false);
    });

    it('lists only LIVE Flashes: EXPIRED, HIDDEN, HELD and REMOVED ones are not', async () => {
      await setStage('FLASH', 'EVERYONE');
      const owner = await member();
      const viewer = await member();
      const hidden: Record<string, string> = {};
      for (const status of ['EXPIRED', 'HIDDEN', 'HELD', 'REMOVED'] as const) {
        hidden[status] = (await flash(owner, { status })).id;
      }
      const ids = await circleIds(viewer);
      for (const id of Object.values(hidden)) expect(ids).not.toContain(id);
    });

    it('hides the Flash of an owner who is blocked either way, suspended, off or without a nickname', async () => {
      await setStage('FLASH', 'EVERYONE');
      const viewer = await member();
      const wanted = await flash(await member());
      const cases: Record<string, string> = {};
      const add = async (name: string, who: Person) => {
        cases[name] = (await flash(who)).id;
      };
      const blockedByMe = await member();
      await prisma.swipeBlock.create({ data: { blockerId: viewer.id, blockedId: blockedByMe.id } });
      await add('blocked by me', blockedByMe);
      const blockedMe = await member();
      await prisma.swipeBlock.create({ data: { blockerId: blockedMe.id, blockedId: viewer.id } });
      await add('blocked me', blockedMe);
      await add('suspended', await member({ suspended: true }));
      const shared = await member();
      await prisma.adultSuspension.create({
        data: { userId: shared.id, category: 'MINOR', sourceApp: 'SWIPE', reason: 'test' },
      });
      await add('shared suspension', shared);
      await add('inactive', await member({ active: false }));
      await add('no nickname', await member({ nickname: false }));
      const ids = await circleIds(viewer);
      expect(ids).toContain(wanted.id);
      for (const [name, id] of Object.entries(cases))
        expect([name, ids.includes(id)]).toEqual([name, false]);
    });

    it('shows the Flash of an owner with no verification, on old terms or with no photo, and `verified` is the real badge', async () => {
      await setStage('FLASH', 'EVERYONE');
      const viewer = await member();
      const owners = {
        unverified: await member({ verified: false }),
        'old terms': await member({ terms: 'old' }),
        'no photo': await member({ photo: false }),
        verified: await member(),
      };
      const rows: Record<string, string> = {};
      for (const [name, who] of Object.entries(owners)) rows[name] = (await flash(who)).id;
      const res = await circles(viewer);
      expect([res.status, res.body.detail]).toEqual([200, undefined]);
      const items = res.body.items as { id: string; verified: boolean }[];
      const badge = (name: string) => [
        name,
        items.find((item) => item.id === rows[name])?.verified,
      ];
      expect([
        badge('unverified'),
        badge('old terms'),
        badge('no photo'),
        badge('verified'),
      ]).toEqual([
        ['unverified', false],
        ['old terms', true],
        ['no photo', true],
        ['verified', true],
      ]);
    });

    it('takes a reported pair out of DECK in both directions, but a match beats the report', async () => {
      await setStage('FLASH', 'EVERYONE');
      const viewer = await member();
      const iReported = await member();
      const reportedMe = await member();
      const matched = await member();
      const clean = await member();
      const rows = {
        iReported: await flash(iReported),
        reportedMe: await flash(reportedMe),
        matched: await flash(matched),
        clean: await flash(clean),
      };
      await card(viewer, iReported);
      await card(reportedMe, viewer);
      await match(viewer, matched);
      await card(viewer, matched);
      const ids = await circleIds(viewer);
      expect(ids).toContain(rows.clean.id);
      expect(ids).toContain(rows.matched.id);
      expect(ids).not.toContain(rows.iReported.id);
      expect(ids).not.toContain(rows.reportedMe.id);
      // The other way round: the author who reported the viewer sees none of the viewer's either.
      const mineFlash = await flash(viewer);
      expect(await circleIds(iReported)).not.toContain(mineFlash.id);
      expect(await circleIds(reportedMe)).not.toContain(mineFlash.id);
      expect(await circleIds(clean)).toContain(mineFlash.id);
    });

    it('lets go of a suspension that has ended or was lifted', async () => {
      await setStage('FLASH', 'EVERYONE');
      const viewer = await member();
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
      const a = await flash(ended);
      const b = await flash(lifted);
      expect(await circleIds(viewer)).toEqual(expect.arrayContaining([a.id, b.id]));
    });

    it('applies the viewer own filters to DECK, never to MATCHES, and never looks at the owner filters', async () => {
      await setStage('FLASH', 'EVERYONE');
      const woman = await member({ gender: 'WOMAN', country: 'ES', birthYear: 1995 });
      const man = await member({ gender: 'MAN', country: 'FR', birthYear: 1970 });
      const fits = await flash(woman);
      const seeksMen = await flash(man);
      const onlyWomen = await member({ seeking: ['WOMAN'] });
      expect(await circleIds(onlyWomen)).toEqual(expect.arrayContaining([fits.id]));
      expect(await circleIds(onlyWomen)).not.toContain(seeksMen.id);
      const young = await member({ ageMin: 18, ageMax: 40 });
      expect(await circleIds(young)).toContain(fits.id);
      expect(await circleIds(young)).not.toContain(seeksMen.id);
      const homeland = await member({ country: 'ES', sameCountry: true });
      expect(await circleIds(homeland)).toContain(fits.id);
      expect(await circleIds(homeland)).not.toContain(seeksMen.id);
      // The owner's own filters say nothing: this owner wants only people from another country.
      const picky = await member({
        gender: 'WOMAN',
        seeking: ['MAN'],
        country: 'ES',
        sameCountry: true,
      });
      const pickyFlash = await flash(picky);
      expect(await circleIds(await member({ gender: 'WOMAN', country: 'FR' }))).toContain(
        pickyFlash.id,
      );
      // A Flash for matches is not subject to the viewer filters, only to the match.
      const only = await member({ seeking: ['WOMAN'] });
      const matched = await member({ gender: 'MAN', country: 'FR', birthYear: 1970 });
      await match(only, matched);
      const forMatches = await flash(matched, { audience: 'MATCHES' });
      expect(await circleIds(only)).toContain(forMatches.id);
    });

    it('lists a MATCHES Flash only to the people the author is matched with', async () => {
      await setStage('FLASH', 'EVERYONE');
      const author = await member();
      const friend = await member();
      const stranger = await member();
      await match(author, friend);
      const row = await flash(author, { audience: 'MATCHES' });
      expect(await circleIds(friend)).toContain(row.id);
      expect(await circleIds(stranger)).not.toContain(row.id);
      // A block ends it, whoever made it.
      await prisma.swipeBlock.create({ data: { blockerId: friend.id, blockedId: author.id } });
      expect(await circleIds(friend)).not.toContain(row.id);
    });

    it('needs no photo of the author, for DECK or for MATCHES, and the photos coming and going change nothing', async () => {
      await setStage('FLASH', 'EVERYONE');
      const author = await member();
      const friend = await member();
      await match(author, friend);
      const deck = await flash(author);
      const matches = await flash(author, { audience: 'MATCHES' });
      expect(await circleIds(friend)).toEqual(expect.arrayContaining([deck.id, matches.id]));
      await prisma.swipePhoto.updateMany({
        where: { ownerId: author.id },
        data: { inAlbum: true },
      });
      expect(await circleIds(friend)).toEqual(expect.arrayContaining([deck.id, matches.id]));
      await prisma.swipePhoto.deleteMany({ where: { ownerId: author.id } });
      expect(await circleIds(friend)).toEqual(expect.arrayContaining([deck.id, matches.id]));
    });

    it('puts matches first and marks them, then the rest, newest first', async () => {
      await setStage('FLASH', 'EVERYONE');
      const viewer = await member();
      const friend = await member();
      await match(viewer, friend);
      const stranger = await member();
      const strangerFlash = await flash(stranger, { createdAt: new Date(Date.now() - HOUR) });
      const friendFlash = await flash(friend, { createdAt: new Date(Date.now() - 5 * HOUR) });
      const res = await circles(viewer);
      const items = res.body.items as { id: string; fromMatch: boolean }[];
      const mineOnly = items.filter((item) => [friendFlash.id, strangerFlash.id].includes(item.id));
      expect(mineOnly.map((item) => [item.id, item.fromMatch])).toEqual([
        [friendFlash.id, true],
        [strangerFlash.id, false],
      ]);
      const firstRest = items.findIndex((item) => !item.fromMatch);
      expect(items.slice(firstRest).some((item) => item.fromMatch)).toBe(false);
    });

    it('returns at most 30, with no paging', async () => {
      await setStage('FLASH', 'EVERYONE');
      const viewer = await member();
      for (let i = 0; i <= CIRCLES_MAX; i += 1) await flash(await member());
      const res = await circles(viewer);
      expect(res.body.items).toHaveLength(CIRCLES_MAX);
      expect(Object.keys(res.body)).toEqual(['items']);
    });
  });

  // ---- My Flashes --------------------------------------------------------------------------------

  describe('my Flashes', () => {
    it('lists only mine, newest first, with the status the author is told and nothing about who opened', async () => {
      const ana = await member();
      const other = await member();
      await flash(other);
      const live = await flash(ana, { createdAt: new Date(Date.now() - HOUR) });
      const ended = await flash(ana, {
        status: 'EXPIRED',
        endedAt: new Date(),
        createdAt: new Date(Date.now() - 2 * HOUR),
      });
      const told = await flash(ana, {
        status: 'HELD',
        hiddenCause: 'TEAM',
        endedAt: new Date(),
        createdAt: new Date(Date.now() - 3 * HOUR),
      });
      const masked = await flash(ana, {
        status: 'HELD',
        hiddenCause: null,
        endedAt: new Date(),
        createdAt: new Date(Date.now() - 4 * HOUR),
      });
      const hidden = await flash(ana, {
        status: 'HIDDEN',
        createdAt: new Date(Date.now() - 5 * HOUR),
      });
      const res = await mine(ana);
      expect([res.status, res.body.detail]).toEqual([200, undefined]);
      const items = res.body.items as Record<string, unknown>[];
      expect(items.map((item) => [item.id, item.status])).toEqual([
        [live.id, 'LIVE'],
        [ended.id, 'EXPIRED'],
        [told.id, 'HELD'],
        [masked.id, 'EXPIRED'],
        [hidden.id, 'HIDDEN'],
      ]);
      expect(Object.keys(items[0]!).toSorted()).toEqual([
        'audience',
        'expiresAt',
        'id',
        'ref',
        'status',
        'viewMode',
        'views',
      ]);
      expect(items[0]).toMatchObject({
        expiresAt: live.expiresAt.toISOString(),
        ref: live.ref,
        viewMode: 'WINDOW',
        audience: 'DECK',
      });
    });

    it('tells a LIVE Flash past its time EXPIRED with the job stopped, at the very instant too', async () => {
      const ana = await member();
      const late = await flash(ana, { expiresAt: new Date(Date.now() - 1000) });
      const res = await mine(ana);
      expect(res.body.items[0]).toMatchObject({ id: late.id, status: 'EXPIRED' });
      expect((await reload(late.id))?.status).toBe('LIVE');
      const at = await life.mine(ana.id, late.expiresAt);
      expect(at.items[0]?.status).toBe('EXPIRED');
      const before = await life.mine(ana.id, new Date(late.expiresAt.getTime() - 1));
      expect(before.items[0]?.status).toBe('LIVE');
    });

    it('stops listing what is told as EXPIRED 30 days after its end, not before', async () => {
      const ana = await member();
      const ended = new Date(Date.now() - FLASH_ROW_KEEP_MS);
      const row = await flash(ana, {
        status: 'EXPIRED',
        file: false,
        endedAt: ended,
        expiresAt: ended,
      });
      const edge = ended.getTime() + FLASH_ROW_KEEP_MS;
      expect((await life.mine(ana.id, new Date(edge - 1))).items).toHaveLength(1);
      expect((await life.mine(ana.id, new Date(edge))).items).toHaveLength(0);
      const listed = (await mine(ana)).body.items as { id: string }[];
      expect(listed.map((item) => item.id)).not.toContain(row.id);
    });

    it('returns the newest MINE_MAX when there are more', async () => {
      const ana = await member();
      await many(ana, MINE_MAX + 50, { status: 'EXPIRED', endedAt: new Date() });
      const newest = await flash(ana, { createdAt: new Date() });
      const res = await mine(ana);
      expect(res.body.items).toHaveLength(MINE_MAX);
      expect(res.body.items[0].id).toBe(newest.id);
    });

    it('answers nobody signed in 401, and a caller who never entered Swipe an empty list and a 404 on delete', async () => {
      expect((await request(server()).get('/v1/swipe/flashes/mine')).status).toBe(401);
      expect((await request(server()).delete(`/v1/swipe/flashes/${randomUUID()}`)).status).toBe(
        401,
      );
      const stranger = await member({ entered: false, verified: false });
      const res = await mine(stranger);
      expect([res.status, res.body.items]).toEqual([200, []]);
      expect((await del(stranger, randomUUID())).status).toBe(404);
    });

    it('is private on both GETs: no cache, no index, no referrer', async () => {
      await setStage('FLASH', 'EVERYONE');
      const ana = await member();
      for (const res of [await mine(ana), await circles(ana)]) {
        expect(res.status).toBe(200);
        expect(res.headers['cache-control']).toBe('no-store, private');
        expect(res.headers['x-robots-tag']).toBe('noindex');
        expect(res.headers['referrer-policy']).toBe('no-referrer');
      }
    });

    it('limits the circles to 60 a minute and the delete to 20', async () => {
      await setStage('FLASH', 'EVERYONE');
      const ana = await member();
      const bea = await member();
      const circle = await statuses(61, () => circles(ana));
      expect([circle.slice(0, 60).every((status) => status === 200), circle[60]]).toEqual([
        true,
        429,
      ]);
      const deletes = await statuses(21, () => del(bea, randomUUID()));
      expect([deletes.slice(0, 20).every((status) => status === 404), deletes[20]]).toEqual([
        true,
        429,
      ]);
    });
  });

  // ---- The author's delete -----------------------------------------------------------------------

  describe('delete', () => {
    it('ends a LIVE Flash with no case: EXPIRED, key cleared, file gone, and again is still 204', async () => {
      const ana = await member();
      const row = await flash(ana);
      const res = await del(ana, row.id);
      expect([res.status, res.text]).toEqual([204, '']);
      expect(await reload(row.id)).toMatchObject({
        status: 'EXPIRED',
        storageKey: null,
        endReason: 'AUTHOR',
        fileKeepUntil: null,
        endedAt: expect.any(Date),
      });
      expect(await gone(row.storageKey)).toBe(true);
      expect((await del(ana, row.id)).status).toBe(204);
    });

    it('answers the same 404 for another person Flash and for one that does not exist, and changes nothing', async () => {
      const ana = await member();
      const bea = await member();
      const row = await flash(ana);
      const theirs = await del(bea, row.id);
      const none = await del(bea, randomUUID());
      expect([theirs.status, none.status]).toEqual([404, 404]);
      expect(same(theirs.body)).toEqual(same(none.body));
      expect((await reload(row.id))?.status).toBe('LIVE');
      expect(await gone(row.storageKey)).toBe(false);
      expect((await del(ana, 'not-a-uuid')).status).toBe(400);
    });

    it('keeps the file as HELD when a report or a takedown is open, and lets it go when they are decided', async () => {
      const ana = await member();
      const bea = await member();
      const reported = await flash(ana);
      await openReport(reported, bea, ana);
      const taken = await flash(ana);
      await openTakedown(taken);
      const decided = await flash(ana);
      await prisma.swipeReport.create({
        data: {
          reporterId: bea.id,
          reportedId: ana.id,
          flashId: decided.id,
          reason: 'OTHER',
          status: 'DISMISSED',
        },
      });
      for (const row of [reported, taken]) {
        expect((await del(ana, row.id)).status).toBe(204);
        const after = await reload(row.id);
        expect(after).toMatchObject({
          status: 'HELD',
          storageKey: row.storageKey,
          fileKeepUntil: null,
        });
        expect(await gone(row.storageKey)).toBe(false);
      }
      expect((await del(ana, decided.id)).status).toBe(204);
      expect((await reload(decided.id))?.status).toBe('EXPIRED');
      expect(await gone(decided.storageKey)).toBe(true);
    });

    it('moves a HIDDEN Flash to HELD with the 30-day term, so the author cannot make it vanish', async () => {
      const ana = await member();
      for (const hiddenCause of ['REPORT', 'TAKEDOWN', 'TEAM'] as const) {
        const row = await flash(ana, { status: 'HIDDEN', hiddenCause });
        const before = Date.now();
        expect((await del(ana, row.id)).status).toBe(204);
        const after = await reload(row.id);
        expect(after).toMatchObject({ status: 'HELD', storageKey: row.storageKey });
        expect(after!.fileKeepUntil!.getTime() - before).toBeGreaterThan(
          FLASH_HELD_TERM_MS - 60_000,
        );
        expect(after!.fileKeepUntil!.getTime() - before).toBeLessThan(FLASH_HELD_TERM_MS + 60_000);
        expect(await gone(row.storageKey)).toBe(false);
      }
    });

    it('moves a Flash hidden by a suspension to EXPIRED, or to HELD when a case is open', async () => {
      const ana = await member();
      const bea = await member();
      const plain = await flash(ana, { status: 'HIDDEN', hiddenCause: 'SUSPENSION' });
      const withCase = await flash(ana, { status: 'HIDDEN', hiddenCause: 'SUSPENSION' });
      await openReport(withCase, bea, ana);
      expect((await del(ana, plain.id)).status).toBe(204);
      expect((await del(ana, withCase.id)).status).toBe(204);
      expect(await reload(plain.id)).toMatchObject({ status: 'EXPIRED', storageKey: null });
      expect(await gone(plain.storageKey)).toBe(true);
      expect(await reload(withCase.id)).toMatchObject({ status: 'HELD', fileKeepUntil: null });
      expect(await gone(withCase.storageKey)).toBe(false);
    });

    it('changes nothing on a HELD or REMOVED Flash, and keeps the file of a preserved one', async () => {
      const ana = await member();
      const held = await flash(ana, { status: 'HELD', endedAt: new Date() });
      const removed = await flash(ana, {
        status: 'REMOVED',
        endedAt: new Date(),
        fileKeepUntil: new Date(Date.now() + 10 * DAY),
      });
      const preserved = await flash(ana, { preserve: true });
      for (const row of [held, removed, preserved])
        expect((await del(ana, row.id)).status).toBe(204);
      expect((await reload(held.id))?.status).toBe('HELD');
      expect((await reload(removed.id))?.status).toBe('REMOVED');
      expect(await reload(preserved.id)).toMatchObject({
        status: 'EXPIRED',
        storageKey: preserved.storageKey,
      });
      for (const row of [held, removed, preserved]) expect(await gone(row.storageKey)).toBe(false);
    });

    it('answers 404 past 30 days whatever became of the row: kept for a case, removed or gone', async () => {
      const ana = await member();
      const bea = await member();
      const old = new Date(Date.now() - 31 * DAY);
      const ended = { endedAt: old, expiresAt: old };
      const plain = await flash(ana, { status: 'EXPIRED', ...ended, storageKey: null });
      const kept = await flash(ana, { status: 'HELD', ...ended });
      await openReport(kept, bea, ana);
      const removed = await flash(ana, { status: 'REMOVED', ...ended, file: false });
      const unknown = randomUUID();
      const answers = await Promise.all(
        [plain.id, kept.id, removed.id, unknown].map(async (id) => {
          const res = await del(ana, id);
          const body = { ...(res.body as Record<string, unknown>) };
          delete body.instance;
          delete body.requestId;
          return [res.status, body];
        }),
      );
      for (const answer of answers) expect(answer).toEqual(answers[3]);
      expect(answers[3]![0]).toBe(404);
      // The case and its file are as they were, and a fresh one still answers.
      expect((await reload(kept.id))?.status).toBe('HELD');
      expect(await gone(kept.storageKey)).toBe(false);
      const told = await flash(ana, { status: 'HELD', ...ended, hiddenCause: 'REPORT' });
      expect((await del(ana, told.id)).status).toBe(204);
    });

    it('dates the end of a Flash whose time had passed by its time', async () => {
      const ana = await member();
      const expiresAt = new Date(Date.now() - 3 * HOUR);
      const row = await flash(ana, { expiresAt });
      expect((await del(ana, row.id)).status).toBe(204);
      expect(await reload(row.id)).toMatchObject({
        status: 'EXPIRED',
        endReason: 'TIME',
        endedAt: expiresAt,
      });
    });

    it('removes the file after the key was cleared, and a failed removal leaves the row right', async () => {
      const ana = await member();
      const row = await flash(ana);
      const seen: (string | null | undefined)[] = [];
      const original = storage.remove.bind(storage);
      vi.spyOn(storage, 'remove').mockImplementationOnce(async (key) => {
        seen.push((await reload(row.id))?.storageKey);
        return original(key);
      });
      expect((await del(ana, row.id)).status).toBe(204);
      expect(seen).toEqual([null]);

      const bea = await member();
      const stuck = await flash(bea);
      vi.spyOn(storage, 'remove').mockRejectedValueOnce(new Error('disk gone'));
      expect((await del(bea, stuck.id)).status).toBe(204);
      expect(await reload(stuck.id)).toMatchObject({ status: 'EXPIRED', storageKey: null });
      // The file is on disk with no row: the orphan sweep takes it once it is an hour old.
      expect(await gone(stuck.storageKey)).toBe(false);
      expect(await life.sweepOrphans(new Date())).toBe(0);
      expect(await gone(stuck.storageKey)).toBe(false);
      expect(await life.sweepOrphans(new Date(Date.now() + 2 * HOUR))).toBeGreaterThanOrEqual(1);
      expect(await gone(stuck.storageKey)).toBe(true);
    });

    it('goes through the whole path: publish, circle, delete', async () => {
      await setStage('FLASH', 'EVERYONE');
      const author = await member();
      const viewer = await member();
      const published = await request(server())
        .post('/v1/swipe/flashes')
        .set(author.auth)
        .field('consent', 'true')
        .field('ackScreenshots', 'true')
        .field('viewMode', 'WINDOW')
        .field('audience', 'DECK')
        .attach('file', await jpeg(41), 'flash.jpg');
      expect([published.status, published.body.detail]).toEqual([201, undefined]);
      expect(await circleIds(viewer)).toContain(published.body.id);
      const row = (await reload(published.body.id))!;
      expect(await gone(row.storageKey)).toBe(false);
      expect((await del(author, row.id)).status).toBe(204);
      expect(await circleIds(viewer)).not.toContain(row.id);
      expect(await gone(row.storageKey)).toBe(true);
    });
  });

  // ---- expireFlashes -----------------------------------------------------------------------------

  describe('expireFlashes', () => {
    it('ends what is due: EXPIRED with the key cleared and the file gone, or HELD with an open case', async () => {
      const ana = await member();
      const bea = await member();
      const plain = await flash(ana, past());
      const reported = await flash(ana, past());
      await openReport(reported, bea, ana);
      const hidden = await flash(ana, { ...past(), status: 'HIDDEN', hiddenCause: 'TEAM' });
      const hiddenBySuspension = await flash(ana, {
        ...past(),
        status: 'HIDDEN',
        hiddenCause: 'SUSPENSION',
      });
      const notDue = await flash(ana);
      const counts = await life.expireFlashes();
      expect(counts.failed).toBeUndefined();
      expect(await reload(plain.id)).toMatchObject({
        status: 'EXPIRED',
        storageKey: null,
        endReason: 'TIME',
        endedAt: plain.expiresAt,
      });
      expect(await gone(plain.storageKey)).toBe(true);
      expect(await reload(reported.id)).toMatchObject({ status: 'HELD', fileKeepUntil: null });
      expect(await reload(hidden.id)).toMatchObject({ status: 'HELD' });
      expect((await reload(hidden.id))?.fileKeepUntil).toBeInstanceOf(Date);
      expect(await reload(hiddenBySuspension.id)).toMatchObject({
        status: 'EXPIRED',
        storageKey: null,
      });
      for (const row of [reported, hidden]) expect(await gone(row.storageKey)).toBe(false);
      expect(await gone(hiddenBySuspension.storageKey)).toBe(true);
      expect(await reload(notDue.id)).toMatchObject({
        status: 'LIVE',
        storageKey: notDue.storageKey,
      });
      expect(await gone(notDue.storageKey)).toBe(false);
    });

    it('is idempotent: a second run changes nothing', async () => {
      const ana = await member();
      const row = await flash(ana, { expiresAt: new Date(Date.now() - HOUR) });
      await life.expireFlashes();
      const first = await reload(row.id);
      const counts = await life.expireFlashes();
      expect(counts.ended).toBeUndefined();
      expect(await reload(row.id)).toEqual(first);
    });

    it('clears the key before it removes the file, and survives a removal that fails', async () => {
      const ana = await member();
      const row = await flash(ana, { expiresAt: new Date(Date.now() - HOUR) });
      const seen: (string | null | undefined)[] = [];
      const original = storage.remove.bind(storage);
      vi.spyOn(storage, 'remove').mockImplementation(async (key) => {
        if (key === row.storageKey) seen.push((await reload(row.id))?.storageKey);
        return original(key);
      });
      await life.expireFlashes();
      expect(seen).toEqual([null]);

      const bea = await member();
      const stuck = await flash(bea, { expiresAt: new Date(Date.now() - HOUR) });
      vi.spyOn(storage, 'remove').mockRejectedValue(new Error('disk gone'));
      await expect(life.expireFlashes()).resolves.toBeDefined();
      expect(await reload(stuck.id)).toMatchObject({ status: 'EXPIRED', storageKey: null });
      expect(await gone(stuck.storageKey)).toBe(false);
      vi.restoreAllMocks();
      arrange();
      expect(await life.sweepOrphans(new Date(Date.now() + 2 * HOUR))).toBeGreaterThanOrEqual(1);
      expect(await gone(stuck.storageKey)).toBe(true);
    });

    it('removes the file of an EXPIRED or REMOVED row that a delete or an end left there, unless something keeps it', async () => {
      const ana = await member();
      const expired = await flash(ana, { status: 'EXPIRED', endedAt: new Date() });
      const removedDue = await flash(ana, {
        status: 'REMOVED',
        endedAt: new Date(),
        fileKeepUntil: new Date(Date.now() - HOUR),
      });
      const removedNoDate = await flash(ana, { status: 'REMOVED', endedAt: new Date() });
      const keptUntil = await flash(ana, {
        status: 'REMOVED',
        endedAt: new Date(),
        fileKeepUntil: new Date(Date.now() + 10 * DAY),
      });
      const preserved = await flash(ana, {
        status: 'EXPIRED',
        endedAt: new Date(),
        preserve: true,
      });
      const held = await flash(ana, { status: 'HELD', endedAt: new Date() });
      await life.expireFlashes();
      for (const row of [expired, removedDue, removedNoDate]) {
        expect(await reload(row.id)).toMatchObject({ storageKey: null });
        expect(await gone(row.storageKey)).toBe(true);
      }
      for (const row of [keptUntil, preserved, held]) {
        expect(await reload(row.id)).toMatchObject({ storageKey: row.storageKey });
        expect(await gone(row.storageKey)).toBe(false);
      }
    });

    it('never removes the file of a Flash with an open case, even an EXPIRED one', async () => {
      const ana = await member();
      const bea = await member();
      const row = await flash(ana, { status: 'EXPIRED', endedAt: new Date() });
      await openReport(row, bea, ana);
      // The row says the file may go; the case is read under the lock and only then decided.
      await life.expireFlashes();
      expect(await gone(row.storageKey)).toBe(false);
      expect(await reload(row.id)).toMatchObject({
        status: 'HELD',
        storageKey: row.storageKey,
        fileKeepUntil: null,
      });
    });

    it('ends the Flash of an owner who lost standing, but not one who is merely suspended', async () => {
      const cases = {
        inactive: await member({ active: false }),
        'no nickname': await member({ nickname: false }),
        'no profile': await member({ entered: false }),
      };
      const rows: Record<string, Awaited<ReturnType<typeof flash>>> = {};
      for (const [name, who] of Object.entries(cases)) rows[name] = await flash(who);
      // Losing the badge ends nothing: never had one, or withdrawn after the Flash.
      const unverified = await flash(await member({ verified: false }));
      const withdrawn = await member();
      const lateBadge = await flash(withdrawn);
      await prisma.adultVerification.update({
        where: { userId: withdrawn.id },
        data: { status: 'NONE' },
      });
      const suspended = await flash(await member({ suspended: true }));
      const good = await flash(await member());
      // A new version of the terms ends no Flash: the person accepts it when they come back.
      const oldTerms = await flash(await member({ terms: 'old' }));
      const reporter = await member();
      const reportedOwner = await member({ nickname: false });
      const withCase = await flash(reportedOwner);
      await openReport(withCase, reporter, reportedOwner);

      const counts = await life.expireFlashes();
      expect(counts.failed).toBeUndefined();
      for (const [name, row] of Object.entries(rows)) {
        expect([name, await reload(row.id)]).toEqual([
          name,
          expect.objectContaining({ status: 'EXPIRED', endReason: 'STANDING', storageKey: null }),
        ]);
        expect(await gone(row.storageKey)).toBe(true);
      }
      expect(await reload(withCase.id)).toMatchObject({ status: 'HELD', endReason: 'STANDING' });
      expect(await gone(withCase.storageKey)).toBe(false);
      for (const row of [suspended, good, oldTerms, unverified, lateBadge]) {
        expect(await reload(row.id)).toMatchObject({ status: 'LIVE', storageKey: row.storageKey });
        expect(await gone(row.storageKey)).toBe(false);
      }
    });

    it('a new version of the terms is no lost standing, in the candidates or under the lock', async () => {
      const ana = await member({ terms: 'old' });
      const row = await flash(ana);
      const repository = app.get(SwipeFlashLifeRepository);
      expect(await repository.lostStanding(new Date(), 1000, [])).not.toContain(row.id);
      const settled = await repository.settle(row.id, { kind: 'LOST_STANDING' });
      expect(settled).toMatchObject({ found: true, changed: false, status: 'LIVE' });
      expect(await reload(row.id)).toMatchObject({ status: 'LIVE', storageKey: row.storageKey });
    });

    it('a missing or withdrawn verification is no lost standing, in the candidates or under the lock', async () => {
      const never = await member({ verified: false });
      const withdrawn = await member();
      await prisma.adultVerification.update({
        where: { userId: withdrawn.id },
        data: { status: 'NONE' },
      });
      const repository = app.get(SwipeFlashLifeRepository);
      for (const who of [never, withdrawn]) {
        const row = await flash(who);
        expect(await repository.lostStanding(new Date(), 1000, [])).not.toContain(row.id);
        const settled = await repository.settle(row.id, { kind: 'LOST_STANDING' });
        expect(settled).toMatchObject({ found: true, changed: false, status: 'LIVE' });
        expect(await reload(row.id)).toMatchObject({ status: 'LIVE', storageKey: row.storageKey });
      }
    });

    it('does not end by standing when the owner has got it back before the lock is taken', async () => {
      const ana = await member({ nickname: false });
      const row = await flash(ana);
      const repository = app.get(SwipeFlashLifeRepository);
      expect(await repository.lostStanding(new Date(), 1000, [])).toContain(row.id);
      await prisma.swipeProfile.update({
        where: { userId: ana.id },
        data: { nickname: `back_${tag}` },
      });
      const settled = await repository.settle(row.id, { kind: 'LOST_STANDING' });
      expect(settled).toMatchObject({ found: true, changed: false, status: 'LIVE' });
      expect((await reload(row.id))?.status).toBe('LIVE');
    });

    it('does not let one failing row stop the others, and does not ask for it again', async () => {
      const ana = await member();
      const rows = [];
      for (let i = 0; i < 3; i += 1) {
        rows.push(await flash(ana, { expiresAt: new Date(Date.now() - (i + 1) * HOUR) }));
      }
      const repository = app.get(SwipeFlashLifeRepository);
      const original = repository.settle.bind(repository);
      const poisoned = rows[1]!.id;
      const calls: string[] = [];
      vi.spyOn(repository, 'settle').mockImplementation(async (id, step, options) => {
        calls.push(id);
        if (id === poisoned) throw new Error('poisoned');
        return original(id, step, options);
      });
      const counts = await life.expireFlashes();
      expect(counts.failed).toBe(1);
      expect(calls.filter((id) => id === poisoned)).toHaveLength(1);
      expect((await reload(rows[0]!.id))?.status).toBe('EXPIRED');
      expect((await reload(rows[2]!.id))?.status).toBe('EXPIRED');
      expect((await reload(poisoned))?.status).toBe('LIVE');
    });

    it('does not throw when the database fails, and runs again afterwards', async () => {
      const repository = app.get(SwipeFlashLifeRepository);
      vi.spyOn(repository, 'dueEnds').mockRejectedValueOnce(new Error('database down'));
      await expect(life.expireFlashes()).resolves.toEqual({});
      const ana = await member();
      const row = await flash(ana, { expiresAt: new Date(Date.now() - HOUR) });
      await life.expireFlashes();
      expect((await reload(row.id))?.status).toBe('EXPIRED');
    });

    it('is safe with two instances at the same time: every Flash ends once and its file goes once', async () => {
      const ana = await member();
      const rows = [];
      for (let i = 0; i < 12; i += 1) {
        rows.push(await flash(ana, { expiresAt: new Date(Date.now() - (i + 1) * HOUR) }));
      }
      const other = secondInstance();
      const removals: string[] = [];
      const original = storage.remove.bind(storage);
      vi.spyOn(storage, 'remove').mockImplementation(async (key) => {
        if (key) removals.push(key);
        return original(key);
      });
      const [a, b] = await Promise.all([life.expireFlashes(), other.expireFlashes()]);
      expect(a.failed ?? 0).toBe(0);
      expect(b.failed ?? 0).toBe(0);
      for (const row of rows) {
        expect(await reload(row.id)).toMatchObject({ status: 'EXPIRED', storageKey: null });
        expect(await gone(row.storageKey)).toBe(true);
      }
      const keys = new Set(rows.map((row) => row.storageKey));
      const ours = removals.filter((key) => keys.has(key));
      // One worker took each one: no key was removed twice.
      expect(ours).toHaveLength(rows.length);
      expect(new Set(ours).size).toBe(rows.length);
    });

    it('runs one pass at a time on an instance', async () => {
      const ana = await member();
      await flash(ana, { expiresAt: new Date(Date.now() - HOUR) });
      const [first, second] = await Promise.all([life.expireFlashes(), life.expireFlashes()]);
      expect([Object.keys(first).length > 0, Object.keys(second).length === 0]).toEqual([
        true,
        true,
      ]);
    });
  });

  // ---- The races ----------------------------------------------------------------------

  describe('the races', () => {
    it('keeps the file when a report lands while the author deletes: the delete waits for the lock and sees the case', async () => {
      const ana = await member();
      const bea = await member();
      const row = await flash(ana);
      const holder = holdLock(prisma, row.id, async (tx) => {
        await tx.swipeReport.create({
          data: {
            reporterId: bea.id,
            reportedId: ana.id,
            flashId: row.id,
            reason: 'OTHER',
            about: 'FLASH',
          },
        });
      });
      await holder.hasLock;
      const deleting = del(ana, row.id).then((res) => res);
      await sleep(400);
      holder.release();
      await holder.done;
      expect((await deleting).status).toBe(204);
      expect(await reload(row.id)).toMatchObject({ status: 'HELD', storageKey: row.storageKey });
      expect(await gone(row.storageKey)).toBe(false);
    });

    it('keeps the file when a report lands while the job expires the Flash: the job skips the locked row and then sees the case', async () => {
      const ana = await member();
      const bea = await member();
      const row = await flash(ana, { expiresAt: new Date(Date.now() - HOUR) });
      const holder = holdLock(prisma, row.id, async (tx) => {
        await tx.swipeReport.create({
          data: {
            reporterId: bea.id,
            reportedId: ana.id,
            flashId: row.id,
            reason: 'OTHER',
            about: 'FLASH',
          },
        });
      });
      await holder.hasLock;
      await life.expireFlashes();
      // Nothing happened to the locked row, and the job did not wait for it.
      expect((await reload(row.id))?.status).toBe('LIVE');
      holder.release();
      await holder.done;
      await life.expireFlashes();
      expect(await reload(row.id)).toMatchObject({ status: 'HELD', storageKey: row.storageKey });
      expect(await gone(row.storageKey)).toBe(false);
    });

    it('never deletes a file while a case is open, and never leaves a file or a key without the other, under everything at once', async () => {
      const ana = await member();
      const reporters = [await member(), await member()];
      const rows = [];
      for (let i = 0; i < 6; i += 1) {
        // Half are past their time, half are not: the end by time and by the author both run.
        rows.push(
          await flash(ana, { expiresAt: new Date(Date.now() + (i % 2 === 0 ? -HOUR : 10 * HOUR)) }),
        );
      }
      const other = secondInstance();
      const reported = new Set<string>();
      /** What a report does: lock the Flash, read it, insert only if it still has a file. */
      const report = (id: string, reporter: Person) =>
        prisma.$transaction(async (tx) => {
          await tx.$queryRaw`SELECT id FROM swipe_flashes WHERE id = ${id}::uuid FOR UPDATE`;
          const current = await tx.swipeFlash.findUniqueOrThrow({ where: { id } });
          if (current.storageKey === null) return;
          await tx.swipeReport.create({
            data: {
              reporterId: reporter.id,
              reportedId: ana.id,
              flashId: id,
              reason: 'OTHER',
              about: 'FLASH',
            },
          });
          reported.add(id);
        });
      await Promise.all([
        life.expireFlashes(),
        other.expireFlashes(),
        ...rows.map((row) => del(ana, row.id).then((res) => expect(res.status).toBe(204))),
        ...rows.map((row, i) => report(row.id, reporters[i % 2]!)),
      ]);
      expect(reported.size).toBeGreaterThan(0);
      const outcome = [];
      for (const row of rows) {
        const after = (await reload(row.id))!;
        outcome.push({
          held: reported.has(row.id),
          status: after.status,
          // Which file is on disk is what the key must say, whatever became of the Flash.
          keyKept: after.storageKey === row.storageKey,
          fileThere: !(await gone(row.storageKey)),
        });
      }
      for (const one of outcome) expect(one.keyKept).toBe(one.fileThere);
      // A Flash that a report found with its file still has it, and is held.
      const found = outcome.filter((one) => one.held);
      expect(found.map((one) => [one.status, one.fileThere])).toEqual(
        found.map(() => ['HELD', true]),
      );
    });

    it('takes the locks in the order users, profile, Flash: no deadlock with a suspension that locks the profile first', async () => {
      const ana = await member();
      const row = await flash(ana);
      let started!: () => void;
      const hasProfile = new Promise<void>((resolve) => {
        started = resolve;
      });
      // A suspension's order: the profile is changed, then the Flash is read and changed.
      const suspending = prisma.$transaction(
        async (tx) => {
          await tx.swipeProfile.update({
            where: { userId: ana.id },
            data: { suspendedAt: new Date(), suspensionReason: 'test' },
          });
          started();
          await sleep(500);
          await tx.$queryRaw`SELECT id FROM swipe_flashes WHERE id = ${row.id}::uuid FOR UPDATE`;
          await tx.swipeFlash.updateMany({
            where: { id: row.id, status: 'LIVE' },
            data: { status: 'HIDDEN', hiddenCause: 'SUSPENSION' },
          });
        },
        { timeout: 30_000 },
      );
      await hasProfile;
      const deleting = del(ana, row.id);
      const [res] = await Promise.all([deleting, suspending]);
      expect(res.status).toBe(204);
      // The delete waited for the profile, so it saw the hide and ended it the way the table says.
      expect(await reload(row.id)).toMatchObject({
        status: 'EXPIRED',
        hiddenCause: 'SUSPENSION',
        storageKey: null,
      });
    });

    it('does not wait on an account deletion, and answers 404 afterwards', async () => {
      const ana = await member();
      const row = await flash(ana);
      await prisma.user.delete({ where: { id: ana.id } });
      expect((await del(ana, row.id)).status).toBe(404);
      expect(await reload(row.id)).toBeNull();
    });
  });

  // ---- flashCatchUp ------------------------------------------------------------------------------

  describe('flashCatchUp', () => {
    it('releases a HELD Flash at the end of its term and keeps the ones with a case, a preservation or time left', async () => {
      const ana = await member();
      const bea = await member();
      const due = await flash(ana, {
        status: 'HELD',
        endedAt: new Date(Date.now() - FLASH_ROW_KEEP_MS - DAY),
        fileKeepUntil: new Date(Date.now() - HOUR),
      });
      const withCase = await flash(ana, {
        status: 'HELD',
        endedAt: new Date(),
        fileKeepUntil: new Date(Date.now() - HOUR),
      });
      await openReport(withCase, bea, ana);
      const preserved = await flash(ana, {
        status: 'HELD',
        endedAt: new Date(),
        fileKeepUntil: new Date(Date.now() - HOUR),
        preserve: true,
      });
      const early = await flash(ana, {
        status: 'HELD',
        endedAt: new Date(),
        fileKeepUntil: new Date(Date.now() + 5 * DAY),
      });
      const counts = await life.flashCatchUp();
      expect(counts.failed).toBeUndefined();
      expect(await reload(due.id)).toMatchObject({ status: 'EXPIRED', storageKey: null });
      expect(await gone(due.storageKey)).toBe(true);
      for (const row of [withCase, preserved, early]) {
        expect(await reload(row.id)).toMatchObject({ status: 'HELD', storageKey: row.storageKey });
        expect(await gone(row.storageKey)).toBe(false);
      }
    });

    it('gives the 30 days to a HELD Flash that has no term and no case, and leaves the rest', async () => {
      const ana = await member();
      const bea = await member();
      const bare = await flash(ana, { status: 'HELD', endedAt: new Date() });
      const withCase = await flash(ana, { status: 'HELD', endedAt: new Date() });
      await openReport(withCase, bea, ana);
      const preserved = await flash(ana, { status: 'HELD', endedAt: new Date(), preserve: true });
      const before = Date.now();
      await life.flashCatchUp();
      const term = (await reload(bare.id))!.fileKeepUntil!.getTime() - before;
      expect(term).toBeGreaterThan(FLASH_HELD_TERM_MS - 60_000);
      expect(term).toBeLessThan(FLASH_HELD_TERM_MS + 60_000);
      expect((await reload(withCase.id))?.fileKeepUntil).toBeNull();
      expect((await reload(preserved.id))?.fileKeepUntil).toBeNull();
    });

    it('clears the due keep date of a REMOVED Flash and removes its file', async () => {
      const ana = await member();
      const row = await flash(ana, {
        status: 'REMOVED',
        endedAt: new Date(),
        fileKeepUntil: new Date(Date.now() - HOUR),
      });
      await life.flashCatchUp();
      expect(await reload(row.id)).toMatchObject({ storageKey: null });
      expect(await gone(row.storageKey)).toBe(true);
    });

    it('deletes a stray file older than an hour, and never one a row points to, whatever its status', async () => {
      const ana = await member();
      const stray = await storage.write(Buffer.from('stray'));
      const held = await flash(ana, { status: 'HELD', endedAt: new Date() });
      const live = await flash(ana);
      const later = new Date(Date.now() + 2 * HOUR);
      const removed = await life.sweepOrphans(later);
      expect(removed).toBeGreaterThanOrEqual(1);
      expect(await gone(stray)).toBe(true);
      expect(await gone(held.storageKey)).toBe(false);
      expect(await gone(live.storageKey)).toBe(false);
    });

    it('leaves a file younger than an hour: it may be a publish under way', async () => {
      const young = await storage.write(Buffer.from('being published'));
      const justUnder = new Date(Date.now() + 59 * 60 * 1000);
      expect(await life.sweepOrphans(justUnder)).toBe(0);
      expect(await gone(young)).toBe(false);
      const counts = await life.flashCatchUp();
      expect(counts.orphans).toBeUndefined();
      expect(await gone(young)).toBe(false);
      expect(await life.sweepOrphans(new Date(Date.now() + 61 * 60 * 1000))).toBeGreaterThanOrEqual(
        1,
      );
      expect(await gone(young)).toBe(true);
    });

    it('deletes the files of a deleted account, which its rows left behind', async () => {
      const ana = await member();
      const rows = [await flash(ana), await flash(ana, { status: 'HELD', endedAt: new Date() })];
      await prisma.user.delete({ where: { id: ana.id } });
      expect(
        await prisma.swipeFlash.count({ where: { id: { in: rows.map((row) => row.id) } } }),
      ).toBe(0);
      for (const row of rows) expect(await gone(row.storageKey)).toBe(false);
      await life.sweepOrphans(new Date(Date.now() + 2 * HOUR));
      for (const row of rows) expect(await gone(row.storageKey)).toBe(true);
    });

    it('is bounded: one run deletes at most 1000 stray files', async () => {
      const keys = await Promise.all(
        Array.from({ length: 5 }, () => storage.write(Buffer.from('x'))),
      );
      const later = new Date(Date.now() + 2 * HOUR);
      const first = await life.sweepOrphans(later);
      expect(first).toBeLessThanOrEqual(ORPHAN_MAX_PER_RUN);
      for (const key of keys) expect(await gone(key)).toBe(true);
    });

    it('does not throw when the folder cannot be read', async () => {
      vi.spyOn(storage, 'list').mockRejectedValueOnce(new Error('no folder'));
      await expect(life.flashCatchUp()).resolves.toBeDefined();
    });
  });

  // ---- socialCleanup -----------------------------------------------------------------------------

  describe('socialCleanup', () => {
    it('deletes the rows that ended 30 days ago with no file, no case and no preservation, and nothing else', async () => {
      const ana = await member();
      const bea = await member();
      const old = (extra: FlashData = {}) =>
        flash(ana, {
          status: 'EXPIRED',
          file: false,
          endedAt: new Date(Date.now() - FLASH_ROW_KEEP_MS - DAY),
          expiresAt: new Date(Date.now() - FLASH_ROW_KEEP_MS - DAY),
          ...extra,
        });
      const due = await old();
      const dueRemoved = await old({ status: 'REMOVED' });
      const noEndDate = await old({ endedAt: null });
      const young = await old({
        endedAt: new Date(Date.now() - 29 * DAY),
        expiresAt: new Date(Date.now() - 29 * DAY),
      });
      const withFile = await old({ file: true });
      const withCase = await old();
      await openReport(withCase, bea, ana);
      const withTakedown = await old();
      await openTakedown(withTakedown);
      const preserved = await old({ preserve: true });
      const held = await old({ status: 'HELD' });
      const closed = await old();
      const decided = await prisma.swipeReport.create({
        data: {
          reporterId: bea.id,
          reportedId: ana.id,
          flashId: closed.id,
          reason: 'OTHER',
          about: 'FLASH',
          status: 'DISMISSED',
        },
      });

      const counts = await life.socialCleanup();
      expect(counts.failed).toBeUndefined();
      for (const row of [due, dueRemoved, noEndDate, closed])
        expect(await reload(row.id)).toBeNull();
      for (const row of [young, withFile, withCase, withTakedown, preserved, held]) {
        expect([row.id, (await reload(row.id)) !== null]).toEqual([row.id, true]);
      }
      // The decided report outlives its Flash, with the mark of what it was about.
      expect(await prisma.swipeReport.findUnique({ where: { id: decided.id } })).toMatchObject({
        flashId: null,
        about: 'FLASH',
      });
      await life.socialCleanup();
      expect((await reload(young.id)) !== null).toBe(true);
    });
  });

  // ---- Who is listed: borders and the viewer ------------------------------------------------------

  describe('who is listed, to the letter', () => {
    it('applies the viewer age range at both ends', async () => {
      await setStage('FLASH', 'EVERYONE');
      const year = new Date().getUTCFullYear();
      const young = await flash(await member({ birthYear: year - 21 }));
      const exactMax = await flash(await member({ birthYear: year - 30 }));
      const exactMin = await flash(await member({ birthYear: year - 25 }));
      const tooOld = await flash(await member({ birthYear: year - 31 }));
      const tooYoung = await flash(await member({ birthYear: year - 24 }));
      const viewer = await member({ ageMin: 25, ageMax: 30 });
      const ids = await circleIds(viewer);
      expect(ids).toEqual(expect.arrayContaining([exactMax.id, exactMin.id]));
      for (const row of [young, tooOld, tooYoung]) expect(ids).not.toContain(row.id);
    });

    it('counts no photo at all: an owner whose photos are pending, hidden or rejected is listed', async () => {
      await setStage('FLASH', 'EVERYONE');
      const viewer = await member();
      const owners = [
        await member({ photo: false }),
        await member({ photo: false }),
        await member({ photo: false }),
      ];
      const status = ['PENDING', 'HIDDEN', 'REJECTED'] as const;
      const rows = [];
      for (const [i, owner] of owners.entries()) {
        await prisma.swipePhoto.create({
          data: {
            ref: `Z${i}${randomUUID().replaceAll('-', '').slice(0, 6).toUpperCase()}`,
            ownerId: owner.id,
            storageKey: `${randomUUID()}.webp`,
            width: 1,
            height: 1,
            hash: 'f0f0f0f00f0f0f0f',
            status: status[i]!,
          },
        });
        rows.push(await flash(owner));
      }
      const ids = await circleIds(viewer);
      for (const row of rows) expect(ids).toContain(row.id);
    });

    it('lists a Flash up to its last instant and not at it', async () => {
      const owner = await member();
      const viewer = await member();
      const row = await flash(owner);
      const idsAt = async (at: Date) =>
        (await life.circles(viewer.id, at)).items.map((item) => item.id);
      expect(await idsAt(new Date(row.expiresAt.getTime() - 1))).toContain(row.id);
      expect(await idsAt(row.expiresAt)).not.toContain(row.id);
    });

    it('lets a suspension go at the very instant it ends, as the gate does', async () => {
      const until = new Date(Date.now() + 10 * HOUR);
      const owner = await member();
      await prisma.swipeProfile.update({
        where: { userId: owner.id },
        data: { suspendedAt: new Date(), suspendedUntil: until, suspensionReason: 'test' },
      });
      const viewer = await member();
      const row = await flash(owner);
      const idsAt = async (at: Date) =>
        (await life.circles(viewer.id, at)).items.map((item) => item.id);
      expect(await idsAt(new Date(until.getTime() - 1))).not.toContain(row.id);
      expect(await idsAt(until)).toContain(row.id);
    });

    it('answers 403 to a viewer who is deactivated or has a shared suspension in force', async () => {
      await setStage('FLASH', 'EVERYONE');
      const suspended = await member();
      await prisma.adultSuspension.create({
        data: { userId: suspended.id, category: 'MINOR', sourceApp: 'SWIPE', reason: 'test' },
      });
      const inactive = await member({ active: false });
      const free = await member();
      await prisma.adultSuspension.create({
        data: {
          userId: free.id,
          category: 'MINOR',
          sourceApp: 'SWIPE',
          reason: 'test',
          liftedAt: new Date(),
        },
      });
      expect((await circles(suspended)).status).toBe(403);
      expect((await circles(inactive)).status).toBe(403);
      expect((await circles(free)).status).toBe(200);
    });
  });

  // ---- A suspension is not a lost standing ---------------------------------------------------------

  describe('a suspension and the standing end', () => {
    it('keeps the Flash and its file under a real serious suspension, which also withdraws the verification', async () => {
      const owner = await member();
      const row = await flash(owner);
      await app.get(AdultSafetyService).suspend(adminUser(admin), owner.id, {
        category: 'MINOR',
        sourceApp: 'SWIPE',
        reason: 'test',
        duration: 'permanent',
      });
      // What the real suspension did: the verification is gone and the profile is suspended.
      expect(
        (await prisma.adultVerification.findUnique({ where: { userId: owner.id } }))?.status,
      ).toBe('NONE');
      expect(
        (await prisma.swipeProfile.findUnique({ where: { userId: owner.id } }))?.suspendedAt,
      ).not.toBeNull();
      const repository = app.get(SwipeFlashLifeRepository);
      expect(await repository.lostStanding(new Date(), 5000, [])).not.toContain(row.id);
      expect(await repository.settle(row.id, { kind: 'LOST_STANDING' })).toMatchObject({
        found: true,
        changed: false,
        status: 'HELD',
      });
      await life.expireFlashes();
      expect(await reload(row.id)).toMatchObject({ status: 'HELD', storageKey: row.storageKey });
      expect(await gone(row.storageKey)).toBe(false);
    });

    it('keeps it for a Swipe suspension alone and for a shared one with the verification withdrawn: in the query and under the lock, each by itself', async () => {
      const swipeOnly = await member({ suspended: true, verified: false });
      const shared = await member();
      await prisma.adultSuspension.create({
        data: { userId: shared.id, category: 'ILLEGAL', sourceApp: 'SWIPE', reason: 'test' },
      });
      await prisma.adultVerification.update({
        where: { userId: shared.id },
        data: { status: 'NONE' },
      });
      const rows = [await flash(swipeOnly), await flash(shared)];
      const repository = app.get(SwipeFlashLifeRepository);
      // The query does not offer them, whichever of the two facts is the only one there is...
      const offered = await repository.lostStanding(new Date(), 5000, []);
      for (const row of rows) expect(offered).not.toContain(row.id);
      // ...and the lock does not end them either, if they were offered by a stale read.
      await prisma.swipeProfile.update({
        where: { userId: shared.id },
        data: { suspendedAt: null, suspensionReason: null },
      });
      for (const row of rows) {
        expect(await repository.settle(row.id, { kind: 'LOST_STANDING' })).toMatchObject({
          found: true,
          changed: false,
          status: 'LIVE',
        });
      }
      await life.expireFlashes();
      for (const row of rows) {
        expect(await reload(row.id)).toMatchObject({ status: 'LIVE', storageKey: row.storageKey });
        expect(await gone(row.storageKey)).toBe(false);
      }
    });

    it('ends it by standing once the suspension is over and the nickname did not come back; the badge never mattered', async () => {
      const unverified = await member({ verified: false });
      const kept = await flash(unverified);
      await prisma.adultSuspension.create({
        data: {
          userId: unverified.id,
          category: 'MINOR',
          sourceApp: 'SWIPE',
          reason: 'test',
          until: new Date(Date.now() - HOUR),
        },
      });
      const owner = await member({ nickname: false });
      await prisma.adultSuspension.create({
        data: {
          userId: owner.id,
          category: 'MINOR',
          sourceApp: 'SWIPE',
          reason: 'test',
          until: new Date(Date.now() - HOUR),
        },
      });
      const row = await flash(owner);
      await life.expireFlashes();
      expect(await reload(row.id)).toMatchObject({
        status: 'EXPIRED',
        endReason: 'STANDING',
        storageKey: null,
      });
      expect(await reload(kept.id)).toMatchObject({ status: 'LIVE', storageKey: kept.storageKey });
    });
  });

  // ---- A job is bounded and nothing starves it ---------------------------------------------------

  describe('a job is bounded, and what can never finish does not starve the rest', () => {
    const LOTS = JOB_BATCH * JOB_MAX_BATCHES;

    it('releases the one HELD Flash that can go behind a thousand with an open case', async () => {
      const owner = await member();
      const reporter = await member();
      const stuck = await many(owner, LOTS, {
        status: 'HELD',
        endedAt: new Date(),
        fileKeepUntil: new Date(Date.now() - HOUR),
        createdAt: new Date(Date.now() - 40 * HOUR),
      });
      await reportAll(stuck, reporter, owner);
      const [normal] = await many(owner, 1, {
        status: 'HELD',
        endedAt: new Date(),
        fileKeepUntil: new Date(Date.now() - HOUR),
      });
      const counts = await life.flashCatchUp();
      expect(counts.released).toBe(1);
      expect((await reload(normal!))?.status).toBe('EXPIRED');
      expect(await prisma.swipeFlash.count({ where: { id: { in: stuck }, status: 'HELD' } })).toBe(
        LOTS,
      );
    });

    it('clears the one file that can go behind a thousand REMOVED ones with an open case', async () => {
      const owner = await member();
      const reporter = await member();
      // A key each, with no file under it: what a stuck row looks like.
      const stuck = await many(
        owner,
        LOTS,
        { status: 'REMOVED', endedAt: new Date(), createdAt: new Date(Date.now() - 40 * HOUR) },
        true,
      );
      await reportAll(stuck, reporter, owner);
      const normal = await flash(owner, { status: 'EXPIRED', endedAt: new Date() });
      await life.expireFlashes();
      expect(await reload(normal.id)).toMatchObject({ storageKey: null });
      expect(await gone(normal.storageKey)).toBe(true);
      expect(
        await prisma.swipeFlash.count({ where: { id: { in: stuck }, storageKey: { not: null } } }),
      ).toBe(LOTS);
    });

    it('deletes the one old row that can go behind a thousand with an open case', async () => {
      const owner = await member();
      const reporter = await member();
      const old = new Date(Date.now() - FLASH_ROW_KEEP_MS - 5 * DAY);
      const stuck = await many(owner, LOTS, {
        status: 'EXPIRED',
        endedAt: old,
        expiresAt: old,
        createdAt: new Date(old.getTime() - DAY),
      });
      await reportAll(stuck, reporter, owner);
      const [normal] = await many(owner, 1, {
        status: 'EXPIRED',
        endedAt: new Date(old.getTime() + HOUR),
        expiresAt: new Date(old.getTime() + HOUR),
      });
      const counts = await life.socialCleanup();
      expect(counts.rows).toBe(1);
      expect(await reload(normal!)).toBeNull();
      expect(await prisma.swipeFlash.count({ where: { id: { in: stuck } } })).toBe(LOTS);
    });

    it('does not ask again, for an hour, for a thousand rows that fail, so the next run reaches the one that does not', async () => {
      const owner = await member();
      const failing = await many(owner, LOTS, {
        expiresAt: new Date(Date.now() - 5 * HOUR),
        createdAt: new Date(Date.now() - 30 * HOUR),
      });
      const [normal] = await many(owner, 1, { expiresAt: new Date(Date.now() - HOUR) });
      const repository = app.get(SwipeFlashLifeRepository);
      const original = repository.settle.bind(repository);
      const stuck = new Set(failing);
      const calls: string[] = [];
      vi.spyOn(repository, 'settle').mockImplementation(async (id, step, options) => {
        calls.push(id);
        if (stuck.has(id)) throw new Error('cannot finish');
        return original(id, step, options);
      });
      const error = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      const first = await life.expireFlashes();
      expect(first.failed).toBe(LOTS);
      expect((await reload(normal!))?.status).toBe('LIVE');
      expect(error).toHaveBeenCalledTimes(LOTS);
      calls.length = 0;
      error.mockClear();
      const second = await life.expireFlashes();
      expect(second.ended).toBe(1);
      expect(second.failed).toBeUndefined();
      expect(calls).toEqual([normal]);
      expect(error).not.toHaveBeenCalled();
      expect((await reload(normal!))?.status).toBe('EXPIRED');
      // An hour later they are asked for again, once each.
      calls.length = 0;
      const third = await life.expireFlashes(new Date(Date.now() + 61 * 60 * 1000));
      expect(third.failed).toBe(LOTS);
      expect(calls).toHaveLength(LOTS);
    });

    it.each([LOTS + 1, LOTS + JOB_BATCH + 1])(
      'ends %i due Flashes in runs of at most %i',
      async (total) => {
        const owner = await member();
        await many(owner, total, { expiresAt: new Date(Date.now() - HOUR) });
        const first = await life.expireFlashes();
        expect(first.ended).toBe(LOTS);
        const second = await life.expireFlashes();
        expect(second.ended).toBe(total - LOTS);
        expect(
          await prisma.swipeFlash.count({ where: { ownerId: owner.id, status: 'LIVE' } }),
        ).toBe(0);
      },
      240_000,
    );

    it('deletes the oldest stray files first, at most ORPHAN_MAX_PER_RUN a run', async () => {
      const total = ORPHAN_MAX_PER_RUN + 1;
      const keys: string[] = [];
      for (let i = 0; i < total; i += 1) keys.push(await storage.write(Buffer.from('x')));
      // Key 0 is the oldest, a day and a bit; the last is three hours old.
      for (const [i, key] of keys.entries()) {
        const at = new Date(Date.now() - 3 * HOUR - (total - i) * 1000);
        await utimes(storage.path(key), at, at);
      }
      const removed = await life.sweepOrphans(new Date());
      expect(removed).toBe(ORPHAN_MAX_PER_RUN);
      expect(await gone(keys[0])).toBe(true);
      expect(await gone(keys[total - 2])).toBe(true);
      expect(await gone(keys[total - 1])).toBe(false);
      expect(await life.sweepOrphans(new Date())).toBe(1);
      expect(await gone(keys[total - 1])).toBe(true);
    }, 120_000);
  });

  // ---- A phase that fails does not stop the next -------------------------------------------------

  describe('the phases of a job', () => {
    it('still clears the due files when ending the Flashes fails', async () => {
      const owner = await member();
      const row = await flash(owner, { status: 'EXPIRED', endedAt: new Date() });
      const repository = app.get(SwipeFlashLifeRepository);
      vi.spyOn(repository, 'dueEnds').mockRejectedValue(new Error('down'));
      vi.spyOn(repository, 'lostStanding').mockRejectedValue(new Error('down'));
      const error = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      await life.expireFlashes();
      expect(await gone(row.storageKey)).toBe(true);
      expect(error).toHaveBeenCalledTimes(2);
    });

    it('still sweeps the stray files when releasing the HELD ones fails', async () => {
      const stray = await storage.write(Buffer.from('stray'));
      const repository = app.get(SwipeFlashLifeRepository);
      vi.spyOn(repository, 'heldDue').mockRejectedValue(new Error('down'));
      vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      const counts = await life.flashCatchUp(new Date(Date.now() + 2 * HOUR));
      expect(counts.orphans).toBeGreaterThanOrEqual(1);
      expect(await gone(stray)).toBe(true);
    });

    it('says nothing, and keeps no zero, when a run finds nothing to do', async () => {
      const log = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
      const counts = await life.flashCatchUp();
      expect(counts).toEqual({});
      expect(log).not.toHaveBeenCalled();
    });

    it('logs a folder that cannot be read instead of taking it for an empty one, and goes on', async () => {
      // The folder of the Flash files is a file: unreadable on every system (ENOTDIR).
      const broken = await mkdtemp(join(tmpdir(), 'neoqlick-flashlife-broken-'));
      await writeFile(join(broken, 'flash'), 'a file where the folder should be');
      vi.spyOn(app.get(AppConfigService), 'swipeUploadsDir', 'get').mockReturnValue(broken);
      const error = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      await expect(life.flashCatchUp()).resolves.toEqual({});
      expect(error.mock.calls.map(([message]) => String(message))).toEqual([
        expect.stringContaining('orphans failed'),
      ]);
    });

    it('takes a folder that does not exist for an empty one', async () => {
      vi.spyOn(app.get(AppConfigService), 'swipeUploadsDir', 'get').mockReturnValue(
        join(uploads, 'missing'),
      );
      const error = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      expect(await life.sweepOrphans(new Date())).toBe(0);
      expect(error).not.toHaveBeenCalled();
    });
  });

  // ---- More of the transitions ----------------------------------------------------------------------

  describe('more of the transitions', () => {
    it('lets the file go when the takedown is decided: only an open one keeps it', async () => {
      const ana = await member();
      const closed = await flash(ana);
      await prisma.swipeTakedown.create({
        data: {
          email: `takedown-${tag}@neoqlick.test`,
          reason: 'OTHER',
          details: 'test',
          flashId: closed.id,
          status: 'CLOSED',
        },
      });
      const removed = await flash(ana);
      await prisma.swipeTakedown.create({
        data: {
          email: `takedown-${tag}@neoqlick.test`,
          reason: 'OTHER',
          details: 'test',
          flashId: removed.id,
          status: 'REMOVED',
        },
      });
      for (const row of [closed, removed]) {
        expect((await del(ana, row.id)).status).toBe(204);
        expect(await reload(row.id)).toMatchObject({ status: 'EXPIRED', storageKey: null });
        expect(await gone(row.storageKey)).toBe(true);
      }
    });

    it('gives the term to a HELD Flash with no term and no case, and to nothing else', async () => {
      const ana = await member();
      const bea = await member();
      const repository = app.get(SwipeFlashLifeRepository);
      const at = new Date();
      const bare = await flash(ana, { status: 'HELD', endedAt: at });
      const withCase = await flash(ana, { status: 'HELD', endedAt: at });
      await openReport(withCase, bea, ana);
      const kept = await flash(ana, { status: 'HELD', endedAt: at, preserve: true });
      const termed = await flash(ana, {
        status: 'HELD',
        endedAt: at,
        fileKeepUntil: new Date(at.getTime() + HOUR),
      });
      const live = await flash(ana);
      expect(await repository.settle(bare.id, { kind: 'TERM' }, { at })).toMatchObject({
        changed: true,
        status: 'HELD',
      });
      expect((await reload(bare.id))?.fileKeepUntil).toEqual(
        new Date(at.getTime() + FLASH_HELD_TERM_MS),
      );
      for (const row of [withCase, kept, termed, live]) {
        expect(await repository.settle(row.id, { kind: 'TERM' }, { at })).toMatchObject({
          found: true,
          changed: false,
        });
      }
      expect((await reload(withCase.id))?.fileKeepUntil).toBeNull();
      expect((await reload(kept.id))?.fileKeepUntil).toBeNull();
      expect((await reload(termed.id))?.fileKeepUntil).toEqual(new Date(at.getTime() + HOUR));
    });

    it('takes the time the job was given: ends, and clears, as of that moment', async () => {
      const ana = await member();
      const later = new Date(Date.now() + 6 * HOUR);
      const due = await flash(ana, { expiresAt: new Date(Date.now() + 5 * HOUR) });
      const kept = await flash(ana, {
        status: 'REMOVED',
        endedAt: new Date(),
        fileKeepUntil: new Date(Date.now() + 3 * HOUR),
      });
      await life.expireFlashes();
      expect((await reload(due.id))?.status).toBe('LIVE');
      expect((await reload(kept.id))?.storageKey).toBe(kept.storageKey);
      await life.expireFlashes(later);
      expect(await reload(due.id)).toMatchObject({ status: 'EXPIRED', endedAt: due.expiresAt });
      expect((await reload(kept.id))?.storageKey).toBeNull();
    });

    it('waits for an account deletion under way, then finds no Flash and leaves the file to the sweep', async () => {
      const ana = await member();
      const row = await flash(ana);
      let release!: () => void;
      const released = new Promise<void>((resolve) => {
        release = resolve;
      });
      let locked!: () => void;
      const hasLock = new Promise<void>((resolve) => {
        locked = resolve;
      });
      // An account's deletion: the account row first, the cascade after.
      const deletion = prisma.$transaction(
        async (tx) => {
          await tx.$queryRaw`SELECT id FROM users WHERE id = ${ana.id}::uuid FOR UPDATE`;
          locked();
          await released;
          await tx.user.delete({ where: { id: ana.id } });
        },
        { timeout: 30_000 },
      );
      await hasLock;
      const deleting = life.delete(ana.id, row.id).then(
        () => 'deleted',
        (error: unknown) => (error as { status?: number }).status,
      );
      await sleep(400);
      release();
      await deletion;
      expect(await deleting).toBe(404);
      expect(await gone(row.storageKey)).toBe(false);
      await life.sweepOrphans(new Date(Date.now() + 2 * HOUR));
      expect(await gone(row.storageKey)).toBe(true);
    });

    it('does not deadlock with the deletion of an administrator who reviewed the Flash', async () => {
      const owner = await member();
      const reviewer = await member({ role: Role.ADMIN });
      const row = await flash(owner, { reviewedById: reviewer.id, reviewedAt: new Date() });
      let release!: () => void;
      const released = new Promise<void>((resolve) => {
        release = resolve;
      });
      let started!: () => void;
      const hasStarted = new Promise<void>((resolve) => {
        started = resolve;
      });
      // The deletion sets reviewed_by_id to null on the Flash row and holds it until it commits.
      const deletion = prisma.$transaction(
        async (tx) => {
          await tx.user.delete({ where: { id: reviewer.id } });
          started();
          await released;
        },
        { timeout: 30_000 },
      );
      await hasStarted;
      const deleting = del(owner, row.id);
      const job = life.expireFlashes();
      await sleep(400);
      release();
      const [res] = await Promise.all([deleting, job, deletion]);
      expect(res.status).toBe(204);
      expect(await reload(row.id)).toMatchObject({ status: 'EXPIRED', reviewedById: null });
    });
  });
});

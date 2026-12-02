import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { JwtService } from '@nestjs/jwt';
import { PinoLogger } from 'nestjs-pino';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import * as argon2 from 'argon2';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/app.setup.js';
import { AppConfigService } from '../src/config/app-config.service.js';
import { Role, type SwipeGender } from '../src/generated/prisma/client.js';
import { AccountProfileService } from '../src/modules/auth/account-profile.service.js';
import { SwipeNowRepository } from '../src/modules/swipe/swipe-now.repository.js';
import { SwipeNowService } from '../src/modules/swipe/swipe-now.service.js';
import { SOCIAL_READY } from '../src/modules/swipe/swipe-social.rules.js';
import { SwipeSocialService } from '../src/modules/swipe/swipe-social.service.js';
import { SWIPE_TERMS_VERSION } from '../src/modules/swipe/swipe.schemas.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

const tag = randomUUID().slice(0, 8);
const HOUR = 60 * 60 * 1000;

type Person = { id: string; email: string; auth: { Authorization: string } };

interface Options {
  role?: Role;
  entered?: boolean;
  verified?: boolean;
  nickname?: boolean;
  photo?: 'LIVE' | 'ALBUM' | 'NONE';
  active?: boolean;
  gender?: SwipeGender | null;
  seeking?: SwipeGender[];
  ageMin?: number;
  ageMax?: number;
  birthYear?: number;
  country?: string | null;
  sameCountry?: boolean;
  suspended?: boolean;
}

const api = (app: NestExpressApplication) => request(app.getHttpServer());
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('Now: availability and list (e2e)', () => {
  let app: NestExpressApplication;
  let off: NestExpressApplication;
  let prisma: PrismaService;
  let admin: Person;
  let counter = 0;
  let cityId: string;
  let otherCityId: string;

  async function person(options: Options = {}): Promise<Person> {
    counter += 1;
    const role = options.role ?? Role.CLIENT;
    const email = `e2e-now-${counter}-${tag}@neoqlick.test`;
    const gender = options.gender === undefined ? 'MAN' : options.gender;
    const country = options.country === undefined ? 'ES' : options.country;
    const birthYear = options.birthYear ?? 1990;
    const user = await prisma.user.create({
      data: {
        email,
        name: `Now ${counter}`,
        role,
        passwordHash: 'x',
        username: `now${counter}_${tag}`,
        birthYear,
        adultConfirmedAt: new Date(),
        isActive: options.active ?? true,
        gender,
        country,
      },
    });
    if (options.entered !== false) {
      await prisma.swipeProfile.create({
        data: {
          userId: user.id,
          adultConfirmedAt: new Date(),
          termsVersion: SWIPE_TERMS_VERSION,
          termsAcceptedAt: new Date(),
          nickname: options.nickname === false ? null : `now${counter}_${tag}`,
          gender,
          seeking: options.seeking ?? [],
          ageMin: options.ageMin ?? 18,
          ageMax: options.ageMax ?? 99,
          birthYear,
          country,
          sameCountry: options.sameCountry ?? false,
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
          ref: `N${randomUUID().replaceAll('-', '').slice(0, 7).toUpperCase()}`,
          ownerId: user.id,
          storageKey: `${randomUUID()}.webp`,
          width: 10,
          height: 10,
          hash: 'f0f0f0f00f0f0f0f',
          status: 'LIVE',
          inAlbum: photo === 'ALBUM',
        },
      });
    }
    const token = await app.get(JwtService).signAsync({ sub: user.id, email, name: 'x', role });
    return { id: user.id, email, auth: { Authorization: `Bearer ${token}` } };
  }

  /** Someone who is on in a city, written straight into the table. */
  async function on(
    who: Person,
    extra: { city?: string; minutes?: number; hiddenAt?: Date | null; line?: string | null } = {},
  ) {
    return prisma.swipeAvailability.create({
      data: {
        userId: who.id,
        cityId: extra.city ?? cityId,
        intention: 'DRINK',
        line: extra.line ?? null,
        expiresAt: new Date(Date.now() + (extra.minutes ?? 60) * 60_000),
        hiddenAt: extra.hiddenAt ?? null,
      },
    });
  }

  /** Runs `change` after the early checks, just before the insert: the moment of the race. */
  const beforeInsert = (change: () => Promise<unknown>) => {
    const repository = app.get(SwipeNowRepository);
    const original = repository.start.bind(repository);
    vi.spyOn(repository, 'start').mockImplementationOnce(((...args: Parameters<typeof original>) =>
      change().then(() => original(...args))) as typeof original);
  };

  async function refusedAfter(
    who: Person,
    status: number,
    detail: string,
    change: () => Promise<unknown>,
  ) {
    beforeInsert(change);
    const res = await start(who);
    expect([res.status, res.body.detail]).toEqual([status, detail]);
    expect(await prisma.swipeAvailability.count({ where: { userId: who.id } })).toBe(0);
    return res;
  }

  const profile = (who: Person, body: object) =>
    api(app)
      .put('/v1/swipe/profile')
      .set(who.auth)
      .send({
        gender: 'MAN',
        seeking: [],
        interests: [],
        ageMin: 18,
        ageMax: 99,
        sameCountry: false,
        country: 'ES',
        ...body,
      });

  const start = (who: Person, body: object = {}, target: NestExpressApplication = app) =>
    api(target)
      .put('/v1/swipe/now')
      .set(who.auth)
      .send({ cityId, intention: 'DRINK', minutes: 60, ...body });
  const list = (who: Person, target: NestExpressApplication = app) =>
    api(target).get('/v1/swipe/now').set(who.auth);
  const stop = (who: Person, target: NestExpressApplication = app) =>
    api(target).delete('/v1/swipe/now').set(who.auth);

  /** A transaction on the person's row that commits after `ms`, with the stop sent meanwhile. */
  async function stopDuring(who: Person, work: (tx: PrismaService) => Promise<unknown>) {
    const meanwhile = prisma.$transaction(
      async (tx) => {
        await work(tx as unknown as PrismaService);
        await wait(1200);
      },
      { timeout: 20_000 },
    );
    await wait(300);
    const [, res] = await Promise.all([meanwhile, stop(who)]);
    return res;
  }

  const correct = (who: Person, birthYear: number) =>
    api(app).patch(`/v1/admin/users/${who.id}`).set(admin.auth).send({ birthYear });
  const yearOf = async (who: Person) =>
    (await prisma.user.findUniqueOrThrow({ where: { id: who.id } })).birthYear;

  const stamp = async (who: Person) =>
    (
      await prisma.$queryRaw<
        { at: Date }[]
      >`SELECT updated_at AS at FROM swipe_profiles WHERE user_id = ${who.id}::uuid`
    )[0]!.at.getTime();
  const suspend = (who: Person, category: string) =>
    api(app)
      .post(`/v1/admin/swipe/users/${who.id}/suspend`)
      .set(admin.auth)
      .send({ reason: 'Test', duration: '24h', category });
  const lift = (who: Person) =>
    api(app).delete(`/v1/admin/swipe/users/${who.id}/suspension`).set(admin.auth);
  const rowsOf = (who: Person) => prisma.swipeAvailability.count({ where: { userId: who.id } });
  /** What `PUT /auth/me/username` does: the account row first, the app profiles after a pause. */
  const naming = (who: Person) =>
    prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM users WHERE id = ${who.id}::uuid FOR NO KEY UPDATE`;
        await wait(1800);
        await tx.$queryRaw`SELECT 1 FROM swipe_profiles WHERE user_id = ${who.id}::uuid FOR UPDATE`;
      },
      { timeout: 20_000 },
    );

  const cities = (who: Person) => api(app).get('/v1/swipe/now/cities').set(who.auth);

  /** A viewer who is on, with `count` people on beside them who fit both ways. */
  async function crowd(count: number, options: Options = {}) {
    const viewer = await person(options);
    await on(viewer);
    const others: Person[] = [];
    for (let i = 0; i < count; i += 1) {
      const other = await person();
      await on(other);
      others.push(other);
    }
    return { viewer, others };
  }

  const arrange = () => {
    const config = app.get(AppConfigService);
    vi.spyOn(config, 'socialLaunchOk', 'get').mockReturnValue(['now']);
    vi.spyOn(config, 'disk', 'get').mockReturnValue({ lowBytes: 0, minBytes: 0 });
  };

  /** The switch and the city, set in the tables and the cache dropped. */
  async function setStages(ceiling: string, city: string, id = cityId) {
    await prisma.swipeSocialSwitch.upsert({
      where: { feature: 'NOW' },
      create: { feature: 'NOW', stage: ceiling as 'OFF' },
      update: { stage: ceiling as 'OFF' },
    });
    await prisma.swipeNowCity.update({ where: { id }, data: { stage: city as 'OFF' } });
    (app.get(SwipeSocialService) as unknown as { invalidate(): void }).invalidate();
  }

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(SOCIAL_READY)
      .useValue({ flash: false, now: true })
      .compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({ bufferLogs: true });
    configureApp(app);
    await app.init();
    const shipped = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(SOCIAL_READY)
      .useValue({ flash: false, now: false })
      .compile();
    off = shipped.createNestApplication<NestExpressApplication>({ bufferLogs: true });
    configureApp(off);
    await off.init();

    prisma = app.get(PrismaService);
    arrange();
    cityId = `ES-city-${tag}`;
    otherCityId = `ES-other-${tag}`;
    await prisma.swipeNowCity.createMany({
      data: [
        { id: cityId, countryCode: 'ES', name: `City ${tag}` },
        { id: otherCityId, countryCode: 'ES', name: `Other ${tag}` },
      ],
    });
    admin = await person({ role: Role.ADMIN });
    await setStages('EVERYONE', 'EVERYONE');
    await prisma.swipeNowCity.update({ where: { id: otherCityId }, data: { stage: 'EVERYONE' } });
    (app.get(SwipeSocialService) as unknown as { invalidate(): void }).invalidate();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    arrange();
    // Each test starts with an empty city: who was on in the last one is not part of this one.
    await prisma.swipeAvailability.deleteMany({ where: { cityId: { endsWith: tag } } });
    await setStages('EVERYONE', 'EVERYONE');
  });

  afterAll(async () => {
    if (prisma) {
      const users = await prisma.user.findMany({
        where: { email: { endsWith: `${tag}@neoqlick.test` } },
        select: { id: true },
      });
      await prisma.swipeSocialSwitch.deleteMany({});
      await prisma.swipeNowCity.deleteMany({ where: { id: { endsWith: tag } } });
      await prisma.user.deleteMany({ where: { id: { in: users.map((user) => user.id) } } });
    }
    await app?.close();
    await off?.close();
  });

  describe('while Now is off', () => {
    it('answers 404 to the three routes of the feature, as shipped, and stop still answers', async () => {
      const ana = await person();
      const statuses = [
        (await list(ana, off)).status,
        (await start(ana, {}, off)).status,
        (await api(off).get('/v1/swipe/now/cities').set(ana.auth)).status,
        (await stop(ana, off)).status,
      ];
      expect(statuses).toEqual([404, 404, 404, 204]);
    });

    it('answers 404 for a member at TEAM, and when the city or the ceiling is off', async () => {
      const ana = await person();
      await setStages('TEAM', 'EVERYONE');
      expect([(await list(ana)).status, (await start(ana)).status]).toEqual([404, 404]);
      const team = await start(admin);
      expect(team.status).toBe(200);
      await stop(admin);
      await setStages('EVERYONE', 'OFF');
      expect((await start(ana)).status).toBe(404);
      await setStages('OFF', 'EVERYONE');
      expect((await start(ana)).status).toBe(404);
      expect((await stop(ana)).status).toBe(204);
    });

    it('answers 404 to everything but stop when SWIPE_SOCIAL_KILL lists now, whatever the table says', async () => {
      const crowded = await crowd(5);
      expect((await list(crowded.viewer)).body.items).toHaveLength(5);
      vi.spyOn(app.get(AppConfigService), 'socialKill', 'get').mockReturnValue(['now']);
      (app.get(SwipeSocialService) as unknown as { invalidate(): void }).invalidate();
      const fresh = await person();
      const statuses = [
        (await list(crowded.viewer)).status,
        (await start(fresh)).status,
        (await api(app).get('/v1/swipe/now/cities').set(fresh.auth)).status,
        (await stop(crowded.viewer)).status,
      ];
      expect(statuses).toEqual([404, 404, 404, 204]);
      expect(await prisma.swipeAvailability.count({ where: { userId: crowded.viewer.id } })).toBe(
        0,
      );
    });

    it('answers 404 to a start in a city that is not on the list', async () => {
      const ana = await person();
      expect((await start(ana, { cityId: 'ES-nowhere' })).status).toBe(404);
    });

    it('works out the open cities from the ceiling, the city and the invitations', async () => {
      const social = app.get(SwipeSocialService);
      const member = await person();
      const invited = await person();
      await prisma.swipeSocialInvite.create({ data: { userId: invited.id, feature: 'NOW' } });
      const open = (who: Person) => social.openNowCities({ id: who.id, role: 'CLIENT' });
      const cases: [string, string, boolean, boolean][] = [
        // ceiling, city, member sees it, invited sees it
        ['EVERYONE', 'EVERYONE', true, true],
        ['TEAM', 'EVERYONE', false, false],
        ['EVERYONE', 'TEAM', false, false],
        ['INVITED', 'EVERYONE', false, true],
        ['EVERYONE', 'INVITED', false, true],
        ['OFF', 'EVERYONE', false, false],
        ['EVERYONE', 'OFF', false, false],
      ];
      for (const [ceiling, city, forMember, forInvited] of cases) {
        await setStages(ceiling, city);
        expect([
          ceiling,
          city,
          (await open(member)).includes(cityId),
          (await open(invited)).includes(cityId),
        ]).toEqual([ceiling, city, forMember, forInvited]);
      }
      await prisma.swipeSocialInvite.deleteMany({ where: { userId: invited.id } });
    });

    it('lists only the cities open to the caller', async () => {
      const ana = await person();
      await prisma.swipeNowCity.update({ where: { id: otherCityId }, data: { stage: 'TEAM' } });
      (app.get(SwipeSocialService) as unknown as { invalidate(): void }).invalidate();
      const res = await api(app).get('/v1/swipe/now/cities').set(ana.auth);
      const ids = (res.body.items as { id: string }[]).map((city) => city.id);
      expect(ids).toContain(cityId);
      expect(ids).not.toContain(otherCityId);
      expect(
        (res.body.items as { id: string; name: string; countryCode: string }[]).find(
          (city) => city.id === cityId,
        ),
      ).toEqual({
        id: cityId,
        name: expect.any(String),
        countryCode: 'ES',
      });
      await prisma.swipeNowCity.update({ where: { id: otherCityId }, data: { stage: 'EVERYONE' } });
    });

    it('lets stop work whatever the standing: old terms, suspended, no profile', async () => {
      const oldTerms = await person();
      await on(oldTerms);
      await prisma.swipeProfile.update({
        where: { userId: oldTerms.id },
        data: { termsVersion: 'old' },
      });
      const suspended = await person({ suspended: true });
      await on(suspended);
      const none = await person({ entered: false });
      expect([
        (await stop(oldTerms)).status,
        (await stop(suspended)).status,
        (await stop(none)).status,
      ]).toEqual([204, 204, 204]);
      expect(
        await prisma.swipeAvailability.count({
          where: { userId: { in: [oldTerms.id, suspended.id] } },
        }),
      ).toBe(0);
    });
  });

  describe('starting', () => {
    it('answers the availability, with a handle that is not the user id, and keeps no position', async () => {
      const ana = await person();
      const res = await start(ana, { intention: 'WALK', line: ' coffee later ', minutes: 120 });
      expect(res.status).toBe(200);
      expect(res.body).toEqual({
        id: expect.any(String),
        cityId,
        intention: 'WALK',
        line: 'coffee later',
        expiresAt: expect.any(String),
      });
      expect(res.body.id).not.toBe(ana.id);
      const row = await prisma.swipeAvailability.findUniqueOrThrow({ where: { userId: ana.id } });
      expect(row.expiresAt.getTime() - row.startedAt.getTime()).toBe(120 * 60_000);
      expect(Object.keys(row).toSorted()).toEqual([
        'cityId',
        'expiresAt',
        'hiddenAt',
        'id',
        'intention',
        'line',
        'reviewedAt',
        'startedAt',
        'userId',
      ]);
    });

    it('answers 400 to any position and stores nothing', async () => {
      const ana = await person();
      const statuses = [
        (await start(ana, { lat: 40.4, lng: -3.7 })).status,
        (await start(ana, { latitude: 40.4 })).status,
        (await start(ana, { coords: { lat: 1, lng: 2 } })).status,
        (await start(ana, { minutes: 90 })).status,
        (await start(ana, { intention: 'BAR' })).status,
      ];
      expect(statuses).toEqual([400, 400, 400, 400, 400]);
      expect(await prisma.swipeAvailability.count({ where: { userId: ana.id } })).toBe(0);
    });

    it('answers 400 to contact details in the line, whatever the spelling', async () => {
      const ana = await person();
      const lines = [
        'call 612 345 678',
        'me@example.com',
        'my insta',
        'www.example.com',
        '@someone_1',
      ];
      const statuses: number[] = [];
      for (const line of lines) statuses.push((await start(ana, { line })).status);
      expect(statuses).toEqual([400, 400, 400, 400, 400]);
      expect(await prisma.swipeAvailability.count({ where: { userId: ana.id } })).toBe(0);
    });

    it('answers 403, 409 for those who may not, and writes nothing', async () => {
      const cases: [Options, number][] = [
        [{ photo: 'NONE' }, 403],
        [{ photo: 'ALBUM' }, 403],
        [{ nickname: false }, 403],
        [{ active: false }, 403],
        [{ suspended: true }, 403],
        [{ entered: false }, 409],
      ];
      for (const [options, status] of cases) {
        const who = await person(options);
        expect([JSON.stringify(options), (await start(who)).status]).toEqual([
          JSON.stringify(options),
          status,
        ]);
        expect(await prisma.swipeAvailability.count({ where: { userId: who.id } })).toBe(0);
      }
      const old = await person();
      await prisma.swipeProfile.update({
        where: { userId: old.id },
        data: { termsVersion: 'old' },
      });
      expect((await start(old)).status).toBe(409);
    });

    it('starts for someone with no verification, a waiting one or a withdrawn one', async () => {
      for (const status of [null, 'PENDING', 'REJECTED'] as const) {
        const who = await person({ verified: false });
        if (status) {
          await prisma.adultVerification.create({
            data: { userId: who.id, status, sourceApp: 'SWIPE' },
          });
        }
        const res = await start(who);
        expect([status, res.status]).toEqual([status, 200]);
        expect(await prisma.swipeAvailability.count({ where: { userId: who.id } })).toBe(1);
      }
    });

    it('answers 403 while a MINOR report about the person is open, with a generic answer', async () => {
      const ana = await person();
      const other = await person();
      await prisma.swipeReport.create({
        data: { reporterId: other.id, reportedId: ana.id, reason: 'MINOR' },
      });
      const res = await start(ana);
      expect([res.status, res.body.detail]).toEqual([403, 'Publishing is not available']);
    });

    it('answers 409 when already on, and again after a stop it starts', async () => {
      const ana = await person();
      expect((await start(ana)).status).toBe(200);
      expect((await start(ana)).status).toBe(409);
      expect((await stop(ana)).status).toBe(204);
      expect(await prisma.swipeAvailability.count({ where: { userId: ana.id } })).toBe(0);
      expect((await start(ana)).status).toBe(200);
    });

    it('deletes a stale row in the same transaction, whether the job ran or not', async () => {
      const ana = await person();
      const stale = await prisma.swipeAvailability.create({
        data: {
          userId: ana.id,
          cityId,
          intention: 'CHAT',
          line: 'old line',
          startedAt: new Date(Date.now() - 3 * HOUR),
          expiresAt: new Date(Date.now() - HOUR),
        },
      });
      expect((await list(ana)).body).toEqual({ mine: null, waiting: false, items: [] });
      const res = await start(ana);
      expect(res.status).toBe(200);
      const rows = await prisma.swipeAvailability.findMany({ where: { userId: ana.id } });
      expect(rows).toHaveLength(1);
      expect(rows[0]?.id).not.toBe(stale.id);
      expect(rows[0]?.line).toBeNull();
    });

    it('answers 409 while a row hidden by the team stands, and stop blanks only its line', async () => {
      const ana = await person();
      await on(ana, { hiddenAt: new Date(), line: 'a line' });
      const again = await start(ana);
      expect([again.status, again.body.detail]).toEqual([
        409,
        'You cannot start again until your last availability has ended',
      ]);
      expect((await list(ana)).body).toEqual({ mine: null, waiting: false, items: [] });
      expect((await stop(ana)).status).toBe(204);
      const row = await prisma.swipeAvailability.findUniqueOrThrow({ where: { userId: ana.id } });
      expect([row.line, row.hiddenAt === null]).toEqual([null, false]);
      expect((await start(ana)).status).toBe(409);
    });

    it('allows 3 starts a day: the 4th answers 429, and the counter forgets after 24 hours', async () => {
      const ana = await person();
      const statuses: number[] = [];
      for (let i = 0; i < 3; i += 1) {
        statuses.push((await start(ana)).status);
        await stop(ana);
      }
      const fourth = await start(ana);
      expect([...statuses, fourth.status]).toEqual([200, 200, 200, 429]);
      expect(await prisma.swipeAvailability.count({ where: { userId: ana.id } })).toBe(0);
      const before = await prisma.swipeProfile.findUniqueOrThrow({ where: { userId: ana.id } });
      expect(before.nowStartedToday).toBe(3);
      // Without the job: a count older than a day is no count when a start reads it.
      await prisma.swipeProfile.update({
        where: { userId: ana.id },
        data: { nowCountSince: new Date(Date.now() - 25 * HOUR) },
      });
      expect((await start(ana)).status).toBe(200);
      expect(
        (await prisma.swipeProfile.findUniqueOrThrow({ where: { userId: ana.id } }))
          .nowStartedToday,
      ).toBe(1);
    });

    it('stops cleanly when the expiry job deletes the row in between', async () => {
      const ana = await person();
      await on(ana, { line: 'a line' });
      const res = await stopDuring(ana, (tx) =>
        tx.swipeAvailability.deleteMany({ where: { userId: ana.id } }),
      );
      expect(res.status).toBe(204);
      expect(await prisma.swipeAvailability.count({ where: { userId: ana.id } })).toBe(0);
    }, 30_000);

    it('keeps the row the team hides while the stop is under way, and blanks the line', async () => {
      const ana = await person();
      await on(ana, { line: 'a line' });
      const res = await stopDuring(ana, (tx) =>
        tx.swipeAvailability.update({ where: { userId: ana.id }, data: { hiddenAt: new Date() } }),
      );
      expect(res.status).toBe(204);
      const row = await prisma.swipeAvailability.findUniqueOrThrow({ where: { userId: ana.id } });
      expect([row.line, row.hiddenAt === null]).toEqual([null, false]);
    }, 30_000);

    it('stops twice, and with nothing to stop, always with 204', async () => {
      const ana = await person();
      await on(ana);
      expect([(await stop(ana)).status, (await stop(ana)).status]).toEqual([204, 204]);
      const parallel = await Promise.all([stop(ana), stop(ana), stop(ana)]);
      expect(parallel.map((res) => res.status)).toEqual([204, 204, 204]);
    });

    it('lets a start and the expiry job meet on a stale row: the start wins, once', async () => {
      const ana = await person();
      await prisma.swipeAvailability.create({
        data: { userId: ana.id, cityId, intention: 'CHAT', expiresAt: new Date(Date.now() - 1000) },
      });
      const [res] = await Promise.all([start(ana), app.get(SwipeNowService).tidy()]);
      expect(res.status).toBe(200);
      const rows = await prisma.swipeAvailability.findMany({ where: { userId: ana.id } });
      expect(rows.map((row) => row.id)).toEqual([res.body.id]);
    });

    it('lets a start and the counter job meet on an old counter: the start counts from one', async () => {
      const ana = await person();
      await prisma.swipeProfile.update({
        where: { userId: ana.id },
        data: { nowStartedToday: 3, nowCountSince: new Date(Date.now() - 25 * HOUR) },
      });
      const [res] = await Promise.all([start(ana), app.get(SwipeNowService).tidy()]);
      expect(res.status).toBe(200);
      const counted = await prisma.swipeProfile.findUniqueOrThrow({ where: { userId: ana.id } });
      expect(counted.nowStartedToday).toBe(1);
      expect(counted.nowCountSince).not.toBeNull();
    });

    it('clears old counters and ended rows when the job runs, and only those', async () => {
      const old = await person();
      const fresh = await person();
      await prisma.swipeProfile.update({
        where: { userId: old.id },
        data: { nowStartedToday: 2, nowCountSince: new Date(Date.now() - 25 * HOUR) },
      });
      await prisma.swipeProfile.update({
        where: { userId: fresh.id },
        data: { nowStartedToday: 2, nowCountSince: new Date(Date.now() - HOUR) },
      });
      const ended = await person();
      const live = await person();
      await prisma.swipeAvailability.create({
        data: {
          userId: ended.id,
          cityId,
          intention: 'CHAT',
          expiresAt: new Date(Date.now() - 1000),
          hiddenAt: new Date(),
        },
      });
      await on(live);
      await app.get(SwipeNowService).tidy();
      const startsOf = async (who: Person) =>
        (await prisma.swipeProfile.findUniqueOrThrow({ where: { userId: who.id } }))
          .nowStartedToday;
      expect([await startsOf(old), await startsOf(fresh)]).toEqual([null, 2]);
      expect(await prisma.swipeAvailability.count({ where: { userId: ended.id } })).toBe(0);
      expect(await prisma.swipeAvailability.count({ where: { userId: live.id } })).toBe(1);
    });

    it('lets one of five parallel starts through, and counts it once', async () => {
      const ana = await person();
      const results = await Promise.all(Array.from({ length: 5 }, () => start(ana)));
      expect(results.map((res) => res.status).toSorted()).toEqual([200, 409, 409, 409, 409]);
      expect(await prisma.swipeAvailability.count({ where: { userId: ana.id } })).toBe(1);
      expect(
        (await prisma.swipeProfile.findUniqueOrThrow({ where: { userId: ana.id } }))
          .nowStartedToday,
      ).toBe(1);
    });
  });

  describe('what lands while a start is under way', () => {
    it('refuses when the person is suspended in the meantime', async () => {
      const ana = await person();
      const res = await refusedAfter(ana, 403, 'Your account is suspended', () =>
        prisma.swipeProfile.update({
          where: { userId: ana.id },
          data: { suspendedAt: new Date(), suspensionReason: 'test' },
        }),
      );
      expect(res.body.detail).toBe('Your account is suspended');
    });

    it('refuses with the generic answer when a MINOR report lands in the meantime', async () => {
      const ana = await person();
      const other = await person();
      const res = await refusedAfter(ana, 403, 'Publishing is not available', () =>
        prisma.swipeReport.create({
          data: { reporterId: other.id, reportedId: ana.id, reason: 'MINOR' },
        }),
      );
      expect(res.body.detail).toBe('Publishing is not available');
      expect(
        (await prisma.swipeProfile.findUniqueOrThrow({ where: { userId: ana.id } }))
          .nowStartedToday,
      ).toBeNull();
    });

    it('refuses when the account is deleted in the meantime, and the badge withdrawn in the meantime refuses nothing', async () => {
      const badge = await person();
      const gone = await person();
      beforeInsert(() =>
        prisma.adultVerification.update({ where: { userId: badge.id }, data: { status: 'NONE' } }),
      );
      expect((await start(badge)).status).toBe(200);
      const refused = await refusedAfter(gone, 403, 'Publishing is not available', () =>
        prisma.user.delete({ where: { id: gone.id } }),
      );
      expect(refused.status).toBe(403);
    });

    it('does not wait on an account deletion in the opposite order: a clean refusal', async () => {
      const ana = await person();
      const deletion = prisma.$transaction(
        async (tx) => {
          await tx.$queryRaw`SELECT id FROM users WHERE id = ${ana.id}::uuid FOR UPDATE`;
          await wait(2000);
          await tx.$queryRaw`SELECT 1 FROM swipe_profiles WHERE user_id = ${ana.id}::uuid FOR UPDATE`;
          await tx.user.delete({ where: { id: ana.id } });
        },
        { timeout: 20_000 },
      );
      await wait(300);
      const [deleted, res] = await Promise.all([deletion.then(() => 'done'), start(ana)]);
      expect([deleted, res.status]).toEqual(['done', 403]);
      expect(await prisma.swipeAvailability.count({ where: { userId: ana.id } })).toBe(0);
    }, 30_000);
  });

  describe('the list', () => {
    it('is empty and not waiting for someone who is not on', async () => {
      const ana = await person();
      const res = await list(ana);
      expect([res.status, res.body]).toEqual([200, { mine: null, waiting: false, items: [] }]);
    });

    it('answers the entry and standing statuses before anything else', async () => {
      expect((await list(await person({ entered: false }))).status).toBe(409);
      // no badge is no reason; a person who is not on gets the empty list.
      expect((await list(await person({ verified: false }))).status).toBe(200);
      expect((await list(await person({ suspended: true }))).status).toBe(403);
    });

    it('waits under 5 people who fit, and shows them from 5, with no age and no user id', async () => {
      const four = await crowd(4);
      const waiting = await list(four.viewer);
      expect([waiting.body.waiting, waiting.body.items, waiting.body.mine.cityId]).toEqual([
        true,
        [],
        cityId,
      ]);
      await prisma.swipeAvailability.deleteMany({ where: { cityId } });
      const five = await crowd(5);
      const res = await list(five.viewer);
      expect(res.body.waiting).toBe(false);
      expect(res.body.items).toHaveLength(5);
      expect(Object.keys(res.body.items[0]).toSorted()).toEqual([
        'gender',
        'id',
        'intention',
        'line',
        'nickname',
        'photoId',
        'verified',
      ]);
      expect(res.body.items[0].verified).toBe(true);
      const text = JSON.stringify(res.body);
      for (const other of five.others) expect(text).not.toContain(other.id);
      expect(text).not.toContain('birthYear');
      const availabilities = await prisma.swipeAvailability.findMany({
        where: { userId: { in: five.others.map((other) => other.id) } },
      });
      expect(new Set(res.body.items.map((item: { id: string }) => item.id))).toEqual(
        new Set(availabilities.map((row) => row.id)),
      );
    });

    it('shows at most 30', async () => {
      const crowded = await crowd(32);
      expect((await list(crowded.viewer)).body.items).toHaveLength(30);
    }, 60_000);

    it('counts only people who fit the viewer both ways', async () => {
      const viewer = await person({ gender: 'MAN', seeking: ['WOMAN'] });
      await on(viewer);
      for (let i = 0; i < 4; i += 1) await on(await person({ gender: 'WOMAN', seeking: ['MAN'] }));
      // Not counted: they do not want men, or the viewer does not want them.
      await on(await person({ gender: 'WOMAN', seeking: ['WOMAN'] }));
      await on(await person({ gender: 'MAN', seeking: [] }));
      expect((await list(viewer)).body.waiting).toBe(true);
      await on(await person({ gender: 'WOMAN', seeking: [] }));
      const res = await list(viewer);
      expect([res.body.waiting, res.body.items.length]).toEqual([false, 5]);
    });

    it('holds the age range and "only my country" both ways', async () => {
      const viewer = await person({ ageMin: 25, ageMax: 40, sameCountry: true, country: 'ES' });
      await on(viewer);
      const year = new Date().getUTCFullYear();
      for (let i = 0; i < 4; i += 1) await on(await person({ birthYear: year - 30 }));
      const wrong = [
        await person({ birthYear: year - 20 }),
        await person({ birthYear: year - 50 }),
        await person({ birthYear: year - 30, country: 'MX' }),
        await person({ birthYear: year - 30, ageMin: 50, ageMax: 60 }),
        await person({ birthYear: year - 30, sameCountry: true, country: 'MX' }),
      ];
      for (const who of wrong) await on(who);
      expect((await list(viewer)).body.waiting).toBe(true);
      await on(await person({ birthYear: year - 30 }));
      expect((await list(viewer)).body.items).toHaveLength(5);
    });

    it('leaves out and does not count what is not on or not in standing', async () => {
      const viewer = await person();
      await on(viewer);
      for (let i = 0; i < 4; i += 1) await on(await person());
      const left: Promise<unknown>[] = [
        on(await person(), { city: otherCityId }),
        on(await person(), { hiddenAt: new Date() }),
        on(await person({ photo: 'NONE' })),
        on(await person({ photo: 'ALBUM' })),
        on(await person({ suspended: true })),
        on(await person({ active: false })),
        on(await person({ nickname: false })),
      ];
      await Promise.all(left);
      const shared = await person();
      await on(shared);
      await prisma.adultSuspension.create({
        data: { userId: shared.id, category: 'MINOR', sourceApp: 'SWIPE', reason: 'test' },
      });
      expect((await list(viewer)).body).toMatchObject({ waiting: true, items: [] });
      await on(await person());
      expect((await list(viewer)).body.items).toHaveLength(5);
    });

    it('lists a person with no badge, with `verified: false`, and the others with `true`', async () => {
      const viewer = await person();
      await on(viewer);
      for (let i = 0; i < 4; i += 1) await on(await person());
      expect((await list(viewer)).body.waiting).toBe(true);
      const bare = await person({ verified: false });
      await on(bare);
      const res = await list(viewer);
      expect(res.body.items).toHaveLength(5);
      const mine = await prisma.swipeAvailability.findUniqueOrThrow({ where: { userId: bare.id } });
      const marks = Object.fromEntries(
        res.body.items.map((item: { id: string; verified: boolean }) => [item.id, item.verified]),
      );
      expect(marks[mine.id]).toBe(false);
      expect(Object.values(marks).filter(Boolean)).toHaveLength(4);
    });

    it('lists a person who has not accepted the new version of the terms', async () => {
      const viewer = await person();
      await on(viewer);
      for (let i = 0; i < 4; i += 1) await on(await person());
      expect((await list(viewer)).body.waiting).toBe(true);
      const old = await person();
      await on(old);
      await prisma.swipeProfile.update({
        where: { userId: old.id },
        data: { termsVersion: 'old' },
      });
      expect((await list(viewer)).body.items).toHaveLength(5);
    });

    it('does not count an availability whose time has passed, with the job stopped', async () => {
      const crowded = await crowd(5);
      expect((await list(crowded.viewer)).body.items).toHaveLength(5);
      await prisma.swipeAvailability.update({
        where: { userId: crowded.others[0]!.id },
        data: { expiresAt: new Date(Date.now() - 1000) },
      });
      expect(
        await prisma.swipeAvailability.count({ where: { userId: crowded.others[0]!.id } }),
      ).toBe(1);
      expect((await list(crowded.viewer)).body).toMatchObject({ waiting: true, items: [] });
      await prisma.swipeAvailability.update({
        where: { userId: crowded.viewer.id },
        data: { expiresAt: new Date(Date.now() - 1000) },
      });
      expect((await list(crowded.viewer)).body).toEqual({ mine: null, waiting: false, items: [] });
    });

    it('counts the answered and the matched, and lists neither', async () => {
      const crowded = await crowd(5);
      const mine = await prisma.swipeAvailability.findUniqueOrThrow({
        where: { userId: crowded.viewer.id },
      });
      const rows = await prisma.swipeAvailability.findMany({
        where: { userId: { in: crowded.others.map((other) => other.id) } },
      });
      // In the order of the people, so "the third" is the one that is matched below.
      const theirs = crowded.others.map((other) => rows.find((row) => row.userId === other.id)!);
      await prisma.swipeNowChoice.create({
        data: {
          viewerAvailabilityId: mine.id,
          targetAvailabilityId: theirs[0]!.id,
          interested: false,
        },
      });
      await prisma.swipeNowChoice.create({
        data: {
          viewerAvailabilityId: mine.id,
          targetAvailabilityId: theirs[1]!.id,
          interested: true,
        },
      });
      const [a, b] = [crowded.viewer.id, crowded.others[2]!.id].toSorted();
      await prisma.swipeMatch.create({ data: { userAId: a!, userBId: b! } });
      const res = await list(crowded.viewer);
      expect([res.body.waiting, res.body.items.length]).toEqual([false, 2]);
      const shown = new Set(res.body.items.map((item: { id: string }) => item.id));
      expect([theirs[0]!.id, theirs[1]!.id, theirs[2]!.id].some((id) => shown.has(id))).toBe(false);
      // Answering the rest empties the list, but it is not "waiting": nothing says how many are on.
      for (const row of theirs.slice(3)) {
        await prisma.swipeNowChoice.create({
          data: { viewerAvailabilityId: mine.id, targetAvailabilityId: row.id, interested: false },
        });
      }
      expect((await list(crowded.viewer)).body).toMatchObject({ waiting: false, items: [] });
    });

    it('does not count someone blocked either way, and a block never shows', async () => {
      const crowded = await crowd(5);
      const blockedByViewer = crowded.others[0]!;
      const blocker = crowded.others[1]!;
      await prisma.swipeBlock.create({
        data: { blockerId: crowded.viewer.id, blockedId: blockedByViewer.id },
      });
      const res = await list(crowded.viewer);
      expect([res.body.waiting, res.body.items]).toEqual([true, []]);
      await on(await person());
      expect((await list(crowded.viewer)).body.items).toHaveLength(5);
      await prisma.swipeBlock.create({
        data: { blockerId: blocker.id, blockedId: crowded.viewer.id },
      });
      expect((await list(crowded.viewer)).body).toMatchObject({ waiting: true, items: [] });
    });

    it('answers 404 when the city of the caller turned off, and stop still works', async () => {
      const crowded = await crowd(5);
      await setStages('EVERYONE', 'OFF');
      expect((await list(crowded.viewer)).status).toBe(404);
      expect((await stop(crowded.viewer)).status).toBe(204);
    });
  });

  describe('the lock on the filters while Now is on', () => {
    it('refuses a changed filter with 409 NOW_ACTIVE and lets the same value and the rest pass', async () => {
      const ana = await person();
      expect((await start(ana)).status).toBe(200);
      const refused: Record<string, unknown>[] = [
        { seeking: ['WOMAN'] },
        { ageMin: 25 },
        { ageMax: 60 },
        { sameCountry: true },
        { gender: 'WOMAN' },
        { country: 'MX' },
      ];
      for (const body of refused) {
        const res = await profile(ana, body);
        expect([JSON.stringify(body), res.status, res.body.code]).toEqual([
          JSON.stringify(body),
          409,
          'NOW_ACTIVE',
        ]);
      }
      expect((await profile(ana, { bio: 'hello', emailAlerts: false })).status).toBe(200);
      const stored = await prisma.swipeProfile.findUniqueOrThrow({ where: { userId: ana.id } });
      expect([
        stored.seeking,
        stored.ageMin,
        stored.ageMax,
        stored.sameCountry,
        stored.gender,
      ]).toEqual([[], 18, 99, false, 'MAN']);
      expect((await stop(ana)).status).toBe(204);
      expect((await profile(ana, { seeking: ['WOMAN'] })).status).toBe(200);
    });

    it('refuses through the account profile too: gender, country and the year of birth', async () => {
      const ana = await person();
      expect((await start(ana)).status).toBe(200);
      const patch = (body: object) =>
        api(app).patch('/v1/auth/me/profile').set(ana.auth).send(body);
      const year = new Date().getUTCFullYear() - 40;
      const refused = [
        await patch({ gender: 'WOMAN' }),
        await patch({ country: 'MX' }),
        await patch({ country: null }),
        await patch({ birthDate: `${year}-06-15` }),
      ];
      expect(refused.map((res) => [res.status, res.body.code])).toEqual([
        [409, 'NOW_ACTIVE'],
        [409, 'NOW_ACTIVE'],
        [409, 'NOW_ACTIVE'],
        [409, 'NOW_ACTIVE'],
      ]);
      expect((await patch({ gender: 'MAN', country: 'ES' })).status).toBe(200);
      const user = await prisma.user.findUniqueOrThrow({ where: { id: ana.id } });
      expect([user.gender, user.country, user.birthYear]).toEqual(['MAN', 'ES', 1990]);
    });

    it('refuses through the shared service every app uses', async () => {
      const ana = await person();
      expect((await start(ana)).status).toBe(200);
      const profiles = app.get(AccountProfileService);
      await expect(profiles.saveShared(ana.id, { country: 'MX' })).rejects.toMatchObject({
        response: { code: 'NOW_ACTIVE' },
      });
      await expect(profiles.saveShared(ana.id, { country: 'ES' })).resolves.toBeUndefined();
    });

    it('lets the team correct an age while the member is on, and ends the availability with it', async () => {
      const ana = await person();
      const other = await person();
      const mine = (await start(ana, { line: 'around' })).body;
      const theirs = await on(other);
      await prisma.swipeNowChoice.create({
        data: { viewerAvailabilityId: mine.id, targetAvailabilityId: theirs.id, interested: true },
      });
      expect((await correct(ana, 1985)).status).toBe(200);
      expect(await yearOf(ana)).toBe(1985);
      expect(await prisma.swipeAvailability.count({ where: { userId: ana.id } })).toBe(0);
      expect(await prisma.swipeNowChoice.count()).toBe(0);
      expect((await start(ana)).status).toBe(200);
    });

    it('lets the team correct an age without ending anything when it is the same year', async () => {
      const ana = await person();
      expect((await start(ana)).status).toBe(200);
      expect((await correct(ana, 1990)).status).toBe(200);
      expect(await prisma.swipeAvailability.count({ where: { userId: ana.id } })).toBe(1);
    });

    it('leaves a row the team hid alone when it corrects the age', async () => {
      const ana = await person();
      await on(ana, { hiddenAt: new Date(), line: 'a line' });
      expect((await correct(ana, 1985)).status).toBe(200);
      const row = await prisma.swipeAvailability.findUniqueOrThrow({ where: { userId: ana.id } });
      expect([row.line, row.hiddenAt === null]).toEqual(['a line', false]);
    });

    it('does not lock a person who is not on: hidden, ended or never started', async () => {
      const hidden = await person();
      await on(hidden, { hiddenAt: new Date() });
      const ended = await person();
      await prisma.swipeAvailability.create({
        data: {
          userId: ended.id,
          cityId,
          intention: 'CHAT',
          expiresAt: new Date(Date.now() - 1000),
        },
      });
      const never = await person();
      for (const who of [hidden, ended, never]) {
        expect((await profile(who, { seeking: ['WOMAN'] })).status).toBe(200);
      }
    });

    it('holds a filter change that comes while a start is committing', async () => {
      const ana = await person();
      // A start in progress: the account row, the profile row, the insert, then a pause.
      const starting = prisma.$transaction(
        async (tx) => {
          await tx.$queryRaw`SELECT id FROM users WHERE id = ${ana.id}::uuid FOR KEY SHARE`;
          await tx.$queryRaw`SELECT 1 FROM swipe_profiles WHERE user_id = ${ana.id}::uuid FOR UPDATE`;
          await tx.swipeAvailability.create({
            data: {
              userId: ana.id,
              cityId,
              intention: 'CHAT',
              expiresAt: new Date(Date.now() + HOUR),
            },
          });
          await wait(1500);
        },
        { timeout: 20_000 },
      );
      await wait(300);
      // Without gender or country, so the profile's own write is the only one that can refuse.
      const change = api(app)
        .put('/v1/swipe/profile')
        .set(ana.auth)
        .send({ seeking: ['WOMAN'], interests: [] });
      const [, res] = await Promise.all([starting, change]);
      expect([res.status, res.body.code]).toEqual([409, 'NOW_ACTIVE']);
      expect(
        (await prisma.swipeProfile.findUniqueOrThrow({ where: { userId: ana.id } })).seeking,
      ).toEqual([]);
    }, 30_000);

    it('lets a start wait for a filter change that is already writing, and then start', async () => {
      const ana = await person();
      const changing = prisma.$transaction(
        async (tx) => {
          await tx.$queryRaw`SELECT id FROM users WHERE id = ${ana.id}::uuid FOR NO KEY UPDATE`;
          await tx.$queryRaw`SELECT 1 FROM swipe_profiles WHERE user_id = ${ana.id}::uuid FOR UPDATE`;
          await tx.swipeProfile.update({ where: { userId: ana.id }, data: { seeking: ['WOMAN'] } });
          await wait(1200);
        },
        { timeout: 20_000 },
      );
      await wait(300);
      const [, res] = await Promise.all([changing, start(ana)]);
      expect(res.status).toBe(200);
      expect(
        (await prisma.swipeProfile.findUniqueOrThrow({ where: { userId: ana.id } })).seeking,
      ).toEqual(['WOMAN']);
    }, 30_000);
  });

  describe('the review checks', () => {
    it('a write of the account row that comes first does not deadlock a change of the filters', async () => {
      const ana = await person();
      const writer = naming(ana);
      await wait(300);
      const change = api(app).patch('/v1/auth/me/profile').set(ana.auth).send({ gender: 'MAN' });
      const [done, res] = await Promise.all([writer.then(() => 'done'), change]);
      expect([done, res.status]).toEqual(['done', 200]);
    }, 30_000);

    it('the same for the profile of Swipe and for a start meeting the writer', async () => {
      const ana = await person();
      const writer = naming(ana);
      await wait(300);
      const [done, saved, started] = await Promise.all([
        writer.then(() => 'done'),
        profile(ana, { bio: 'hello' }),
        start(ana),
      ]);
      expect([done, saved.status, started.status]).toEqual(['done', 200, 200]);
    }, 30_000);

    it('leaves updated_at alone when Now starts, stops and the counter job runs', async () => {
      const ana = await person();
      const fixed = new Date('2026-01-01T00:00:00.000Z');
      await prisma.$executeRaw`UPDATE swipe_profiles SET updated_at = ${fixed}::timestamptz WHERE user_id = ${ana.id}::uuid`;
      expect((await start(ana)).status).toBe(200);
      const counted = await prisma.swipeProfile.findUniqueOrThrow({ where: { userId: ana.id } });
      expect([counted.nowStartedToday, counted.nowCountSince === null]).toEqual([1, false]);
      expect(await stamp(ana)).toBe(fixed.getTime());
      expect((await stop(ana)).status).toBe(204);
      expect(await stamp(ana)).toBe(fixed.getTime());
      const old = new Date(Date.now() - 25 * HOUR);
      await prisma.$executeRaw`UPDATE swipe_profiles SET now_count_since = ${old}::timestamptz WHERE user_id = ${ana.id}::uuid`;
      await app.get(SwipeNowService).tidy();
      const cleared = await prisma.swipeProfile.findUniqueOrThrow({ where: { userId: ana.id } });
      expect([cleared.nowStartedToday, cleared.nowCountSince]).toEqual([null, null]);
      expect(await stamp(ana)).toBe(fixed.getTime());
    });

    it('a counter job that meets a start that is counting leaves the fresh count', async () => {
      const ana = await person();
      await prisma.swipeProfile.update({
        where: { userId: ana.id },
        data: { nowStartedToday: 3, nowCountSince: new Date(Date.now() - 25 * HOUR) },
      });
      const counting = prisma.$transaction(
        async (tx) => {
          await tx.$queryRaw`SELECT 1 FROM swipe_profiles WHERE user_id = ${ana.id}::uuid FOR UPDATE`;
          await wait(1200);
          await tx.$executeRaw`UPDATE swipe_profiles SET now_started_today = 1, now_count_since = now() WHERE user_id = ${ana.id}::uuid`;
        },
        { timeout: 20_000 },
      );
      await wait(300);
      await Promise.all([counting, app.get(SwipeNowService).tidy()]);
      const kept = await prisma.swipeProfile.findUniqueOrThrow({ where: { userId: ana.id } });
      expect([kept.nowStartedToday, kept.nowCountSince === null]).toEqual([1, false]);
    }, 30_000);

    it('a start waits for the writer of the profile and judges it again: a suspension that commits first refuses', async () => {
      const ana = await person();
      const suspending = prisma.$transaction(
        async (tx) => {
          await tx.$queryRaw`SELECT 1 FROM swipe_profiles WHERE user_id = ${ana.id}::uuid FOR UPDATE`;
          await wait(1200);
          await tx.swipeProfile.update({
            where: { userId: ana.id },
            data: { suspendedAt: new Date(), suspensionReason: 'test' },
          });
        },
        { timeout: 20_000 },
      );
      await wait(300);
      const [, res] = await Promise.all([suspending, start(ana)]);
      expect([res.status, res.body.detail]).toEqual([403, 'Your account is suspended']);
      expect(await rowsOf(ana)).toBe(0);
    }, 30_000);

    it('a start and the expiry job meet on the stale row the start is replacing: one live row', async () => {
      const ana = await person();
      await prisma.swipeAvailability.create({
        data: { userId: ana.id, cityId, intention: 'CHAT', expiresAt: new Date(Date.now() - 1000) },
      });
      const replacing = prisma.$transaction(
        async (tx) => {
          await tx.$queryRaw`SELECT 1 FROM swipe_profiles WHERE user_id = ${ana.id}::uuid FOR UPDATE`;
          await tx.swipeAvailability.deleteMany({ where: { userId: ana.id } });
          await wait(1200);
          await tx.swipeAvailability.create({
            data: {
              userId: ana.id,
              cityId,
              intention: 'CHAT',
              expiresAt: new Date(Date.now() + HOUR),
            },
          });
        },
        { timeout: 20_000 },
      );
      await wait(300);
      await Promise.all([replacing, app.get(SwipeNowService).tidy()]);
      const left = await prisma.swipeAvailability.findMany({ where: { userId: ana.id } });
      expect(left.map((row) => row.expiresAt.getTime() > Date.now())).toEqual([true]);
    }, 30_000);

    it('a suspension of Swipe ends the availability, and lifting it restores nothing', async () => {
      const ana = await person();
      const hidden = await person();
      expect((await start(ana)).status).toBe(200);
      await on(hidden, { hiddenAt: new Date(), line: 'kept' });
      expect((await suspend(ana, 'SPAM')).status).toBe(204);
      expect(await rowsOf(ana)).toBe(0);
      expect((await suspend(hidden, 'SPAM')).status).toBe(204);
      expect(await rowsOf(hidden)).toBe(1);
      expect((await lift(ana)).status).toBe(204);
      expect(await rowsOf(ana)).toBe(0);
      expect((await list(ana)).body).toEqual({ mine: null, waiting: false, items: [] });
    });

    it('a shared suspension ends it too, and lifting it restores nothing', async () => {
      const ana = await person();
      expect((await start(ana)).status).toBe(200);
      expect((await suspend(ana, 'MINOR')).status).toBe(204);
      expect(await rowsOf(ana)).toBe(0);
      expect((await lift(ana)).status).toBe(204);
      expect(await rowsOf(ana)).toBe(0);
    });

    it('the job deletes the availability of whoever lost standing, and only theirs', async () => {
      const kept = await person();
      const badge = await person();
      const gone = await person();
      const inactive = await person();
      const terms = await person();
      const shared = await person();
      const hidden = await person({ verified: false });
      // Swipe's own suspension: with no end, until later, and one that is over.
      const forever = await person();
      const until = await person();
      const over = await person();
      for (const who of [kept, badge, gone, inactive, terms, shared, forever, until, over])
        await on(who);
      for (const [who, suspendedUntil] of [
        [forever, null],
        [until, new Date(Date.now() + HOUR)],
        [over, new Date(Date.now() - HOUR)],
      ] as const)
        await prisma.swipeProfile.update({
          where: { userId: who.id },
          data: { suspendedAt: new Date(Date.now() - 2 * HOUR), suspendedUntil },
        });
      await on(hidden, { hiddenAt: new Date(), line: 'kept' });
      await prisma.adultVerification.update({
        where: { userId: badge.id },
        data: { status: 'NONE' },
      });
      await prisma.adultVerification.delete({ where: { userId: gone.id } });
      await prisma.user.update({ where: { id: inactive.id }, data: { isActive: false } });
      await prisma.swipeProfile.update({
        where: { userId: terms.id },
        data: { termsVersion: 'old' },
      });
      await prisma.adultSuspension.create({
        data: { userId: shared.id, category: 'MINOR', sourceApp: 'SWIPE', reason: 'test' },
      });
      await app.get(SwipeNowService).tidy();
      const left = await Promise.all(
        [kept, badge, gone, inactive, terms, shared, hidden, forever, until, over].map(rowsOf),
      );
      // A lost badge (withdrawn or never there) and a new version of the terms end nothing.
      expect(left).toEqual([1, 1, 1, 0, 1, 0, 1, 0, 0, 1]);
      // Standing back restores nothing.
      await prisma.user.update({ where: { id: inactive.id }, data: { isActive: true } });
      await app.get(SwipeNowService).tidy();
      expect(await rowsOf(inactive)).toBe(0);
    });

    it('a suspension that has ended or been lifted is not one: nothing ends, and they are listed', async () => {
      const { viewer, others } = await crowd(5);
      const ended = new Date(Date.now() - HOUR);
      await prisma.adultSuspension.create({
        data: {
          userId: others[0]!.id,
          category: 'MINOR',
          sourceApp: 'SWIPE',
          reason: 'test',
          until: ended,
        },
      });
      await prisma.adultSuspension.create({
        data: {
          userId: others[1]!.id,
          category: 'MINOR',
          sourceApp: 'SWIPE',
          reason: 'test',
          liftedAt: new Date(),
        },
      });
      await prisma.swipeProfile.update({
        where: { userId: others[2]!.id },
        data: { suspendedAt: new Date(Date.now() - 2 * HOUR), suspendedUntil: ended },
      });
      await app.get(SwipeNowService).tidy();
      expect(await prisma.swipeAvailability.count({ where: { cityId } })).toBe(6);
      const res = await list(viewer);
      expect([res.body.waiting, res.body.items.length]).toEqual([false, 5]);
    });

    it('exports only an availability that is still on, and the two counters', async () => {
      const ana = await person();
      await prisma.swipeAvailability.create({
        data: { userId: ana.id, cityId, intention: 'CHAT', expiresAt: new Date(Date.now() - 1000) },
      });
      const since = new Date(Date.now() - HOUR);
      await prisma.swipeProfile.update({
        where: { userId: ana.id },
        data: { nowStartedToday: 2, nowCountSince: since },
      });
      const res = await api(app).get('/v1/auth/me/export').set(ana.auth);
      expect(res.status).toBe(200);
      expect(res.body.swipe.availability).toBeNull();
      expect(res.body.swipe.profile).toMatchObject({
        nowStartedToday: 2,
        nowCountSince: since.toISOString(),
      });
    });

    it('S3: a person with a MINOR report open is not listed to others, or counted', async () => {
      const { viewer, others } = await crowd(5);
      expect((await list(viewer)).body.items).toHaveLength(5);
      await prisma.swipeReport.create({
        data: { reporterId: viewer.id, reportedId: others[0]!.id, reason: 'MINOR' },
      });
      const res = await list(viewer);
      expect([res.body.waiting, res.body.items]).toEqual([true, []]);
      // After the 24 hours of the precaution the report no longer hides them.
      await prisma.swipeReport.updateMany({
        where: { reportedId: others[0]!.id },
        data: { createdAt: new Date(Date.now() - 25 * HOUR) },
      });
      expect((await list(viewer)).body.items).toHaveLength(5);
    });

    it('S4: says Now, not Flash, to a person without a live photo', async () => {
      const res = await start(await person({ photo: 'NONE' }));
      expect([res.status, res.body.detail]).toEqual([
        403,
        'You need a live photo on your profile to use Now',
      ]);
    });

    it('S5: the cities answer the entry gate: 409 not entered, 403 suspended, 200 otherwise', async () => {
      expect((await cities(await person({ entered: false }))).status).toBe(409);
      expect((await cities(await person({ suspended: true }))).status).toBe(403);
      expect((await cities(await person())).status).toBe(200);
    });

    it('S6: with the city, the ceiling or the feature off, nobody gets NOW_ACTIVE', async () => {
      const ana = await person();
      await on(ana);
      const seek = (value: string[]) => profile(ana, { seeking: value });
      expect((await seek(['WOMAN'])).status).toBe(409);
      await setStages('EVERYONE', 'OFF');
      expect((await seek(['WOMAN'])).status).toBe(200);
      await setStages('OFF', 'EVERYONE');
      expect((await seek([])).status).toBe(200);
      await setStages('TEAM', 'EVERYONE');
      expect((await seek(['WOMAN'])).status).toBe(200);
      await setStages('EVERYONE', 'EVERYONE');
      expect((await seek([])).status).toBe(409);
      // As shipped (Now not ready): the row is there and the lock does nothing.
      const shipped = await api(off)
        .put('/v1/swipe/profile')
        .set(ana.auth)
        .send({
          gender: 'MAN',
          seeking: ['MAN'],
          interests: [],
          ageMin: 18,
          ageMax: 99,
          sameCountry: false,
          country: 'ES',
        });
      expect(shipped.status).toBe(200);
      const account = await api(off)
        .patch('/v1/auth/me/profile')
        .set(ana.auth)
        .send({ gender: 'WOMAN' });
      expect(account.status).toBe(200);
    });

    it('S6: with Now off the profile writes take no lock and cost no query more than before', async () => {
      const ana = await person();
      const repository = off.get(SwipeNowRepository);
      const locked = vi.spyOn(repository, 'lockOn');
      const written = vi.spyOn(repository, 'updateProfile');
      const account = await api(off)
        .patch('/v1/auth/me/profile')
        .set(ana.auth)
        .send({ gender: 'WOMAN' });
      const shared = await api(off)
        .put('/v1/swipe/profile')
        .set(ana.auth)
        .send({ gender: 'WOMAN', seeking: [], interests: [], ageMin: 18, ageMax: 99 });
      expect([account.status, shared.status]).toEqual([200, 200]);
      expect(locked).not.toHaveBeenCalled();
      // The profile's own write has no guard: the single update it was before Now.
      expect(written.mock.calls.map((call) => call.length)).toEqual([2]);
    });

    it('S8: sending the account value is a change when Swipe mirrors another one', async () => {
      const ana = await person();
      await on(ana);
      await prisma.swipeProfile.update({ where: { userId: ana.id }, data: { gender: 'WOMAN' } });
      const res = await api(app).patch('/v1/auth/me/profile').set(ana.auth).send({ gender: 'MAN' });
      expect([res.status, res.body.code]).toEqual([409, 'NOW_ACTIVE']);
    });

    it('S14: the completion page is under the lock too, for a member who is on without a confirmed age', async () => {
      const ana = await person();
      await prisma.user.update({ where: { id: ana.id }, data: { adultConfirmedAt: null } });
      await on(ana);
      const year = new Date().getUTCFullYear() - 40;
      const res = await api(app)
        .put('/v1/auth/me/completion')
        .set(ana.auth)
        .send({ birthDate: `${year}-06-15` });
      expect([res.status, res.body.code]).toEqual([409, 'NOW_ACTIVE']);
      expect((await prisma.user.findUniqueOrThrow({ where: { id: ana.id } })).birthYear).toBe(1990);
    });

    it('reads the photos of the cards it keeps, not of everyone it counted', async () => {
      const { viewer } = await crowd(34);
      const photos = vi.spyOn(app.get(SwipeNowRepository), 'photosOf');
      const res = await list(viewer);
      expect(res.body.items).toHaveLength(30);
      expect(photos).toHaveBeenCalledTimes(1);
      expect(photos.mock.calls[0]![0]).toHaveLength(30);
      expect(
        res.body.items.every((card: { photoId: unknown }) => typeof card.photoId === 'string'),
      ).toBe(true);
    }, 60_000);

    it('S12: leaves out a card whose photo went in between, and never shows one without', async () => {
      const { viewer } = await crowd(6);
      const repository = app.get(SwipeNowRepository);
      const original = repository.photosOf.bind(repository);
      vi.spyOn(repository, 'photosOf').mockImplementationOnce(async (ids) => {
        const found = await original(ids);
        found.delete(ids[0]!);
        return found;
      });
      const res = await list(viewer);
      expect([res.body.waiting, res.body.items.length]).toEqual([false, 5]);
    });
  });

  describe('the account', () => {
    it('exports the availability, without the choices or the team marks', async () => {
      const ana = await person();
      const other = await person();
      expect((await start(ana, { line: 'around' })).status).toBe(200);
      const mine = await prisma.swipeAvailability.findUniqueOrThrow({ where: { userId: ana.id } });
      const theirs = await on(other);
      await prisma.swipeNowChoice.create({
        data: { viewerAvailabilityId: mine.id, targetAvailabilityId: theirs.id, interested: true },
      });
      const res = await api(app).get('/v1/auth/me/export').set(ana.auth);
      expect(res.status).toBe(200);
      expect(res.body.swipe.availability).toEqual({
        cityId,
        intention: 'DRINK',
        line: 'around',
        startedAt: expect.any(String),
        expiresAt: expect.any(String),
      });
      const text = JSON.stringify(res.body);
      expect(text).not.toContain('interested');
      expect(text).not.toContain('hiddenAt');
      const none = await person();
      expect(
        (await api(app).get('/v1/auth/me/export').set(none.auth)).body.swipe.availability,
      ).toBeNull();
    });

    it('deletes the account of a member who is on, through the route, with the choices', async () => {
      const password = 'now-password-12345';
      const ana = await person();
      const other = await person();
      await prisma.user.update({
        where: { id: ana.id },
        data: { passwordHash: await argon2.hash(password, { type: argon2.argon2id }) },
      });
      const mine = (await start(ana, { line: 'around' })).body;
      const theirs = await on(other);
      await prisma.swipeNowChoice.createMany({
        data: [
          { viewerAvailabilityId: mine.id, targetAvailabilityId: theirs.id, interested: true },
          { viewerAvailabilityId: theirs.id, targetAvailabilityId: mine.id, interested: true },
        ],
      });
      const res = await api(app).delete('/v1/auth/me').set(ana.auth).send({ password });
      expect(res.status).toBe(204);
      expect(await prisma.user.count({ where: { id: ana.id } })).toBe(0);
      expect(await prisma.swipeAvailability.count({ where: { userId: ana.id } })).toBe(0);
      expect(await prisma.swipeNowChoice.count({ where: { targetAvailabilityId: mine.id } })).toBe(
        0,
      );
      expect(await prisma.swipeAvailability.count({ where: { userId: other.id } })).toBe(1);
    });

    it('logs neither the line nor a user id of Now, on any route of the feature', async () => {
      // The logger is one for the process, built silent for the tests: loud for this test only.
      const root = PinoLogger.root!;
      const quiet = root.level;
      root.level = 'debug';
      const noisy = app;
      const lines: string[] = [];
      // pino's stream writes to the file descriptor, through `fs.write` or `fs.writeSync`.
      const writeSync = fs.writeSync;
      const write = fs.write;
      vi.spyOn(fs, 'writeSync').mockImplementation(((
        fd: number,
        chunk: unknown,
        ...rest: never[]
      ) => {
        lines.push(String(chunk));
        return (writeSync as (...args: unknown[]) => number)(fd, chunk, ...rest);
      }) as typeof fs.writeSync);
      vi.spyOn(fs, 'write').mockImplementation(((fd: number, chunk: unknown, ...rest: never[]) => {
        lines.push(String(chunk));
        return (write as (...args: unknown[]) => void)(fd, chunk, ...rest);
      }) as typeof fs.write);
      try {
        const password = 'now-password-12345';
        const viewer = await person();
        const crowdOf = await Promise.all([person(), person()]);
        await prisma.user.update({
          where: { id: viewer.id },
          data: { passwordHash: await argon2.hash(password, { type: argon2.argon2id }) },
        });
        for (const other of crowdOf) await on(other, { line: 'giraffe slow walk' });
        const secret = 'zebra quiet drinks';
        expect((await start(viewer, { line: secret }, noisy)).status).toBe(200);
        expect((await list(viewer, noisy)).status).toBe(200);
        expect((await start(viewer, { line: secret }, noisy)).status).toBe(409);
        expect((await start(viewer, { cityId: 'nowhere', line: secret }, noisy)).status).toBe(404);
        expect((await stop(viewer, noisy)).status).toBe(204);
        expect((await start(viewer, { line: secret }, noisy)).status).toBe(200);
        expect(
          (await api(noisy).delete('/v1/auth/me').set(viewer.auth).send({ password })).status,
        ).toBe(204);
        await wait(300);
        const text = lines.join('');
        expect(text).toContain('/v1/swipe/now');
        for (const needle of [
          secret,
          'giraffe slow walk',
          viewer.id,
          ...crowdOf.map((other) => other.id),
        ]) {
          expect(text).not.toContain(needle);
        }
      } finally {
        vi.restoreAllMocks();
        arrange();
        root.level = quiet;
      }
    }, 60_000);

    it('ends the choices when either availability ends, and with the account', async () => {
      const [a, b, c] = [await person(), await person(), await person()];
      const [ra, rb, rc] = [await on(a), await on(b), await on(c)];
      const choice = (from: string, to: string) =>
        prisma.swipeNowChoice.create({
          data: { viewerAvailabilityId: from, targetAvailabilityId: to, interested: true },
        });
      await choice(ra.id, rb.id);
      await choice(rb.id, ra.id);
      await choice(rc.id, ra.id);
      expect((await stop(a)).status).toBe(204);
      expect(
        await prisma.swipeNowChoice.count({
          where: { OR: [{ viewerAvailabilityId: ra.id }, { targetAvailabilityId: ra.id }] },
        }),
      ).toBe(0);
      await choice(rc.id, rb.id);
      const deleted = await prisma.user.delete({ where: { id: b.id } });
      expect(deleted.id).toBe(b.id);
      expect(await prisma.swipeAvailability.count({ where: { userId: b.id } })).toBe(0);
      expect(await prisma.swipeNowChoice.count({ where: { targetAvailabilityId: rb.id } })).toBe(0);
    });
  });
});

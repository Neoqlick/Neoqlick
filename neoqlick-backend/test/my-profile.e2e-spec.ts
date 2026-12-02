import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Client } from 'pg';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/app.setup.js';
import { AppConfigService } from '../src/config/app-config.service.js';
import { Role, type Prisma } from '../src/generated/prisma/client.js';
import { SwipeNowRepository } from '../src/modules/swipe/swipe-now.repository.js';
import { SwipeNowService } from '../src/modules/swipe/swipe-now.service.js';
import { SOCIAL_READY } from '../src/modules/swipe/swipe-social.rules.js';
import { SwipeSocialService } from '../src/modules/swipe/swipe-social.service.js';
import { SwipeRepository } from '../src/modules/swipe/swipe.repository.js';
import { SWIPE_TERMS_VERSION } from '../src/modules/swipe/swipe.schemas.js';
import { VideochatRepository } from '../src/modules/videochat/videochat.repository.js';
import { VIDEOCHAT_TERMS_VERSION } from '../src/modules/videochat/videochat.schemas.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

/**
 * "My profile", pull request 1 (design `my-profile`, version 3): `PATCH /swipe/profile`,
 * `PATCH /videochat/profile`, `GET /swipe/me/card` and the account's clearing of the country.
 * The races run in real transactions with a barrier on the locks (`waiting`), never on a clock.
 */
const tag = randomUUID().slice(0, 8);
const FIXED = new Date('2026-01-01T00:00:00.000Z');

type Person = { id: string; email: string; username: string; auth: { Authorization: string } };

interface Options {
  role?: Role;
  swipe?: Partial<Prisma.SwipeProfileUncheckedCreateInput> | false;
  videochat?: Partial<Prisma.VideochatProfileUncheckedCreateInput> | false;
  username?: string | null;
  country?: string | null;
}

const api = (app: NestExpressApplication) => request(app.getHttpServer());
/** supertest sends a request only when awaited: this sends it now, for the ones that must be in flight. */
const fire = (test: request.Test): Promise<request.Response> => test.then((res) => res);

/** Every SQL statement the driver is given (what a request really costs). */
function recordSql() {
  const seen: string[] = [];
  const original = Client.prototype.query as unknown as (...args: unknown[]) => unknown;
  const spy = vi.spyOn(Client.prototype, 'query').mockImplementation(function (
    this: unknown,
    ...args: unknown[]
  ) {
    const first = args[0] as string | { text?: string };
    seen.push((typeof first === 'string' ? first : (first.text ?? '')).trim());
    return original.apply(this, args);
  } as never);
  return { seen, restore: () => spy.mockRestore() };
}

/** The statements a request sends, and its status. */
async function statementsOf(send: () => Promise<request.Response>) {
  const sql = recordSql();
  const res = await send();
  sql.restore();
  expect(res.status).toBe(200);
  return sql.seen;
}

describe('My profile: the API (e2e)', () => {
  let app: NestExpressApplication;
  let off: NestExpressApplication;
  let prisma: PrismaService;
  let admin: Person;
  let cityId: string;
  let counter = 0;

  // ---- Setup ---------------------------------------------------------------------------------

  async function person(options: Options = {}): Promise<Person> {
    counter += 1;
    const role = options.role ?? Role.CLIENT;
    const email = `e2e-myprofile-${counter}-${tag}@neoqlick.test`;
    const username = options.username === undefined ? `mp${counter}_${tag}` : options.username;
    const country = options.country === undefined ? 'ES' : options.country;
    const user = await prisma.user.create({
      data: {
        email,
        name: `Mp ${counter}`,
        role,
        passwordHash: 'x',
        username,
        birthYear: 1990,
        adultConfirmedAt: new Date(),
        gender: 'MAN',
        country,
      },
    });
    if (options.swipe !== false) {
      await prisma.swipeProfile.create({
        data: {
          userId: user.id,
          adultConfirmedAt: new Date(),
          termsVersion: SWIPE_TERMS_VERSION,
          termsAcceptedAt: new Date(),
          nickname: username,
          gender: 'MAN',
          birthYear: 1990,
          country,
          bio: 'old',
          seeking: ['MAN'],
          interests: ['music'],
          ageMin: 20,
          ageMax: 50,
          ...options.swipe,
        },
      });
      await prisma.adultVerification.create({
        data: { userId: user.id, status: 'APPROVED', sourceApp: 'SWIPE', decidedAt: new Date() },
      });
      await prisma.swipePhoto.create({
        data: {
          ref: `M${randomUUID().replaceAll('-', '').slice(0, 7).toUpperCase()}`,
          ownerId: user.id,
          storageKey: `${randomUUID()}.webp`,
          width: 10,
          height: 10,
          hash: 'f0f0f0f00f0f0f0f',
          status: 'LIVE',
        },
      });
    }
    if (options.videochat !== false) {
      await prisma.videochatProfile.create({
        data: {
          userId: user.id,
          adultConfirmedAt: new Date(),
          termsVersion: VIDEOCHAT_TERMS_VERSION,
          termsAcceptedAt: new Date(),
          gender: 'MAN',
          country,
          language: 'es',
          seeking: ['MAN'],
          interests: ['music'],
          ...options.videochat,
        },
      });
    }
    const token = await app.get(JwtService).signAsync({ sub: user.id, email, name: 'x', role });
    return {
      id: user.id,
      email,
      username: username ?? '',
      auth: { Authorization: `Bearer ${token}` },
    };
  }

  const patchSwipe = (who: Person, body: unknown, target = app) =>
    fire(
      api(target)
        .patch('/v1/swipe/profile')
        .set(who.auth)
        .send(body as object),
    );
  const patchVideo = (who: Person, body: unknown, target = app) =>
    fire(
      api(target)
        .patch('/v1/videochat/profile')
        .set(who.auth)
        .send(body as object),
    );
  const putSwipe = (who: Person, body: object, target = app) =>
    api(target).put('/v1/swipe/profile').set(who.auth).send(body);
  const putVideo = (who: Person, body: object, target = app) =>
    api(target).put('/v1/videochat/profile').set(who.auth).send(body);
  const enter = (who: Person, termsVersion: string = VIDEOCHAT_TERMS_VERSION) =>
    fire(
      api(app)
        .put('/v1/videochat/me')
        .set(who.auth)
        .send({ acceptTerms: true, consentSpecialData: true, termsVersion }),
    );
  const card = (who: Person, target = app) => api(target).get('/v1/swipe/me/card').set(who.auth);

  const swipeRow = (who: Person) =>
    prisma.swipeProfile.findUniqueOrThrow({ where: { userId: who.id } });
  const videoRow = (who: Person) =>
    prisma.videochatProfile.findUniqueOrThrow({ where: { userId: who.id } });
  const userRow = (who: Person) => prisma.user.findUniqueOrThrow({ where: { id: who.id } });

  /** The rows' `updated_at` set to a known past, so "nothing was written" is a fact to compare. */
  async function freeze(who: Person) {
    await prisma.$executeRaw`UPDATE swipe_profiles SET updated_at = ${FIXED}::timestamptz WHERE user_id = ${who.id}::uuid`;
    await prisma.$executeRaw`UPDATE videochat_profiles SET updated_at = ${FIXED}::timestamptz WHERE user_id = ${who.id}::uuid`;
  }

  /** A person on in a city, written straight into the table (as the Now spec does). */
  const on = (who: Person) =>
    prisma.swipeAvailability.create({
      data: {
        userId: who.id,
        cityId,
        intention: 'DRINK',
        expiresAt: new Date(Date.now() + 60 * 60_000),
      },
    });

  const arrange = () => {
    const config = app.get(AppConfigService);
    vi.spyOn(config, 'socialLaunchOk', 'get').mockReturnValue(['now']);
    vi.spyOn(config, 'disk', 'get').mockReturnValue({ lowBytes: 0, minBytes: 0 });
  };

  async function setStages(ceiling: string, city: string) {
    await prisma.swipeSocialSwitch.upsert({
      where: { feature: 'NOW' },
      create: { feature: 'NOW', stage: ceiling as 'OFF' },
      update: { stage: ceiling as 'OFF' },
    });
    await prisma.swipeNowCity.update({ where: { id: cityId }, data: { stage: city as 'OFF' } });
    (app.get(SwipeSocialService) as unknown as { invalidate(): void }).invalidate();
  }

  // ---- Barriers on the locks -----------------------------------------------------------------

  /** Waits until `count` database sessions wait for a lock: a barrier on the lock, not a clock. */
  async function waiting(count: number): Promise<void> {
    for (let spins = 0; spins < 5000; spins += 1) {
      const rows = await prisma.$queryRaw<{ n: number }[]>`
        SELECT count(*)::int AS n FROM pg_stat_activity
        WHERE datname = current_database() AND pid <> pg_backend_pid() AND wait_event_type = 'Lock'`;
      if ((rows[0]?.n ?? 0) >= count) return;
      await new Promise((resolve) => setTimeout(resolve, 2));
    }
    throw new Error(`fewer than ${count} sessions ever waited for a lock`);
  }

  /** A transaction that runs `work` and keeps its locks until `release()`: a request in flight. */
  async function hold(
    work: (tx: Prisma.TransactionClient) => Promise<unknown>,
    after?: (tx: Prisma.TransactionClient) => Promise<unknown>,
  ) {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let held!: () => void;
    const ready = new Promise<void>((resolve) => (held = resolve));
    const finished = prisma.$transaction(
      async (tx) => {
        await work(tx);
        held();
        await gate;
        if (after) await after(tx);
      },
      { timeout: 60_000, maxWait: 60_000 },
    );
    await ready;
    return { release, finished };
  }

  /**
   * The real PATCH, stopped inside its transaction after the locks, the gate, the rules and the
   * decision, and before the write: what a request in flight looks like to the next one.
   */
  function stopPatch(kind: 'swipe' | 'videochat') {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let reached!: () => void;
    const inside = new Promise<void>((resolve) => (reached = resolve));
    const wrap =
      <A extends unknown[], R>(decide: (...args: A) => Promise<R>) =>
      async (...args: A) => {
        const data = await decide(...args);
        reached();
        await gate;
        return data;
      };
    if (kind === 'swipe') {
      const repository = app.get(SwipeRepository);
      const original = repository.patchProfile.bind(repository);
      vi.spyOn(repository, 'patchProfile').mockImplementationOnce(((
        userId: string,
        decide: Parameters<typeof original>[1],
      ) => original(userId, wrap(decide))) as typeof original);
    } else {
      const repository = app.get(VideochatRepository);
      const original = repository.patchSettings.bind(repository);
      vi.spyOn(repository, 'patchSettings').mockImplementationOnce(((
        userId: string,
        decide: Parameters<typeof original>[1],
      ) => original(userId, wrap(decide))) as typeof original);
    }
    return { inside, release };
  }

  // ---- Boot ----------------------------------------------------------------------------------

  beforeAll(async () => {
    const ready = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(SOCIAL_READY)
      .useValue({ flash: false, now: true })
      .compile();
    app = ready.createNestApplication<NestExpressApplication>({ bufferLogs: true });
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
    cityId = `ES-mp-${tag}`;
    await prisma.swipeNowCity.create({
      data: { id: cityId, countryCode: 'ES', name: `City ${tag}` },
    });
    admin = await person({ role: Role.ADMIN, videochat: false });
    await setStages('EVERYONE', 'EVERYONE');
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    arrange();
    await prisma.swipeAvailability.deleteMany({ where: { cityId } });
    await setStages('EVERYONE', 'EVERYONE');
  });

  afterAll(async () => {
    if (prisma) {
      const users = await prisma.user.findMany({
        where: { email: { endsWith: `${tag}@neoqlick.test` } },
        select: { id: true },
      });
      await prisma.swipeSocialSwitch.deleteMany({});
      await prisma.swipeNowCity.deleteMany({ where: { id: cityId } });
      await prisma.user.deleteMany({ where: { id: { in: users.map((user) => user.id) } } });
    }
    await app?.close();
    await off?.close();
  });

  // ---- Swipe: the field table ------------------------------------------------------------------

  describe('PATCH /swipe/profile: every cell of the table', () => {
    const base = { bio: 'old', seeking: ['MAN'], interests: ['music'], ageMin: 20, ageMax: 50 };
    type Cell = [
      name: string,
      body: unknown,
      status: 200 | 400,
      delta?: Record<string, unknown>,
      options?: Options,
    ];
    const long = 'x'.repeat(160);
    const cells: Cell[] = [
      // bio: absent unchanged | null cleared | trimmed, at most 160, '' is null
      ['bio absent', { emailAlerts: false }, 200, { emailAlerts: false }],
      ['bio null', { bio: null }, 200, { bio: null }],
      ['bio value, trimmed', { bio: '  hello  ' }, 200, { bio: 'hello' }],
      ['bio empty is null', { bio: '' }, 200, { bio: null }],
      ['bio blanks are null', { bio: '   ' }, 200, { bio: null }],
      ['bio 160', { bio: long }, 200, { bio: long }],
      ['bio 161', { bio: `${long}y` }, 400],
      ['bio a number', { bio: 5 }, 400],
      // interests: absent unchanged | null 400 | unique, at most 5; [] clears
      ['interests absent', { bio: 'a' }, 200, { bio: 'a' }],
      ['interests null', { interests: null }, 400],
      ['interests clear', { interests: [] }, 200, { interests: [] }],
      ['interests unique', { interests: ['art', 'art'] }, 200, { interests: ['art'] }],
      [
        'interests five',
        { interests: ['music', 'art', 'books', 'food', 'tech'] },
        200,
        { interests: ['music', 'art', 'books', 'food', 'tech'] },
      ],
      ['interests six', { interests: ['music', 'art', 'books', 'food', 'tech', 'pets'] }, 400],
      ['interests unknown value', { interests: ['nope'] }, 400],
      ['interests not a list', { interests: 'art' }, 400],
      // seeking: absent unchanged | null 400 | unique, at most 3; [] is anyone
      ['seeking null', { seeking: null }, 400],
      ['seeking anyone', { seeking: [] }, 200, { seeking: [] }],
      ['seeking unique', { seeking: ['WOMAN', 'WOMAN'] }, 200, { seeking: ['WOMAN'] }],
      [
        'seeking three',
        { seeking: ['MAN', 'WOMAN', 'NONBINARY'] },
        200,
        { seeking: ['MAN', 'WOMAN', 'NONBINARY'] },
      ],
      ['seeking four', { seeking: ['MAN', 'WOMAN', 'NONBINARY', 'MAN'] }, 400],
      ['seeking unknown value', { seeking: ['X'] }, 400],
      // ageMin + ageMax: absent unchanged | null 400 | both or none; min > max 400
      ['age both', { ageMin: 25, ageMax: 40 }, 200, { ageMin: 25, ageMax: 40 }],
      ['age equal', { ageMin: 30, ageMax: 30 }, 200, { ageMin: 30, ageMax: 30 }],
      ['age the limits', { ageMin: 18, ageMax: 99 }, 200, { ageMin: 18, ageMax: 99 }],
      ['age min alone', { ageMin: 30 }, 400],
      ['age max alone', { ageMax: 40 }, 400],
      ['age min null', { ageMin: null, ageMax: 40 }, 400],
      ['age max null', { ageMin: 30, ageMax: null }, 400],
      ['age both null', { ageMin: null, ageMax: null }, 400],
      ['age min above max', { ageMin: 41, ageMax: 40 }, 400],
      ['age below 18', { ageMin: 17, ageMax: 40 }, 400],
      ['age above 99', { ageMin: 20, ageMax: 100 }, 400],
      ['age not whole', { ageMin: 20.5, ageMax: 40 }, 400],
      ['age a string', { ageMin: '20', ageMax: 40 }, 400],
      // sameCountry: absent unchanged | null 400 | true needs a country
      ['sameCountry true', { sameCountry: true }, 200, { sameCountry: true }],
      [
        'sameCountry false',
        { sameCountry: false },
        200,
        { sameCountry: false },
        { swipe: { sameCountry: true } },
      ],
      ['sameCountry null', { sameCountry: null }, 400],
      ['sameCountry a string', { sameCountry: 'yes' }, 400],
      ['sameCountry true, no country', { sameCountry: true }, 400, undefined, { country: null }],
      // emailAlerts, blurPhotos: absent unchanged | null 400 | boolean
      ['emailAlerts false', { emailAlerts: false }, 200, { emailAlerts: false }],
      [
        'emailAlerts true',
        { emailAlerts: true },
        200,
        { emailAlerts: true },
        { swipe: { emailAlerts: false } },
      ],
      ['emailAlerts null', { emailAlerts: null }, 400],
      ['emailAlerts a number', { emailAlerts: 1 }, 400],
      ['blurPhotos true', { blurPhotos: true }, 200, { blurPhotos: true }],
      ['blurPhotos null', { blurPhotos: null }, 400],
      ['blurPhotos a string', { blurPhotos: 'x' }, 400],
      // strict: gender, country, username and age are the account's, and nothing unknown passes
      ['gender', { gender: 'WOMAN' }, 400],
      ['country', { country: 'FR' }, 400],
      ['username', { username: 'someone' }, 400],
      ['nickname', { nickname: 'someone' }, 400],
      ['birth year', { birthYear: 1980 }, 400],
      ['age field', { age: 30 }, 400],
      ['flash alerts (later)', { flashAlerts: true }, 400],
      ['unknown next to a valid one', { bio: 'fine', surprise: 1 }, 400],
      ['not an object', [], 400],
    ];

    it.each(cells.filter((cell) => cell[2] === 200))(
      '%s',
      async (_name, body, status, delta = {}, options = {}) => {
        const who = await person(options);
        await freeze(who);
        const before = await swipeRow(who);
        const res = await patchSwipe(who, body);
        expect([res.status, res.status === status ? '' : JSON.stringify(res.body)]).toEqual([
          status,
          '',
        ]);
        const after = await swipeRow(who);
        const changes = Object.keys(delta).length > 0;
        expect(after).toEqual({
          ...before,
          ...delta,
          // A body that changes nothing writes nothing: `updated_at` is the frozen one.
          updatedAt: changes ? after.updatedAt : FIXED,
        });
        // The answer is the status, as PUT's.
        expect(res.body.profile).toMatchObject({
          bio: after.bio,
          seeking: after.seeking,
          interests: after.interests,
          ageMin: after.ageMin,
          ageMax: after.ageMax,
          sameCountry: after.sameCountry,
          emailAlerts: after.emailAlerts,
          blurPhotos: after.blurPhotos,
        });
        expect(res.body.onboarded).toBe(true);
      },
    );

    it.each(cells.filter((cell) => cell[2] !== 200))(
      '%s: refused, and not even updated_at is written',
      async (_name, body, status, _delta, options = {}) => {
        const who = await person(options);
        await freeze(who);
        const before = await swipeRow(who);
        const res = await patchSwipe(who, body);
        expect([res.status, res.status === status ? '' : JSON.stringify(res.body)]).toEqual([
          status,
          '',
        ]);
        expect(await swipeRow(who)).toEqual(before);
      },
    );

    it('answers sameCountry without a country with the path of the field, and writes nothing else of the body', async () => {
      const who = await person({ country: null });
      const res = await patchSwipe(who, { sameCountry: true, bio: 'must not stay' });
      expect([res.status, res.body.errors]).toEqual([
        400,
        [{ path: 'sameCountry', message: expect.any(String) }],
      ]);
      expect((await swipeRow(who)).bio).toBe(base.bio);
    });

    it('answers an age range given by halves naming the missing half (the pipe puts the field in the message)', async () => {
      const who = await person();
      const res = await patchSwipe(who, { ageMin: 30 });
      expect(res.body.errors).toEqual([{ path: '', message: expect.stringMatching(/^ageMax: /) }]);
    });
  });

  // ---- Videochat: the field table --------------------------------------------------------------

  describe('PATCH /videochat/profile: every cell of the table', () => {
    type Cell = [
      name: string,
      body: unknown,
      status: 200 | 400 | 409,
      delta?: Record<string, unknown>,
      options?: Options,
    ];
    const noLanguage: Options = { videochat: { language: null } };
    const cells: Cell[] = [
      // interests, seeking
      ['interests absent', { peakAlerts: true }, 200, { peakAlerts: true }],
      ['interests null', { interests: null }, 400],
      ['interests clear', { interests: [] }, 200, { interests: [] }],
      ['interests unique', { interests: ['art', 'art'] }, 200, { interests: ['art'] }],
      [
        'interests five',
        { interests: ['music', 'art', 'books', 'food', 'tech'] },
        200,
        { interests: ['music', 'art', 'books', 'food', 'tech'] },
      ],
      ['interests six', { interests: ['music', 'art', 'books', 'food', 'tech', 'pets'] }, 400],
      ['interests unknown value', { interests: ['nope'] }, 400],
      ['seeking null', { seeking: null }, 400],
      ['seeking anyone', { seeking: [] }, 200, { seeking: [] }],
      ['seeking unique', { seeking: ['WOMAN', 'WOMAN'] }, 200, { seeking: ['WOMAN'] }],
      ['seeking four', { seeking: ['MAN', 'WOMAN', 'NONBINARY', 'MAN'] }, 400],
      ['seeking unknown value', { seeking: ['X'] }, 400],
      // language: absent unchanged | null cleared (and sameLanguageOnly off) | a language
      ['language value', { language: 'fr' }, 200, { language: 'fr' }],
      ['language null', { language: null }, 200, { language: null }],
      [
        'language null turns sameLanguageOnly off',
        { language: null },
        200,
        { language: null, sameLanguageOnly: false },
        { videochat: { sameLanguageOnly: true } },
      ],
      ['language upper case', { language: 'FR' }, 400],
      ['language three letters', { language: 'fra' }, 400],
      ['language a number', { language: 5 }, 400],
      // sameCountryOnly, sameLanguageOnly: true needs a country / a language
      ['sameCountryOnly true', { sameCountryOnly: true }, 200, { sameCountryOnly: true }],
      [
        'sameCountryOnly false',
        { sameCountryOnly: false },
        200,
        {},
        { videochat: { sameCountryOnly: false } },
      ],
      ['sameCountryOnly null', { sameCountryOnly: null }, 400],
      ['sameCountryOnly a string', { sameCountryOnly: 'x' }, 400],
      [
        'sameCountryOnly true, no country',
        { sameCountryOnly: true },
        400,
        undefined,
        { videochat: { country: null } },
      ],
      ['sameLanguageOnly true', { sameLanguageOnly: true }, 200, { sameLanguageOnly: true }],
      ['sameLanguageOnly null', { sameLanguageOnly: null }, 400],
      [
        'sameLanguageOnly true, no language',
        { sameLanguageOnly: true },
        400,
        undefined,
        noLanguage,
      ],
      [
        'sameLanguageOnly true with the language of the same body',
        { language: 'fr', sameLanguageOnly: true },
        200,
        { language: 'fr', sameLanguageOnly: true },
        noLanguage,
      ],
      [
        'sameLanguageOnly true with the language cleared by the same body',
        { language: null, sameLanguageOnly: true },
        400,
      ],
      [
        'sameLanguageOnly false with the language cleared',
        { language: null, sameLanguageOnly: false },
        200,
        { language: null },
      ],
      [
        'sameLanguageOnly false',
        { sameLanguageOnly: false },
        200,
        { sameLanguageOnly: false },
        { videochat: { sameLanguageOnly: true } },
      ],
      // showName
      ['showName true', { showName: true }, 200, { nickname: 'THE_USERNAME' }],
      [
        'showName false',
        { showName: false },
        200,
        { nickname: null },
        { videochat: { nickname: 'shown' } },
      ],
      ['showName null', { showName: null }, 400],
      ['showName a string', { showName: 'yes' }, 400],
      ['showName true without a username', { showName: true }, 409, undefined, { username: null }],
      ['showName false without a username', { showName: false }, 200, {}, { username: null }],
      // peakAlerts
      ['peakAlerts true', { peakAlerts: true }, 200, { peakAlerts: true }],
      ['peakAlerts false', { peakAlerts: false }, 200, {}, { videochat: { peakAlerts: false } }],
      ['peakAlerts null', { peakAlerts: null }, 400],
      ['peakAlerts a number', { peakAlerts: 1 }, 400],
      // strict
      ['gender', { gender: 'WOMAN' }, 400],
      ['country', { country: 'FR' }, 400],
      ['username', { username: 'someone' }, 400],
      ['nickname', { nickname: 'someone' }, 400],
      ['birth year', { birthYear: 1980 }, 400],
      ['pushAlerts (no such field)', { pushAlerts: true }, 400],
      ['unknown next to a valid one', { language: 'fr', surprise: 1 }, 400],
      ['not an object', [], 400],
    ];

    it.each(cells.filter((cell) => cell[2] === 200))(
      '%s',
      async (_name, body, status, delta = {}, options = {}) => {
        const who = await person(options);
        await freeze(who);
        const before = await videoRow(who);
        const expected = JSON.parse(JSON.stringify(delta).replace('THE_USERNAME', who.username));
        const res = await patchVideo(who, body);
        expect([res.status, res.status === status ? '' : JSON.stringify(res.body)]).toEqual([
          status,
          '',
        ]);
        const after = await videoRow(who);
        const changes = Object.keys(expected).length > 0;
        expect(after).toEqual({
          ...before,
          ...expected,
          updatedAt: changes ? after.updatedAt : FIXED,
        });
        expect(res.body).toMatchObject({
          nickname: after.nickname,
          seeking: after.seeking,
          language: after.language,
          sameCountryOnly: after.sameCountryOnly,
          sameLanguageOnly: after.sameLanguageOnly,
          interests: after.interests,
        });
      },
    );

    it.each(cells.filter((cell) => cell[2] !== 200))(
      '%s: refused, and not even updated_at is written',
      async (_name, body, status, _delta, options = {}) => {
        const who = await person(options);
        await freeze(who);
        const before = await videoRow(who);
        const res = await patchVideo(who, body);
        expect([res.status, res.status === status ? '' : JSON.stringify(res.body)]).toEqual([
          status,
          '',
        ]);
        expect(await videoRow(who)).toEqual(before);
      },
    );

    it('answers the rule between fields with the path of the field', async () => {
      const noCountry = await person({ videochat: { country: null } });
      const first = await patchVideo(noCountry, { sameCountryOnly: true });
      expect(first.body.errors).toEqual([{ path: 'sameCountryOnly', message: expect.any(String) }]);
      const noLang = await person(noLanguage);
      const second = await patchVideo(noLang, { sameLanguageOnly: true });
      expect(second.body.errors).toEqual([
        { path: 'sameLanguageOnly', message: expect.any(String) },
      ]);
    });

    it('showName writes the username of the account, not a name from the request', async () => {
      const who = await person();
      const res = await patchVideo(who, { showName: true });
      expect([res.status, res.body.nickname]).toEqual([200, who.username]);
    });
  });

  // ---- The rules between fields, against the stored row ----------------------------------------

  describe('the rules between fields are judged on the stored row', () => {
    it('sameCountry: true passes while the stored country is there, and 400 once it is not', async () => {
      const who = await person();
      expect((await patchSwipe(who, { sameCountry: true })).status).toBe(200);
      // The row changes behind the request's back (as the account clearing the country does).
      await prisma.swipeProfile.update({
        where: { userId: who.id },
        data: { country: null, sameCountry: false },
      });
      expect((await patchSwipe(who, { sameCountry: true })).status).toBe(400);
      expect((await patchSwipe(who, { sameCountry: false })).status).toBe(200);
    });

    it('sameCountryOnly: the stored country of the Videochat profile decides, not the account', async () => {
      const who = await person();
      await prisma.videochatProfile.update({ where: { userId: who.id }, data: { country: null } });
      expect((await patchVideo(who, { sameCountryOnly: true })).status).toBe(400);
      await prisma.videochatProfile.update({ where: { userId: who.id }, data: { country: 'FR' } });
      expect((await patchVideo(who, { sameCountryOnly: true })).status).toBe(200);
    });

    it('sameLanguageOnly: the stored language decides when the body has none, the body when it has', async () => {
      const who = await person();
      await prisma.videochatProfile.update({ where: { userId: who.id }, data: { language: null } });
      expect((await patchVideo(who, { sameLanguageOnly: true })).status).toBe(400);
      expect((await patchVideo(who, { language: 'de', sameLanguageOnly: true })).status).toBe(200);
      const stored = await videoRow(who);
      expect([stored.language, stored.sameLanguageOnly]).toEqual(['de', true]);
      expect((await patchVideo(who, { language: null })).status).toBe(200);
      const cleared = await videoRow(who);
      expect([cleared.language, cleared.sameLanguageOnly]).toEqual([null, false]);
    });
  });

  // ---- PUT keeps working -----------------------------------------------------------------------

  describe('PUT is as it was, and PATCH and PUT do not disturb each other', () => {
    const putBody = { seeking: ['WOMAN'], interests: ['art'], ageMin: 22, ageMax: 44 };

    it('Swipe: the old page writes all its fields (the missing ones take their defaults) after a PATCH, and a PATCH after it keeps what it wrote', async () => {
      const who = await person();
      expect((await patchSwipe(who, { bio: 'from patch', blurPhotos: true })).status).toBe(200);
      expect((await putSwipe(who, putBody)).status).toBe(200);
      const afterPut = await swipeRow(who);
      // As today: a PUT without them resets the bio (null) and the switches (their defaults).
      expect([afterPut.bio, afterPut.blurPhotos, afterPut.emailAlerts, afterPut.ageMin]).toEqual([
        null,
        false,
        true,
        22,
      ]);
      expect((await patchSwipe(who, { bio: 'again' })).status).toBe(200);
      const after = await swipeRow(who);
      expect([after.bio, after.seeking, after.interests, after.ageMax]).toEqual([
        'again',
        ['WOMAN'],
        ['art'],
        44,
      ]);
    });

    it('Swipe: PUT still takes gender and country, as today', async () => {
      const who = await person();
      const res = await putSwipe(who, { ...putBody, gender: 'WOMAN', country: 'FR' });
      expect(res.status).toBe(200);
      expect([(await userRow(who)).gender, (await userRow(who)).country]).toEqual(['WOMAN', 'FR']);
    });

    it('Videochat: PUT writes its fields after a PATCH, and the PATCH after keeps them', async () => {
      const who = await person();
      expect((await patchVideo(who, { peakAlerts: true, showName: true })).status).toBe(200);
      const put = await putVideo(who, {
        seeking: ['WOMAN'],
        language: 'fr',
        sameCountryOnly: false,
        sameLanguageOnly: false,
      });
      expect(put.status).toBe(200);
      const afterPut = await videoRow(who);
      // PUT without `nickname` leaves the name, and peak alerts are not its field.
      expect([afterPut.seeking, afterPut.language, afterPut.interests, afterPut.nickname]).toEqual([
        ['WOMAN'],
        'fr',
        [],
        who.username,
      ]);
      expect(afterPut.peakAlerts).toBe(true);
      expect((await patchVideo(who, { interests: ['art'] })).status).toBe(200);
      const after = await videoRow(who);
      expect([after.seeking, after.language, after.interests]).toEqual([['WOMAN'], 'fr', ['art']]);
    });
  });

  // ---- Now ---------------------------------------------------------------------------------

  describe('Now: a changed filter is 409 and nothing of the request is written', () => {
    it('refuses every filter field, with the other fields of the same body not written either (updated_at too)', async () => {
      const bodies: Record<string, unknown>[] = [
        { bio: 'must not stay', seeking: ['WOMAN'] },
        { bio: 'must not stay', ageMin: 25, ageMax: 40 },
        { bio: 'must not stay', ageMin: 21, ageMax: 50 },
        { bio: 'must not stay', ageMin: 20, ageMax: 49 },
        { bio: 'must not stay', sameCountry: true },
        { blurPhotos: true, interests: ['art'], seeking: [] },
      ];
      for (const body of bodies) {
        const who = await person();
        await on(who);
        await freeze(who);
        const before = await swipeRow(who);
        const res = await patchSwipe(who, body);
        expect([JSON.stringify(body), res.status, res.body.code]).toEqual([
          JSON.stringify(body),
          409,
          'NOW_ACTIVE',
        ]);
        expect(await swipeRow(who)).toEqual(before);
        expect(before.updatedAt).toEqual(FIXED);
      }
    });

    it('lets the same value of a filter pass, with the rest written', async () => {
      const who = await person();
      await on(who);
      const res = await patchSwipe(who, {
        bio: 'written',
        seeking: ['MAN'],
        ageMin: 20,
        ageMax: 50,
        sameCountry: false,
        blurPhotos: true,
      });
      expect(res.status).toBe(200);
      const row = await swipeRow(who);
      expect([row.bio, row.blurPhotos, row.seeking, row.ageMin]).toEqual([
        'written',
        true,
        ['MAN'],
        20,
      ]);
    });

    it('does not lock the fields that are no filter, nor a person who is not on, nor a city that is off', async () => {
      const on1 = await person();
      await on(on1);
      expect(
        (
          await patchSwipe(on1, {
            bio: 'a',
            interests: ['art'],
            emailAlerts: false,
            blurPhotos: true,
          })
        ).status,
      ).toBe(200);
      const off1 = await person();
      expect((await patchSwipe(off1, { seeking: ['WOMAN'], ageMin: 30, ageMax: 40 })).status).toBe(
        200,
      );
      const city = await person();
      await on(city);
      await setStages('EVERYONE', 'OFF');
      expect((await patchSwipe(city, { seeking: ['WOMAN'] })).status).toBe(200);
    });

    it('Now off: the lock is asked with the resulting values and takes no query', async () => {
      const who = await person();
      const asked = vi.spyOn(off.get(SwipeNowService), 'assertUnlocked');
      const locked = vi.spyOn(off.get(SwipeNowRepository), 'lockOn');
      const res = await patchSwipe(who, { seeking: ['WOMAN'], bio: 'x' }, off);
      expect(res.status).toBe(200);
      expect(asked).toHaveBeenCalledTimes(1);
      expect(asked.mock.calls[0]![1]).toBe(who.id);
      // What the person ends with: the new `seeking`, the stored range and switch.
      expect(asked.mock.calls[0]![2]).toEqual({
        seeking: ['WOMAN'],
        ageMin: 20,
        ageMax: 50,
        sameCountry: false,
      });
      expect(locked).not.toHaveBeenCalled();
    });

    it('Now on: the lock is asked with the resulting values, the stored ones for what the body leaves out', async () => {
      const who = await person();
      const asked = vi.spyOn(app.get(SwipeNowService), 'assertUnlocked');
      expect((await patchSwipe(who, { bio: 'x' })).status).toBe(200);
      expect(asked.mock.calls[0]![2]).toEqual({
        seeking: ['MAN'],
        ageMin: 20,
        ageMax: 50,
        sameCountry: false,
      });
    });
  });

  // ---- Empty bodies and bodies that change nothing ---------------------------------------------

  describe('an empty body writes nothing', () => {
    it('Swipe: 200, the row and updated_at as they were, and no UPDATE sent', async () => {
      const who = await person();
      await freeze(who);
      const before = await swipeRow(who);
      const sql = recordSql();
      const res = await patchSwipe(who, {});
      sql.restore();
      expect(res.status).toBe(200);
      expect(await swipeRow(who)).toEqual(before);
      expect(sql.seen.filter((text) => /^update\b/i.test(text))).toEqual([]);
      expect(res.body.profile).toMatchObject({ bio: 'old', seeking: ['MAN'] });
    });

    it('Swipe: the same values as stored write nothing either', async () => {
      const who = await person();
      await freeze(who);
      const before = await swipeRow(who);
      const sql = recordSql();
      const res = await patchSwipe(who, {
        bio: 'old',
        seeking: ['MAN'],
        interests: ['music'],
        ageMin: 20,
        ageMax: 50,
        sameCountry: false,
        emailAlerts: true,
        blurPhotos: false,
      });
      sql.restore();
      expect(res.status).toBe(200);
      expect(await swipeRow(who)).toEqual(before);
      expect(sql.seen.filter((text) => /^update\b/i.test(text))).toEqual([]);
    });

    it('Videochat: 200, nothing written and no UPDATE sent, also for the same values', async () => {
      const who = await person();
      await freeze(who);
      const before = await videoRow(who);
      const sql = recordSql();
      const empty = await patchVideo(who, {});
      const same = await patchVideo(who, {
        seeking: ['MAN'],
        interests: ['music'],
        language: 'es',
        sameCountryOnly: false,
        sameLanguageOnly: false,
        peakAlerts: false,
      });
      sql.restore();
      expect([empty.status, same.status]).toEqual([200, 200]);
      expect(await videoRow(who)).toEqual(before);
      expect(sql.seen.filter((text) => /^update\b/i.test(text))).toEqual([]);
    });

    it('Swipe: an empty body still goes through the gate', async () => {
      const old = await person({ swipe: { termsVersion: '2020-01-01.1' } });
      expect((await patchSwipe(old, {})).status).toBe(409);
      const none = await person({ swipe: false });
      expect((await patchSwipe(none, {})).status).toBe(409);
    });
  });

  // ---- Gates by app ----------------------------------------------------------------------------

  describe('gates by app', () => {
    it('Swipe PATCH: 401 without a token, 409 not entered or old terms, 403 suspended', async () => {
      expect((await api(app).patch('/v1/swipe/profile').send({})).status).toBe(401);
      const none = await person({ swipe: false });
      const old = await person({ swipe: { termsVersion: '2020-01-01.1' } });
      const suspended = await person({ swipe: { suspendedAt: new Date(), suspensionReason: 't' } });
      const ended = await person({
        swipe: {
          suspendedAt: new Date(Date.now() - 3600_000),
          suspendedUntil: new Date(Date.now() - 1000),
        },
      });
      const body = { bio: 'x' };
      expect((await patchSwipe(none, body)).status).toBe(409);
      expect((await patchSwipe(old, body)).status).toBe(409);
      expect((await patchSwipe(suspended, body)).status).toBe(403);
      expect((await patchSwipe(ended, body)).status).toBe(200);
      expect((await swipeRow(old)).bio).toBe('old');
      expect((await swipeRow(suspended)).bio).toBe('old');
    });

    it('Videochat PATCH: 401 without a token, 409 without a profile, and no more gate than that', async () => {
      expect((await api(app).patch('/v1/videochat/profile').send({})).status).toBe(401);
      const none = await person({ videochat: false });
      expect((await patchVideo(none, { peakAlerts: true })).status).toBe(409);
      const old = await person({ videochat: { termsVersion: '2020-01-01.1' } });
      const suspended = await person({
        videochat: { suspendedAt: new Date(), suspensionReason: 't' },
      });
      expect((await patchVideo(old, { peakAlerts: true })).status).toBe(200);
      expect((await patchVideo(suspended, { peakAlerts: true })).status).toBe(200);
    });

    it('the app of one does not open the other: Swipe without Videochat, Videochat without Swipe', async () => {
      const onlySwipe = await person({ videochat: false });
      const onlyVideo = await person({ swipe: false });
      expect((await patchSwipe(onlySwipe, { bio: 'ok' })).status).toBe(200);
      expect((await patchVideo(onlySwipe, { peakAlerts: true })).status).toBe(409);
      expect((await patchVideo(onlyVideo, { peakAlerts: true })).status).toBe(200);
      expect((await patchSwipe(onlyVideo, { bio: 'x' })).status).toBe(409);
      expect((await card(onlyVideo)).status).toBe(409);
    });
  });

  // ---- The entry to Videochat and the name -------------------------------------------------------

  describe('PUT /videochat/me: a new member shows the username, whoever is in keeps their choice', () => {
    const OLD = '2026-11-17.1';

    it('a new member starts with the username of the account shown, in the row and in the answer', async () => {
      const who = await person({ videochat: false });
      const res = await enter(who);
      expect([res.status, res.body.profile.nickname]).toEqual([200, who.username]);
      const row = await videoRow(who);
      expect([row.nickname, row.gender, row.country, row.termsVersion]).toEqual([
        who.username,
        'MAN',
        'ES',
        VIDEOCHAT_TERMS_VERSION,
      ]);
      // It follows a later change of the username, as any shown name.
      const renamed = await api(app)
        .put('/v1/auth/me/username')
        .set(who.auth)
        .send({ username: `ren_${tag}` });
      expect(renamed.status).toBe(200);
      expect((await videoRow(who)).nickname).toBe(`ren_${tag}`);
    });

    it.each([
      ['hidden', () => null],
      ['shown', (who: Person) => who.username],
    ] as const)(
      'a member whose name was %s accepts the new rules and keeps it so',
      async (_name, name) => {
        const who = await person({ videochat: { termsVersion: OLD } });
        await prisma.videochatProfile.update({
          where: { userId: who.id },
          data: { nickname: name(who) },
        });
        const before = await api(app).get('/v1/videochat/me').set(who.auth);
        expect([before.body.onboarded, before.body.profile.nickname]).toEqual([false, name(who)]);
        const res = await enter(who);
        expect([res.status, res.body.onboarded, res.body.profile.nickname]).toEqual([
          200,
          true,
          name(who),
        ]);
        const row = await videoRow(who);
        expect([row.nickname, row.termsVersion]).toEqual([name(who), VIDEOCHAT_TERMS_VERSION]);
        // Accepting the same rules again changes nothing either.
        expect((await enter(who)).status).toBe(200);
        expect((await videoRow(who)).nickname).toBe(name(who));
      },
    );

    it('a form with the old rules is a 409 and writes nothing, for a new member and for one who is in', async () => {
      expect(VIDEOCHAT_TERMS_VERSION > OLD).toBe(true);
      const fresh = await person({ videochat: false });
      expect((await enter(fresh, OLD)).status).toBe(409);
      expect(await prisma.videochatProfile.findUnique({ where: { userId: fresh.id } })).toBeNull();
      const member = await person({ videochat: { termsVersion: OLD, nickname: null } });
      expect((await enter(member, OLD)).status).toBe(409);
      const row = await videoRow(member);
      expect([row.termsVersion, row.nickname]).toEqual([OLD, null]);
    });

    it('an account without a valid username is still refused, and gets no row', async () => {
      for (const username of [null, `do.t_${tag}`]) {
        const who = await person({ videochat: false, swipe: false, username });
        const res = await enter(who);
        expect([res.status, res.body.code]).toEqual([409, 'ACCOUNT_INCOMPLETE']);
        expect(await prisma.videochatProfile.findUnique({ where: { userId: who.id } })).toBeNull();
      }
    });

    it('a username change first: the entry shows the new name, never the one it read before', async () => {
      const who = await person({ videochat: false });
      const renaming = await hold(async (tx) => {
        await tx.user.update({ where: { id: who.id }, data: { username: `late_${tag}` } });
      });
      const entry = enter(who);
      await waiting(1);
      renaming.release();
      await renaming.finished;
      const res = await entry;
      expect([res.status, res.body.profile.nickname]).toEqual([200, `late_${tag}`]);
      expect((await videoRow(who)).nickname).toBe(`late_${tag}`);
    });

    it('then PATCH and PUT work as before: showName hides and shows, PUT without a name leaves it', async () => {
      const who = await person({ videochat: false });
      await enter(who);
      expect((await patchVideo(who, { showName: false })).body.nickname).toBeNull();
      const put = {
        seeking: [],
        language: null,
        sameCountryOnly: false,
        sameLanguageOnly: false,
      };
      expect((await putVideo(who, put)).body.nickname).toBeNull();
      expect((await patchVideo(who, { showName: true })).body.nickname).toBe(who.username);
      expect((await putVideo(who, put)).body.nickname).toBe(who.username);
      expect((await putVideo(who, { ...put, nickname: null })).body.nickname).toBeNull();
    });

    it('the status carries peakAlerts, which My profile shows', async () => {
      const who = await person({ videochat: { peakAlerts: true } });
      const res = await api(app).get('/v1/videochat/me').set(who.auth);
      expect(res.body.peakAlerts).toBe(true);
    });
  });

  // ---- The card --------------------------------------------------------------------------------

  describe('GET /swipe/me/card', () => {
    const KEYS = [
      'age',
      'bio',
      'canVote',
      'country',
      'gender',
      'highlights',
      'interests',
      'lovesYou',
      'matchId',
      'mine',
      'nickname',
      'photos',
      'verified',
    ];

    it('is my page as others see it: exactly these fields, only LIVE public photos', async () => {
      const who = await person({ swipe: { bio: 'me', interests: ['art'], gender: 'WOMAN' } });
      const newest = await prisma.swipePhoto.create({
        data: {
          ref: `N${randomUUID().replaceAll('-', '').slice(0, 7).toUpperCase()}`,
          ownerId: who.id,
          storageKey: `${randomUUID()}.webp`,
          width: 10,
          height: 10,
          hash: 'f0f0f0f00f0f0f0f',
          status: 'LIVE',
          createdAt: new Date(Date.now() + 1000),
        },
      });
      for (const extra of [
        { status: 'HIDDEN' as const },
        { status: 'REJECTED' as const },
        { status: 'PENDING' as const },
        { status: 'LIVE' as const, inAlbum: true },
        { status: 'LIVE' as const, deletedAt: new Date() },
      ]) {
        await prisma.swipePhoto.create({
          data: {
            ref: `X${randomUUID().replaceAll('-', '').slice(0, 7).toUpperCase()}`,
            ownerId: who.id,
            storageKey: `${randomUUID()}.webp`,
            width: 10,
            height: 10,
            hash: 'f0f0f0f00f0f0f0f',
            ...extra,
          },
        });
      }
      const res = await card(who);
      expect(res.status).toBe(200);
      expect(Object.keys(res.body).toSorted()).toEqual(KEYS);
      expect(res.body).toMatchObject({
        nickname: who.username,
        verified: true,
        age: new Date().getUTCFullYear() - 1990,
        gender: 'WOMAN',
        country: 'ES',
        interests: ['art'],
        bio: 'me',
        lovesYou: false,
        canVote: false,
        matchId: null,
        mine: true,
      });
      const photos = await prisma.swipePhoto.findMany({
        where: { ownerId: who.id, status: 'LIVE', inAlbum: false, deletedAt: null },
        orderBy: { createdAt: 'desc' },
      });
      expect(photos).toHaveLength(2);
      expect(res.body.photos).toEqual(
        photos.map(({ id, ref, width, height }) => ({ id, ref, width, height })),
      );
      expect(res.body.photos[0].id).toBe(newest.id);
      for (const photo of res.body.photos) {
        expect(Object.keys(photo).toSorted()).toEqual(['height', 'id', 'ref', 'width']);
      }
    });

    it('never carries filters, reports, votes, the other apps or a time', async () => {
      const who = await person({
        swipe: { seeking: ['WOMAN'], ageMin: 30, ageMax: 40, sameCountry: true, blurPhotos: true },
      });
      const text = JSON.stringify((await card(who)).body);
      for (const word of [
        'seeking',
        'ageMin',
        'ageMax',
        'sameCountry',
        'blurPhotos',
        'emailAlerts',
        'report',
        'termsVersion',
        'suspen',
        'birthYear',
        'userId',
        'storageKey',
        'updatedAt',
        'createdAt',
        'videochat',
      ]) {
        expect(text).not.toContain(word);
      }
    });

    it('has no age or country for no one it does not have them for: without a birth year, age is null', async () => {
      const who = await person();
      await prisma.swipeProfile.update({
        where: { userId: who.id },
        data: { birthYear: null, country: null },
      });
      const res = await card(who);
      expect([res.body.age, res.body.country]).toEqual([null, null]);
    });

    it('has the gate of the app: 401, 409 not entered or old terms, 403 suspended', async () => {
      expect((await api(app).get('/v1/swipe/me/card')).status).toBe(401);
      const none = await person({ swipe: false });
      const old = await person({ swipe: { termsVersion: '2020-01-01.1' } });
      const suspended = await person({ swipe: { suspendedAt: new Date(), suspensionReason: 't' } });
      expect((await card(none)).status).toBe(409);
      expect((await card(old)).status).toBe(409);
      expect((await card(suspended)).status).toBe(403);
    });

    it('is a 404 for a profile without a nickname, with the one body of the people route', async () => {
      const who = await person({ swipe: { nickname: null } });
      const res = await card(who);
      expect([res.status, res.body.detail]).toEqual([404, 'Profile not found']);
    });

    it('has no limit of the people route and counts no miss; it is never cached', async () => {
      const who = await person();
      await freeze(who);
      let last = 0;
      for (let i = 0; i < 35; i += 1) last = (await card(who)).status;
      expect(last).toBe(200);
      const res = await card(who);
      expect(res.headers['cache-control']).toBe('no-store, private');
      const row = await swipeRow(who);
      expect([row.profileMisses, row.profileMissesSince, row.updatedAt]).toEqual([
        null,
        null,
        FIXED,
      ]);
    });

    it('answers the same as my page of /swipe/people/:username', async () => {
      const who = await person();
      const mine = await card(who);
      const page = await api(app).get(`/v1/swipe/people/${who.username}`).set(who.auth);
      expect(page.status).toBe(200);
      expect(mine.body).toEqual(page.body);
    });
  });

  // ---- The races -------------------------------------------------------------------------------

  describe('races, in real transactions with a barrier on the locks', () => {
    it('two sections saved at once (two tabs): both stay', async () => {
      const who = await person();
      const first = stopPatch('swipe');
      const a = patchSwipe(who, { bio: 'from tab one', interests: ['art'] });
      await first.inside;
      const b = patchSwipe(who, { blurPhotos: true, emailAlerts: false });
      await waiting(1);
      first.release();
      expect([(await a).status, (await b).status]).toEqual([200, 200]);
      const row = await swipeRow(who);
      expect([row.bio, row.interests, row.blurPhotos, row.emailAlerts]).toEqual([
        'from tab one',
        ['art'],
        true,
        false,
      ]);
    });

    it('the same field twice: the last one stays', async () => {
      const who = await person();
      const first = stopPatch('swipe');
      const a = patchSwipe(who, { bio: 'first' });
      await first.inside;
      const b = patchSwipe(who, { bio: 'second' });
      await waiting(1);
      first.release();
      expect([(await a).status, (await b).status]).toEqual([200, 200]);
      expect((await swipeRow(who)).bio).toBe('second');
    });

    it('Videochat: two sections at once both stay, the same field twice the last', async () => {
      const who = await person();
      const first = stopPatch('videochat');
      const a = patchVideo(who, { interests: ['art'], language: 'fr' });
      await first.inside;
      const b = patchVideo(who, { peakAlerts: true, language: 'de' });
      await waiting(1);
      first.release();
      expect([(await a).status, (await b).status]).toEqual([200, 200]);
      const row = await videoRow(who);
      expect([row.interests, row.peakAlerts, row.language]).toEqual([['art'], true, 'de']);
    });

    it('PATCH in flight against the account clearing the country: the end is a null country and the switch off', async () => {
      const who = await person({ swipe: { sameCountry: false } });
      const first = stopPatch('swipe');
      const a = patchSwipe(who, { sameCountry: true });
      await first.inside;
      const b = fire(api(off).patch('/v1/auth/me/profile').set(who.auth).send({ country: null }));
      await waiting(1);
      first.release();
      expect([(await a).status, (await b).status]).toEqual([200, 200]);
      const row = await swipeRow(who);
      expect([row.country, row.sameCountry, (await userRow(who)).country]).toEqual([
        null,
        false,
        null,
      ]);
    });

    it('Videochat: the same, with sameCountryOnly', async () => {
      const who = await person();
      const first = stopPatch('videochat');
      const a = patchVideo(who, { sameCountryOnly: true });
      await first.inside;
      const b = fire(api(off).patch('/v1/auth/me/profile').set(who.auth).send({ country: null }));
      await waiting(1);
      first.release();
      expect([(await a).status, (await b).status]).toEqual([200, 200]);
      const row = await videoRow(who);
      expect([row.country, row.sameCountryOnly]).toEqual([null, false]);
    });

    it('the account clearing the country first: the PATCH that comes after is a 400 and writes nothing', async () => {
      const who = await person();
      await freeze(who);
      // The account's own statements, held half way (it is the first row it takes).
      const clearing = await hold(async (tx) => {
        await tx.user.update({ where: { id: who.id }, data: { country: null } });
        await tx.swipeProfile.update({
          where: { userId: who.id },
          data: { country: null, sameCountry: false },
        });
      });
      const patch = patchSwipe(who, { sameCountry: true, bio: 'must not stay' });
      await waiting(1);
      clearing.release();
      await clearing.finished;
      const res = await patch;
      expect([res.status, res.body.errors[0].path]).toEqual([400, 'sameCountry']);
      expect([(await swipeRow(who)).sameCountry, (await swipeRow(who)).bio]).toEqual([
        false,
        'old',
      ]);
    });

    it('PATCH in flight against a username change: the name shown is the one the account ends with', async () => {
      // Hidden before: the rename alone would not write it.
      const who = await person({ videochat: { nickname: null } });
      const first = stopPatch('videochat');
      const a = patchVideo(who, { showName: true });
      await first.inside;
      const rename = fire(
        api(off)
          .put('/v1/auth/me/username')
          .set(who.auth)
          .send({ username: `new_${tag}` }),
      );
      await waiting(1);
      first.release();
      expect([(await a).status, (await rename).status]).toEqual([200, 200]);
      const user = await userRow(who);
      expect(user.username).toBe(`new_${tag}`);
      expect((await videoRow(who)).nickname).toBe(`new_${tag}`);
    });

    it('a username change first: showName writes the new name, never the one it would have read before', async () => {
      const who = await person({ videochat: { nickname: null } });
      const renaming = await hold(async (tx) => {
        await tx.user.update({ where: { id: who.id }, data: { username: `later_${tag}` } });
      });
      const patch = patchVideo(who, { showName: true });
      await waiting(1);
      renaming.release();
      await renaming.finished;
      const res = await patch;
      expect([res.status, res.body.nickname]).toEqual([200, `later_${tag}`]);
      expect((await videoRow(who)).nickname).toBe(`later_${tag}`);
    });

    it('PATCH in flight against the start of Now: the start waits, and the filters it saw are the new ones', async () => {
      const who = await person();
      const first = stopPatch('swipe');
      const a = patchSwipe(who, { seeking: ['WOMAN'], bio: 'before Now' });
      await first.inside;
      const start = fire(
        api(app)
          .put('/v1/swipe/now')
          .set(who.auth)
          .send({ cityId, intention: 'DRINK', minutes: 60 }),
      );
      await waiting(1);
      first.release();
      expect([(await a).status, (await start).status]).toEqual([200, 200]);
      expect((await swipeRow(who)).seeking).toEqual(['WOMAN']);
      expect(await prisma.swipeAvailability.count({ where: { userId: who.id } })).toBe(1);
    });

    it('the start of Now first: the PATCH that comes after sees it, 409 and nothing written', async () => {
      const who = await person();
      await freeze(who);
      const before = await swipeRow(who);
      // What a start does: the account row (read), the profile row, then the availability.
      const starting = await hold(async (tx) => {
        await tx.$queryRaw`SELECT id FROM users WHERE id = ${who.id}::uuid FOR KEY SHARE`;
        await tx.$queryRaw`SELECT 1 FROM swipe_profiles WHERE user_id = ${who.id}::uuid FOR UPDATE`;
        await tx.swipeAvailability.create({
          data: {
            userId: who.id,
            cityId,
            intention: 'DRINK',
            expiresAt: new Date(Date.now() + 3600_000),
          },
        });
      });
      const patch = patchSwipe(who, { seeking: ['WOMAN'], bio: 'must not stay' });
      await waiting(1);
      starting.release();
      await starting.finished;
      const res = await patch;
      expect([res.status, res.body.code]).toEqual([409, 'NOW_ACTIVE']);
      expect(await swipeRow(who)).toEqual(before);
    });

    it('Swipe, Now on: a writer that holds the account row and then wants the profile does not deadlock with the PATCH', async () => {
      const who = await person();
      await on(who);
      await freeze(who);
      // What the username change does: the account row first, the profile row after.
      const writing = await hold(
        async (tx) => {
          await tx.$queryRaw`SELECT id FROM users WHERE id = ${who.id}::uuid FOR NO KEY UPDATE`;
        },
        async (tx) => {
          await tx.$queryRaw`SELECT 1 FROM swipe_profiles WHERE user_id = ${who.id}::uuid FOR UPDATE`;
        },
      );
      // Not a filter that changes: the lock of Now takes the account row again, at the same strength.
      const patch = patchSwipe(who, { bio: 'after the writer', seeking: ['MAN'] });
      await waiting(1);
      writing.release();
      await writing.finished;
      const res = await patch;
      expect([res.status, (await swipeRow(who)).bio]).toEqual([200, 'after the writer']);
    });

    it('Swipe, Now on: the same with a changed filter, which is a 409 and writes nothing', async () => {
      const who = await person();
      await on(who);
      await freeze(who);
      const before = await swipeRow(who);
      const writing = await hold(
        async (tx) => {
          await tx.$queryRaw`SELECT id FROM users WHERE id = ${who.id}::uuid FOR NO KEY UPDATE`;
        },
        async (tx) => {
          await tx.$queryRaw`SELECT 1 FROM swipe_profiles WHERE user_id = ${who.id}::uuid FOR UPDATE`;
        },
      );
      const patch = patchSwipe(who, { bio: 'must not stay', seeking: ['WOMAN'] });
      await waiting(1);
      writing.release();
      await writing.finished;
      const res = await patch;
      expect([res.status, res.body.code]).toEqual([409, 'NOW_ACTIVE']);
      expect(await swipeRow(who)).toEqual(before);
    });

    it('a suspension first: the PATCH that comes after is a 403 and writes nothing', async () => {
      const who = await person();
      await freeze(who);
      const suspending = await hold(async (tx) => {
        await tx.swipeProfile.update({
          where: { userId: who.id },
          data: { suspendedAt: new Date(), suspensionReason: 'held' },
        });
      });
      const patch = patchSwipe(who, { bio: 'must not stay' });
      await waiting(1);
      suspending.release();
      await suspending.finished;
      expect((await patch).status).toBe(403);
      expect((await swipeRow(who)).bio).toBe('old');
    });

    it('PATCH in flight against a real suspension: the PATCH it ordered before is kept, the suspension comes after', async () => {
      const who = await person();
      const first = stopPatch('swipe');
      const a = patchSwipe(who, { bio: 'kept' });
      await first.inside;
      const suspend = fire(
        api(app)
          .post(`/v1/admin/swipe/users/${who.id}/suspend`)
          .set(admin.auth)
          .send({ reason: 'Test', duration: '24h', category: 'SPAM' }),
      );
      await waiting(1);
      first.release();
      expect([(await a).status, (await suspend).status]).toEqual([200, 204]);
      const row = await swipeRow(who);
      expect([row.bio, row.suspendedAt === null]).toEqual(['kept', false]);
    });

    it('an account deleted first: the PATCH of either app is a 401 and writes nothing', async () => {
      const who = await person();
      const deleting = await hold(async (tx) => {
        await tx.user.delete({ where: { id: who.id } });
      });
      const swipe = patchSwipe(who, { bio: 'x' });
      const video = patchVideo(who, { peakAlerts: true });
      await waiting(2);
      deleting.release();
      await deleting.finished;
      expect([(await swipe).status, (await video).status]).toEqual([401, 401]);
      expect(await prisma.swipeProfile.count({ where: { userId: who.id } })).toBe(0);
    });
  });

  // ---- The account's rule ----------------------------------------------------------------------

  describe('the account: clearing the country turns the switches off in the same transaction', () => {
    it('Swipe and Videochat both lose their "only my country" with the country', async () => {
      const who = await person({
        swipe: { sameCountry: true },
        videochat: { sameCountryOnly: true },
      });
      const res = await api(off).patch('/v1/auth/me/profile').set(who.auth).send({ country: null });
      expect(res.status).toBe(200);
      const [swipe, video, user] = await Promise.all([swipeRow(who), videoRow(who), userRow(who)]);
      expect([
        user.country,
        swipe.country,
        swipe.sameCountry,
        video.country,
        video.sameCountryOnly,
      ]).toEqual([null, null, false, null, false]);
    });

    it('a country that is only changed leaves the switches on', async () => {
      const who = await person({
        swipe: { sameCountry: true },
        videochat: { sameCountryOnly: true },
      });
      expect(
        (await api(off).patch('/v1/auth/me/profile').set(who.auth).send({ country: 'FR' })).status,
      ).toBe(200);
      expect([(await swipeRow(who)).sameCountry, (await videoRow(who)).sameCountryOnly]).toEqual([
        true,
        true,
      ]);
    });

    it('is one transaction: while its last write waits, nothing of it can be seen', async () => {
      const who = await person({
        swipe: { sameCountry: true },
        videochat: { sameCountryOnly: true },
      });
      // The last row it writes is Swipe's: keep it, so the request stops after the two before.
      const blocker = await hold(async (tx) => {
        await tx.$queryRaw`SELECT 1 FROM swipe_profiles WHERE user_id = ${who.id}::uuid FOR UPDATE`;
      });
      const pending = fire(
        api(off).patch('/v1/auth/me/profile').set(who.auth).send({ country: null }),
      );
      await waiting(1);
      const during = await Promise.all([userRow(who), videoRow(who)]);
      expect([during[0].country, during[1].country, during[1].sameCountryOnly]).toEqual([
        'ES',
        'ES',
        true,
      ]);
      blocker.release();
      await blocker.finished;
      expect((await pending).status).toBe(200);
      expect([(await userRow(who)).country, (await videoRow(who)).sameCountryOnly]).toEqual([
        null,
        false,
      ]);
    });

    it('while Now is on it is a 409 and nothing is cleared', async () => {
      const who = await person({
        swipe: { sameCountry: true },
        videochat: { sameCountryOnly: true },
      });
      await on(who);
      const res = await api(app).patch('/v1/auth/me/profile').set(who.auth).send({ country: null });
      expect([res.status, res.body.code]).toEqual([409, 'NOW_ACTIVE']);
      expect([
        (await userRow(who)).country,
        (await swipeRow(who)).sameCountry,
        (await videoRow(who)).sameCountryOnly,
      ]).toEqual(['ES', true, true]);
    });
  });

  // ---- What it costs ---------------------------------------------------------------------------

  describe('what a request costs with Now off', () => {
    it('Swipe: PATCH sends the statements of PUT, less its first read, plus the ones of the transaction', async () => {
      const who = await person();
      const put = await statementsOf(() =>
        putSwipe(who, { seeking: ['MAN'], interests: [], bio: 'a' }, off),
      );
      const patch = await statementsOf(() => patchSwipe(who, { bio: 'b' }, off));
      // PUT: the profile's read, its update and the three reads of the status. PATCH: the same
      // with the design's transaction around the read: BEGIN, the account row, the profile row
      // (and the read), COMMIT, so four statements more.
      expect([put.length, patch.length]).toEqual([5, 9]);
      expect(patch.filter((text) => /for no key update/i.test(text))).toHaveLength(1);
      expect(
        patch.filter((text) => /for update$/i.test(text) && /swipe_profiles/.test(text)),
      ).toHaveLength(1);
    });

    it('Videochat: the same', async () => {
      const who = await person();
      const put = await statementsOf(() =>
        putVideo(
          who,
          { seeking: ['MAN'], language: 'es', sameCountryOnly: false, sameLanguageOnly: false },
          off,
        ),
      );
      const patch = await statementsOf(() => patchVideo(who, { peakAlerts: true }, off));
      // PUT: the read and the update. PATCH: the transaction's four more.
      expect([put.length, patch.length]).toEqual([2, 6]);
      expect(patch.filter((text) => /for key share/i.test(text))).toHaveLength(1);
    });
  });
});

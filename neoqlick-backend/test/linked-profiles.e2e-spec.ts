import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import * as argon2 from 'argon2';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { configureApp } from '../src/app.setup.js';
import { AppConfigService } from '../src/config/app-config.service.js';
import { Role } from '../src/generated/prisma/client.js';
import { AdultSafetyService } from '../src/modules/adult/adult-safety.service.js';
import { LINKS_TEXT_VERSION } from '../src/modules/adult/adult-links.rules.js';
import { SWIPE_TERMS_VERSION } from '../src/modules/swipe/swipe.schemas.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

const PASSWORD = 'e2e-linked-profiles-password-1';
const tag = randomUUID().slice(0, 6);
const HOUR = 60 * 60 * 1000;

type Person = {
  id: string;
  /** The Swipe name (the username) and the Cruising nickname, which may differ. */
  swipe: string;
  cruising: string;
  auth: { Authorization: string; 'X-Forwarded-For': string };
};

type Where = { cruising?: boolean; swipe?: boolean; photo?: boolean; cruisingName?: string };

/** Linked profiles: the API step, against the real database. */
describe('linked profiles (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let safety: AdultSafetyService;
  let cruisingVersion: string;
  let passwordHash: string;
  let made = 0;
  const created: string[] = [];
  const server = () => app.getHttpServer();

  /** An account entered where `where` says (both apps and a live public Swipe photo by default). */
  async function member(label: string, where: Where = {}): Promise<Person> {
    made += 1;
    const swipe = `${label.toLowerCase().slice(0, 4)}_${tag}_${made}`;
    const cruising = where.cruisingName ?? `c_${swipe}`;
    const email = `e2e-lp-${swipe}@neoqlick.test`;
    const user = await prisma.user.create({
      data: {
        email,
        name: label,
        role: Role.CLIENT,
        passwordHash,
        username: swipe,
        birthYear: 1990,
        adultConfirmedAt: new Date(),
      },
    });
    created.push(user.id);
    const now = new Date();
    if (where.cruising !== false) {
      await prisma.cruisingProfile.create({
        data: {
          userId: user.id,
          birthYear: 1990,
          termsVersion: cruisingVersion,
          acceptedAt: now,
          nickname: cruising,
        },
      });
    }
    if (where.swipe !== false) {
      await prisma.swipeProfile.create({
        data: {
          userId: user.id,
          adultConfirmedAt: now,
          termsVersion: SWIPE_TERMS_VERSION,
          termsAcceptedAt: now,
          nickname: swipe,
          birthYear: 1990,
        },
      });
      if (where.photo !== false) await photo(user.id);
    }
    const token = await app
      .get(JwtService)
      .signAsync({ sub: user.id, email, name: label, role: Role.CLIENT });
    return {
      id: user.id,
      swipe,
      cruising,
      auth: { Authorization: `Bearer ${token}`, 'X-Forwarded-For': `10.97.${made % 250}.${made}` },
    };
  }

  async function photo(ownerId: string) {
    const id = randomUUID();
    await prisma.swipePhoto.create({
      data: {
        id,
        ref: id.slice(0, 8),
        ownerId,
        storageKey: `e2e-lp/${id}`,
        width: 10,
        height: 10,
        hash: '0000000000000000',
        status: 'LIVE',
      },
    });
  }

  const put = (who: Person, appName: string, body: object) =>
    request(server()).put(`/v1/adult/links/${appName}`).set(who.auth).send(body);
  const on = (who: Person, appName: 'CRUISING' | 'SWIPE') =>
    put(who, appName, { enabled: true, textVersion: LINKS_TEXT_VERSION });
  const both = async (who: Person) => {
    await on(who, 'CRUISING').expect(204);
    await on(who, 'SWIPE').expect(204);
  };
  const links = (who: Person) => request(server()).get('/v1/adult/links').set(who.auth);
  const cruisingPage = (viewer: Person, target: Person) =>
    request(server()).get(`/v1/cruising/members/${target.cruising}`).set(viewer.auth);
  const swipePage = (viewer: Person, target: Person) =>
    request(server()).get(`/v1/swipe/people/${target.swipe}`).set(viewer.auth);
  const rows = (who: Person) => prisma.adultLinkSetting.findMany({ where: { userId: who.id } });

  /** The row both pages would show a viewer, as the other app's name. */
  async function seen(viewer: Person, target: Person) {
    const cruisingRes = await cruisingPage(viewer, target);
    const swipeRes = await swipePage(viewer, target);
    return {
      cruising: cruisingRes.status === 200 ? cruisingRes.body.alsoOn : cruisingRes.status,
      swipe: swipeRes.status === 200 ? swipeRes.body.alsoOn : swipeRes.status,
    };
  }

  beforeAll(async () => {
    const { AppModule } = await import('../src/app.module.js');
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({ bufferLogs: true });
    configureApp(app);
    await app.init();
    prisma = app.get(PrismaService);
    safety = app.get(AdultSafetyService);
    cruisingVersion = app.get(AppConfigService).cruisingTermsVersion;
    passwordHash = await argon2.hash(PASSWORD, { type: argon2.argon2id });
  });

  afterAll(async () => {
    await prisma?.user.deleteMany({ where: { id: { in: created } } });
    await app?.close();
  });

  describe('the pair rule', () => {
    it('shows nothing by default, and the pages are what they were plus an empty list', async () => {
      const owner = await member('Ana');
      const viewer = await member('Bob');
      const res = await cruisingPage(viewer, owner).expect(200);
      expect(res.headers['cache-control']).toBe('no-store, private');
      expect(res.body.alsoOn).toEqual([]);
      expect(Object.keys(res.body).toSorted()).toEqual(
        [
          'alsoOn',
          'age',
          'badges',
          'bio',
          'contributions',
          'country',
          'coverId',
          'health',
          'lookingFor',
          'memberSince',
          'nickname',
          'verified',
          'winked',
        ].toSorted(),
      );
      expect((await swipePage(viewer, owner).expect(200)).body.alsoOn).toEqual([]);
      const mine = await links(owner).expect(200);
      expect(mine.headers['cache-control']).toBe('no-store, private');
      expect(mine.body).toEqual({
        textVersion: LINKS_TEXT_VERSION,
        apps: [
          { app: 'CRUISING', entered: true, enabled: false, shown: false },
          { app: 'SWIPE', entered: true, enabled: false, shown: false },
        ],
      });
    });

    it('shows the other app on both pages only when both switches are on, and off removes both', async () => {
      const owner = await member('Ana', { cruisingName: `cnick_${tag}_${made + 100}` });
      const viewer = await member('Bob');
      await on(owner, 'CRUISING').expect(204);
      // One on: nothing on either page, and the owner is told it is not shown yet.
      expect(await seen(viewer, owner)).toEqual({ cruising: [], swipe: [] });
      const half = (await links(owner).expect(200)).body.apps;
      expect(
        half.map((row: { enabled: boolean; shown: boolean }) => [row.enabled, row.shown]),
      ).toEqual([
        [true, false],
        [false, false],
      ]);
      await on(owner, 'SWIPE').expect(204);
      // Both on: each page names the OTHER app's profile with the name it has there.
      expect(await seen(viewer, owner)).toEqual({
        cruising: [{ app: 'SWIPE', nickname: owner.swipe }],
        swipe: [{ app: 'CRUISING', nickname: owner.cruising }],
      });
      const full = (await links(owner).expect(200)).body.apps;
      expect(full.map((row: { shown: boolean }) => row.shown)).toEqual([true, true]);
      expect(full[0].enabledAt).toEqual(expect.any(String));
      // Turning one off removes the link from both pages at once.
      await put(owner, 'SWIPE', { enabled: false }).expect(204);
      expect(await seen(viewer, owner)).toEqual({ cruising: [], swipe: [] });
      expect(await rows(owner)).toHaveLength(1);
    });

    it("needs the VIEWED person's switches, not the viewer's, and not the viewer's own entry", async () => {
      const owner = await member('Ana');
      // The viewer is in Swipe only, with nothing turned on.
      const viewer = await member('Bob', { cruising: false });
      await both(owner);
      expect((await swipePage(viewer, owner).expect(200)).body.alsoOn).toEqual([
        { app: 'CRUISING', nickname: owner.cruising },
      ]);
    });

    it('does not show a Swipe profile nobody could open (no live public photo)', async () => {
      const owner = await member('Ana', { photo: false });
      const viewer = await member('Bob');
      await both(owner);
      expect(await seen(viewer, owner)).toEqual({ cruising: [], swipe: 404 });
      // A person with a match may open the page without a photo, and so sees the row.
      const [userAId, userBId] =
        owner.id < viewer.id ? [owner.id, viewer.id] : [viewer.id, owner.id];
      await prisma.swipeMatch.create({ data: { userAId, userBId } });
      expect((await swipePage(viewer, owner).expect(200)).body.alsoOn).toEqual([
        { app: 'CRUISING', nickname: owner.cruising },
      ]);
      expect((await cruisingPage(viewer, owner).expect(200)).body.alsoOn).toEqual([
        { app: 'SWIPE', nickname: owner.swipe },
      ]);
    });

    it('previews, on the own page, what a stranger would see', async () => {
      const owner = await member('Ana', { photo: false });
      await both(owner);
      // Without a live public photo nobody else could open the Swipe page: no row is promised.
      expect((await cruisingPage(owner, owner).expect(200)).body.alsoOn).toEqual([]);
      expect(
        (await links(owner).expect(200)).body.apps.map((row: { shown: boolean }) => row.shown),
      ).toEqual([false, false]);
      await photo(owner.id);
      expect((await cruisingPage(owner, owner).expect(200)).body.alsoOn).toEqual([
        { app: 'SWIPE', nickname: owner.swipe },
      ]);
      const card = await request(server()).get('/v1/swipe/me/card').set(owner.auth).expect(200);
      expect(card.body.mine).toBe(true);
      expect(card.body.alsoOn).toEqual([{ app: 'CRUISING', nickname: owner.cruising }]);
    });
  });

  describe('who cannot see the row', () => {
    it('hides it for a block in either direction, and the page keeps its own 404', async () => {
      const owner = await member('Ana');
      const blocker = await member('Bob');
      const blocked = await member('Cy');
      const other = await member('Di');
      await both(owner);
      await safety.block(blocker.id, owner.id, 'SWIPE');
      await safety.block(owner.id, blocked.id, 'CRUISING');
      expect(await seen(blocker, owner)).toEqual({ cruising: 404, swipe: 404 });
      expect(await seen(blocked, owner)).toEqual({ cruising: 404, swipe: 404 });
      expect(await seen(other, owner)).toEqual({
        cruising: [{ app: 'SWIPE', nickname: owner.swipe }],
        swipe: [{ app: 'CRUISING', nickname: owner.cruising }],
      });
    });

    it("asks each app's own block table, whatever the page it is on says", async () => {
      const owner = await member('Ana');
      const swipeBlocker = await member('Bob');
      const cruisingBlocked = await member('Cy');
      await both(owner);
      // A block that is in one app's table only (the shared block writes the three together; this
      // is the row's own check, which must not trust the page's).
      await prisma.swipeBlock.create({ data: { blockerId: swipeBlocker.id, blockedId: owner.id } });
      await prisma.cruisingBlock.create({
        data: { blockerId: owner.id, blockedId: cruisingBlocked.id },
      });
      expect((await cruisingPage(swipeBlocker, owner).expect(200)).body.alsoOn).toEqual([]);
      expect((await swipePage(cruisingBlocked, owner).expect(200)).body.alsoOn).toEqual([]);
    });

    it('hides it for an inactive account and for one the viewer reported in Swipe', async () => {
      const viewer = await member('Bob');
      const inactive = await member('Ana');
      const reported = await member('Cy');
      await both(inactive);
      await both(reported);
      await prisma.user.update({ where: { id: inactive.id }, data: { isActive: false } });
      await prisma.swipePersonVote.create({
        data: { voterId: viewer.id, ownerId: reported.id, like: false, reportedAt: new Date() },
      });
      expect((await cruisingPage(viewer, inactive).expect(200)).body.alsoOn).toEqual([]);
      expect((await cruisingPage(viewer, reported).expect(200)).body.alsoOn).toEqual([]);
    });

    it('two turn-ons at once are both 204 and leave one row', async () => {
      const who = await member('Ana');
      const results = await Promise.all([on(who, 'SWIPE'), on(who, 'SWIPE'), on(who, 'SWIPE')]);
      expect(results.map((res) => res.status)).toEqual([204, 204, 204]);
      expect(await rows(who)).toHaveLength(1);
    });

    it('hides it for a person suspended in Cruising, in Swipe, or by a shared suspension', async () => {
      const viewer = await member('Bob');
      const inCruising = await member('Ana');
      const inSwipe = await member('Ben');
      const shared = await member('Cy');
      for (const who of [inCruising, inSwipe, shared]) await both(who);
      await prisma.cruisingProfile.update({
        where: { userId: inCruising.id },
        data: { suspendedAt: new Date(Date.now() - HOUR), suspendedUntil: null },
      });
      await prisma.swipeProfile.update({
        where: { userId: inSwipe.id },
        data: { suspendedAt: new Date(Date.now() - HOUR), suspendedUntil: null },
      });
      // A shared suspension that is only in its own table: neither profile carries it.
      await prisma.adultSuspension.create({
        data: {
          userId: shared.id,
          category: 'MINOR',
          sourceApp: 'SWIPE',
          reason: 'e2e',
          byId: viewer.id,
        },
      });
      // Suspended in Cruising: the Cruising page is the member route's 404; Swipe's row is gone.
      expect(await seen(viewer, inCruising)).toEqual({ cruising: 404, swipe: [] });
      expect(await seen(viewer, inSwipe)).toEqual({ cruising: [], swipe: 404 });
      const asShared = await seen(viewer, shared);
      expect(asShared.cruising).toEqual([]);
      expect(asShared.swipe).toBe(404);
    });

    it('turns on while suspended or on old terms is 409, turning off always works', async () => {
      const own = await member('Ana');
      const old = await member('Ben');
      const sharedOnly = await member('Cy');
      await both(own);
      await both(old);
      await prisma.cruisingProfile.update({
        where: { userId: own.id },
        data: { suspendedAt: new Date(Date.now() - HOUR), suspendedUntil: null },
      });
      await prisma.swipeProfile.update({
        where: { userId: old.id },
        data: { termsVersion: '2020-01-01.1' },
      });
      await prisma.adultSuspension.create({
        data: {
          userId: sharedOnly.id,
          category: 'ILLEGAL',
          sourceApp: 'CRUISING',
          reason: 'e2e',
          byId: own.id,
        },
      });
      // Own suspension in Cruising: Cruising unavailable, Swipe still fine.
      await put(own, 'CRUISING', { enabled: false }).expect(204);
      expect((await on(own, 'CRUISING').expect(409)).body.code).toBe('LINKS_UNAVAILABLE');
      await on(own, 'SWIPE').expect(204);
      // Old Swipe terms.
      await put(old, 'SWIPE', { enabled: false }).expect(204);
      expect((await on(old, 'SWIPE').expect(409)).body.code).toBe('LINKS_UNAVAILABLE');
      expect(await rows(old)).toHaveLength(1);
      // Only a shared suspension: both apps unavailable.
      expect((await on(sharedOnly, 'CRUISING').expect(409)).body.code).toBe('LINKS_UNAVAILABLE');
      expect((await on(sharedOnly, 'SWIPE').expect(409)).body.code).toBe('LINKS_UNAVAILABLE');
      expect(await rows(sharedOnly)).toHaveLength(0);
    });
  });

  describe('consent', () => {
    it('refuses a missing or old text version and writes nothing', async () => {
      const who = await member('Ana');
      for (const body of [{ enabled: true }, { enabled: true, textVersion: '2020-01-01.1' }]) {
        const res = await put(who, 'CRUISING', body).expect(409);
        expect(res.body.code).toBe('LINKS_TEXT_CHANGED');
      }
      expect(await rows(who)).toHaveLength(0);
    });

    it('refuses an app the person has no profile in, and Videochat or anything else with 400', async () => {
      const who = await member('Ana', { cruising: false });
      expect((await on(who, 'CRUISING').expect(409)).body.code).toBe('NOT_ENTERED');
      await put(who, 'VIDEOCHAT', { enabled: false }).expect(400);
      await put(who, 'VIDEOCHAT', { enabled: true, textVersion: LINKS_TEXT_VERSION }).expect(400);
      await put(who, 'NOPE', { enabled: false }).expect(400);
      await put(who, 'SWIPE', { enabled: 'yes' }).expect(400);
      expect(await rows(who)).toHaveLength(0);
      // Turning off needs no entry and is idempotent.
      await put(who, 'CRUISING', { enabled: false }).expect(204);
      await put(who, 'CRUISING', { enabled: false }).expect(204);
    });

    it('keeps one row of five fields, replaced on a repeat, and writes no activity at all', async () => {
      const who = await member('Ana');
      const before = await prisma.activityLog.count();
      const feed = (await request(server()).get('/v1/auth/activity').set(who.auth).expect(200))
        .body;
      await on(who, 'CRUISING').expect(204);
      await on(who, 'CRUISING').expect(204);
      const list = await rows(who);
      expect(list).toHaveLength(1);
      expect(Object.keys(list[0]!).toSorted()).toEqual(
        ['app', 'enabledAt', 'id', 'textVersion', 'userId'].toSorted(),
      );
      expect(list[0]!.textVersion).toBe(LINKS_TEXT_VERSION);
      await put(who, 'CRUISING', { enabled: false }).expect(204);
      expect(await rows(who)).toHaveLength(0);
      expect(await prisma.activityLog.count()).toBe(before);
      expect(
        (await request(server()).get('/v1/auth/activity').set(who.auth).expect(200)).body,
      ).toEqual(feed);
    });

    it('requires a signed-in account', async () => {
      const read = await request(server()).get('/v1/adult/links');
      const write = await request(server()).put('/v1/adult/links/SWIPE').send({ enabled: false });
      expect([read.status, write.status]).toEqual([401, 401]);
    });
  });

  describe('data', () => {
    it('lists the settings in the export, and deleting the account deletes them', async () => {
      const who = await member('Ana');
      await both(who);
      const exported = (await request(server()).get('/v1/auth/me/export').set(who.auth).expect(200))
        .body;
      expect(exported.adult.links).toEqual([
        { app: 'CRUISING', enabledAt: expect.any(String), textVersion: LINKS_TEXT_VERSION },
        { app: 'SWIPE', enabledAt: expect.any(String), textVersion: LINKS_TEXT_VERSION },
      ]);
      await prisma.user.delete({ where: { id: who.id } });
      expect(await prisma.adultLinkSetting.count({ where: { userId: who.id } })).toBe(0);
    });

    it('answers GET /adult/links with nothing about anybody else', async () => {
      const who = await member('Ana');
      const other = await member('Bob');
      await both(other);
      const text = JSON.stringify((await links(who).expect(200)).body);
      expect(text).not.toContain(other.id);
      expect(text).not.toContain(other.swipe);
    });
  });
});

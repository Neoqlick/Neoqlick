import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { AppConfigService } from '../src/config/app-config.service.js';
import { configureApp } from '../src/app.setup.js';
import { Role } from '../src/generated/prisma/client.js';
import { MailService, type MailMessage } from '../src/modules/mail/mail.service.js';
import { SWIPE_TERMS_VERSION } from '../src/modules/swipe/swipe.schemas.js';
import { VIDEOCHAT_TERMS_VERSION } from '../src/modules/videochat/videochat.schemas.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

const tag = randomUUID().slice(0, 8);
type Person = {
  id: string;
  email: string;
  auth: { Authorization: string; 'X-Forwarded-For': string };
};

/** A video chat settings form, as the website sends it. */
const videochatSettings = (over: Record<string, unknown> = {}) => ({
  seeking: [],
  language: null,
  sameCountryOnly: false,
  sameLanguageOnly: false,
  ...over,
});

/** A spot proposal, as the website sends it. */
const spot = (countryCode: string) => ({
  name: `Place ${tag}`,
  type: 'BEACH',
  lat: 36.5,
  lng: -4.9,
  countryCode,
  city: 'Somewhere',
  description: 'A place for the country tests.',
});

const full = (username: string) => ({ birthDate: '1990-06-15', username });

/** One profile for the three apps (architecture 5.5, decision 33). */
describe('Shared profile (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let admin: Person;
  let cruisingVersion: string;
  let made = 0;

  const server = () => app.getHttpServer();

  async function person(
    key: string,
    data: {
      role?: Role;
      username?: string | null;
      birthYear?: number | null;
      gender?: 'WOMAN' | 'MAN' | 'NONBINARY' | null;
      country?: string | null;
    } = {},
  ): Promise<Person> {
    made += 1;
    const email = `e2e-shared-${key}-${tag}@neoqlick.test`;
    const user = await prisma.user.create({
      data: {
        email,
        name: key,
        passwordHash: 'x',
        role: data.role ?? Role.CLIENT,
        username: data.username === undefined ? `${key}_${tag}` : data.username,
        birthYear: data.birthYear === undefined ? 1990 : data.birthYear,
        adultConfirmedAt: new Date('2026-01-01T00:00:00Z'),
        gender: data.gender ?? null,
        country: data.country ?? null,
      },
    });
    const token = await app
      .get(JwtService)
      .signAsync({ sub: user.id, email, name: key, role: user.role });
    return {
      id: user.id,
      email,
      auth: { Authorization: `Bearer ${token}`, 'X-Forwarded-For': `10.93.${made}.1` },
    };
  }

  /** Entered in the three apps through their own entry routes. */
  async function enterAll(who: Person) {
    await request(server())
      .put('/v1/videochat/me')
      .set(who.auth)
      .send({ acceptTerms: true, consentSpecialData: true, termsVersion: VIDEOCHAT_TERMS_VERSION })
      .expect(200);
    await request(server())
      .put('/v1/swipe/me')
      .set(who.auth)
      .send({ acceptTerms: true, consentSpecialData: true, termsVersion: SWIPE_TERMS_VERSION })
      .expect(200);
    await request(server())
      .put('/v1/cruising/me')
      .set(who.auth)
      .send({ acceptTerms: true, consentSpecialData: true, termsVersion: cruisingVersion })
      .expect(200);
  }

  const profiles = async (id: string) => ({
    user: await prisma.user.findUniqueOrThrow({ where: { id } }),
    videochat: await prisma.videochatProfile.findUnique({ where: { userId: id } }),
    swipe: await prisma.swipeProfile.findUnique({ where: { userId: id } }),
    cruising: await prisma.cruisingProfile.findUnique({ where: { userId: id } }),
  });

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({ bufferLogs: true });
    configureApp(app);
    await app.init();
    prisma = app.get(PrismaService);
    cruisingVersion = app.get(AppConfigService).cruisingTermsVersion;
    vi.spyOn(app.get(MailService), 'send').mockImplementation((_message: MailMessage) =>
      Promise.resolve(),
    );
    admin = await person('admin', { role: Role.ADMIN });
  });

  afterAll(async () => {
    if (prisma) {
      const users = await prisma.user.findMany({
        where: { email: { contains: `-${tag}@neoqlick.test` } },
        select: { id: true },
      });
      const ids = users.map((user) => user.id);
      await prisma.activityLog.deleteMany({ where: { targetId: { in: ids } } });
      await prisma.cruisingNicknameChange.deleteMany({ where: { userId: { in: ids } } });
      await prisma.user.deleteMany({ where: { id: { in: ids } } });
    }
    await app?.close();
  });

  it("copies the account's name, year, gender and country into a new profile in each app", async () => {
    const ana = await person('ana', { gender: 'WOMAN', country: 'ES' });
    await enterAll(ana);
    const rows = await profiles(ana.id);
    // In Videochat too: a new member shows it until they hide it.
    expect(rows.videochat).toMatchObject({
      nickname: `ana_${tag}`,
      gender: 'WOMAN',
      country: 'ES',
    });
    expect(rows.swipe).toMatchObject({
      nickname: `ana_${tag}`,
      gender: 'WOMAN',
      country: 'ES',
      birthYear: 1990,
    });
    expect(rows.cruising).toMatchObject({
      nickname: `ana_${tag}`,
      country: 'ES',
      birthYear: 1990,
    });
    // The statuses the apps show carry the same values.
    const swipe = await request(server()).get('/v1/swipe/me').set(ana.auth).expect(200);
    expect(swipe.body.profile).toMatchObject({ nickname: `ana_${tag}`, gender: 'WOMAN' });
  });

  it('answers 409 ACCOUNT_INCOMPLETE at entry for each app, for a missing year or an unusable name', async () => {
    const cases = [
      await person('noyear', { birthYear: null }),
      await person('noname', { username: null }),
      // A username with a dot from before stays valid on the account, but no app takes it.
      await person('dotted', { username: `dot.ted_${tag}` }),
    ];
    for (const who of cases) {
      for (const [path, version] of [
        ['/v1/videochat/me', VIDEOCHAT_TERMS_VERSION],
        ['/v1/swipe/me', SWIPE_TERMS_VERSION],
        ['/v1/cruising/me', cruisingVersion],
      ] as const) {
        const res = await request(server())
          .put(path)
          .set(who.auth)
          .send({ acceptTerms: true, consentSpecialData: true, termsVersion: version })
          .expect(409);
        expect(res.body).toMatchObject({ status: 409, code: 'ACCOUNT_INCOMPLETE' });
      }
      const rows = await profiles(who.id);
      expect([rows.videochat, rows.swipe, rows.cruising]).toEqual([null, null, null]);
    }
  });

  it('does not lock out a member who entered before: the 409 applies at entry only', async () => {
    const old = await person('old', { birthYear: null, username: null });
    const now = new Date();
    await prisma.swipeProfile.create({
      data: {
        userId: old.id,
        adultConfirmedAt: now,
        termsVersion: SWIPE_TERMS_VERSION,
        termsAcceptedAt: now,
        nickname: `old_${tag}`,
        birthYear: 1985,
      },
    });
    await request(server()).get('/v1/swipe/me').set(old.auth).expect(200);
    await request(server())
      .put('/v1/swipe/profile')
      .set(old.auth)
      .send({ seeking: [], interests: [], bio: 'Still here' })
      .expect(200);
    // Its missing username reaches the profile once they choose one (completion page).
    const profile = await request(server()).get('/v1/auth/me/profile').set(old.auth).expect(200);
    expect(profile.body.missing).toEqual(['birthDate', 'username']);
    await request(server())
      .put('/v1/auth/me/completion')
      .set(old.auth)
      .send({ birthDate: '1985-02-03', username: `oldie_${tag}` })
      .expect(200);
    const rows = await profiles(old.id);
    expect(rows.swipe).toMatchObject({ nickname: `oldie_${tag}`, birthYear: 1985 });
  });

  describe('the username', () => {
    it('writes the account and the three nicknames together, hiding nothing that was hidden', async () => {
      const bo = await person('bo');
      await enterAll(bo);
      // Hidden in the video chat: null stays null.
      await request(server())
        .put('/v1/videochat/profile')
        .set(bo.auth)
        .send({
          nickname: null,
          seeking: [],
          language: null,
          sameCountryOnly: false,
          sameLanguageOnly: false,
        })
        .expect(200);
      await request(server())
        .put('/v1/auth/me/username')
        .set(bo.auth)
        .send({ username: `bo_new_${tag}` })
        .expect(200);
      const rows = await profiles(bo.id);
      expect(rows.user.username).toBe(`bo_new_${tag}`);
      expect(rows.swipe?.nickname).toBe(`bo_new_${tag}`);
      expect(rows.cruising?.nickname).toBe(`bo_new_${tag}`);
      expect(rows.videochat?.nickname).toBeNull();
      // The name left stays Bo's for 14 days: another member can't take it.
      expect(
        await prisma.cruisingNicknameChange.count({
          where: { userId: bo.id, oldNickname: `bo_${tag}` },
        }),
      ).toBe(1);
      const cy = await person('cy');
      await request(server())
        .put('/v1/auth/me/username')
        .set(cy.auth)
        .send({ username: `bo_${tag}` })
        .expect(409);
      const taken = await request(server())
        .get('/v1/auth/username/available')
        .set(cy.auth)
        .query({ username: `bo_${tag}` })
        .expect(200);
      expect(taken.body).toMatchObject({ available: false, reason: 'taken' });
      // …and Bo can go back to it.
      await request(server())
        .put('/v1/auth/me/username')
        .set(bo.auth)
        .send({ username: `bo_${tag}` })
        .expect(200);
      expect((await profiles(bo.id)).cruising?.nickname).toBe(`bo_${tag}`);
    });

    it('answers 409, not 500, when two people claim the same name together', async () => {
      const dee = await person('dee');
      const eli = await person('eli');
      const results = await Promise.all(
        [dee, eli].map((who) =>
          request(server())
            .put('/v1/auth/me/username')
            .set(who.auth)
            .send({ username: `race_${tag}` }),
        ),
      );
      expect(results.map((res) => res.status).toSorted()).toEqual([200, 409]);
    });

    it("refuses another member's Cruising nickname, and cannot be removed", async () => {
      const fox = await person('fox');
      await enterAll(fox);
      const gus = await person('gus');
      await request(server())
        .put('/v1/auth/me/username')
        .set(gus.auth)
        .send({ username: `fox_${tag}` })
        .expect(409);
      await request(server())
        .put('/v1/auth/me/username')
        .set(gus.auth)
        .send({ username: null })
        .expect(400);
      // Still the name it was.
      expect((await profiles(gus.id)).user.username).toBe(`gus_${tag}`);
    });
  });

  describe('gender and country', () => {
    it('are saved on the account and every profile from any app; omitted keeps, null clears', async () => {
      const hal = await person('hal');
      await enterAll(hal);
      await request(server())
        .put('/v1/swipe/profile')
        .set(hal.auth)
        .send({ gender: 'MAN', country: 'FR', seeking: [], interests: [] })
        .expect(200);
      let rows = await profiles(hal.id);
      expect(rows.user).toMatchObject({ gender: 'MAN', country: 'FR' });
      expect(rows.videochat).toMatchObject({ gender: 'MAN', country: 'FR' });
      expect(rows.swipe).toMatchObject({ gender: 'MAN', country: 'FR' });
      expect(rows.cruising?.country).toBe('FR');

      // The video chat's settings form leaves both out: unchanged.
      await request(server())
        .put('/v1/videochat/profile')
        .set(hal.auth)
        .send({ seeking: [], language: 'fr', sameCountryOnly: false, sameLanguageOnly: false })
        .expect(200);
      rows = await profiles(hal.id);
      expect(rows.user).toMatchObject({ gender: 'MAN', country: 'FR' });
      expect(rows.videochat?.language).toBe('fr');

      // Cruising's country, and a Swipe form that leaves them out.
      await request(server())
        .patch('/v1/cruising/profile')
        .set(hal.auth)
        .send({ country: 'IT' })
        .expect(200);
      await request(server())
        .put('/v1/swipe/profile')
        .set(hal.auth)
        .send({ seeking: [], interests: [], bio: 'Hi' })
        .expect(200);
      rows = await profiles(hal.id);
      expect(rows.user).toMatchObject({ gender: 'MAN', country: 'IT' });
      expect(rows.swipe).toMatchObject({ gender: 'MAN', country: 'IT' });

      // null clears, in the account and in every profile.
      await request(server())
        .put('/v1/videochat/profile')
        .set(hal.auth)
        .send({
          gender: null,
          country: null,
          seeking: [],
          language: null,
          sameCountryOnly: false,
          sameLanguageOnly: false,
        })
        .expect(200);
      rows = await profiles(hal.id);
      expect(rows.user).toMatchObject({ gender: null, country: null });
      expect(rows.swipe).toMatchObject({ gender: null, country: null });
      expect(rows.cruising?.country).toBeNull();
    });

    it('are edited on the account page, with the same propagation', async () => {
      const ida = await person('ida');
      await enterAll(ida);
      const saved = await request(server())
        .patch('/v1/auth/me/profile')
        .set(ida.auth)
        .send({ gender: 'NONBINARY', country: 'DE' })
        .expect(200);
      expect(saved.body).toMatchObject({ gender: 'NONBINARY', country: 'DE', birthYear: 1990 });
      let rows = await profiles(ida.id);
      expect(rows.videochat).toMatchObject({ gender: 'NONBINARY', country: 'DE' });
      expect(rows.swipe).toMatchObject({ gender: 'NONBINARY', country: 'DE' });
      await request(server())
        .patch('/v1/auth/me/profile')
        .set(ida.auth)
        .send({ country: null })
        .expect(200);
      rows = await profiles(ida.id);
      expect(rows.user).toMatchObject({ gender: 'NONBINARY', country: null });
      await request(server())
        .patch('/v1/auth/me/profile')
        .set(ida.auth)
        .send({ gender: 'ALIEN' })
        .expect(400);
    });
  });

  describe('correcting the age', () => {
    it('keeps only the year, mirrors it, stamps the correction and logs old and new year', async () => {
      const jo = await person('jo');
      await enterAll(jo);
      const res = await request(server())
        .patch('/v1/auth/me/profile')
        .set(jo.auth)
        .send({ birthDate: '1985-07-20' })
        .expect(200);
      expect(res.body).toMatchObject({ birthYear: 1985, missing: [] });
      expect(JSON.stringify(res.body)).not.toContain('07-20');
      const rows = await profiles(jo.id);
      expect(rows.user.birthYear).toBe(1985);
      expect(rows.user.adultConfirmedAt?.getTime()).toBeGreaterThan(Date.parse('2026-06-01'));
      expect(rows.swipe?.birthYear).toBe(1985);
      expect(rows.cruising?.birthYear).toBe(1985);
      const log = await prisma.activityLog.findFirstOrThrow({
        where: { action: 'account.birth_year_changed', targetId: jo.id },
      });
      expect(log.details).toEqual({ from: 1990, to: 1985 });
      expect(JSON.stringify(log)).not.toContain('07-20');
      // The same year again is not logged a second time.
      await request(server())
        .patch('/v1/auth/me/profile')
        .set(jo.auth)
        .send({ birthDate: '1985-01-01' })
        .expect(200);
      expect(
        await prisma.activityLog.count({
          where: { action: 'account.birth_year_changed', targetId: jo.id },
        }),
      ).toBe(1);
    });

    it('refuses under 18 with 403 and changes nothing, gender and country in the same request included', async () => {
      const kay = await person('kay', { gender: 'MAN', country: 'ES' });
      await enterAll(kay);
      const year = new Date().getUTCFullYear();
      await request(server())
        .patch('/v1/auth/me/profile')
        .set(kay.auth)
        .send({ birthDate: `${year - 17}-01-01`, gender: 'WOMAN', country: 'FR' })
        .expect(403);
      const rows = await profiles(kay.id);
      expect(rows.user).toMatchObject({ birthYear: 1990, gender: 'MAN', country: 'ES' });
      expect(rows.swipe).toMatchObject({ birthYear: 1990, gender: 'MAN', country: 'ES' });
      expect(
        await prisma.activityLog.count({
          where: { action: 'account.birth_year_changed', targetId: kay.id },
        }),
      ).toBe(0);
      await request(server())
        .patch('/v1/auth/me/profile')
        .set(kay.auth)
        .send({ birthDate: '1800-01-01' })
        .expect(400);
      await request(server())
        .patch('/v1/auth/me/profile')
        .set(kay.auth)
        .send({ birthDate: 'last year' })
        .expect(400);
    });

    it('works for an account that has no year yet', async () => {
      const lee = await person('lee', { birthYear: null });
      const res = await request(server())
        .patch('/v1/auth/me/profile')
        .set(lee.auth)
        .send({ birthDate: '1992-04-04' })
        .expect(200);
      expect(res.body).toMatchObject({ birthYear: 1992, missing: [] });
    });

    it('is rate limited like the other account-changing routes', async () => {
      const max = await person('max');
      const codes: number[] = [];
      for (let i = 0; i < 12; i += 1) {
        codes.push(
          (
            await request(server())
              .patch('/v1/auth/me/profile')
              .set(max.auth)
              .send({ country: 'ES' })
          ).status,
        );
      }
      expect(codes.slice(0, 10).every((code) => code === 200)).toBe(true);
      expect(codes.at(-1)).toBe(429);
    });
  });

  describe('the team', () => {
    it('corrects a year (never to under 18), mirrors it and logs the old and new year', async () => {
      const nia = await person('nia');
      await enterAll(nia);
      const year = new Date().getUTCFullYear();
      await request(server())
        .patch(`/v1/admin/users/${nia.id}`)
        .set(admin.auth)
        .send({ birthYear: year - 17 })
        .expect(403);
      expect((await profiles(nia.id)).user.birthYear).toBe(1990);
      const done = await request(server())
        .patch(`/v1/admin/users/${nia.id}`)
        .set(admin.auth)
        .send({ birthYear: 1980 })
        .expect(200);
      expect(done.body).toMatchObject({ id: nia.id, birthYear: 1980 });
      const rows = await profiles(nia.id);
      expect(rows.user.birthYear).toBe(1980);
      expect(rows.swipe?.birthYear).toBe(1980);
      expect(rows.cruising?.birthYear).toBe(1980);
      const log = await prisma.activityLog.findFirstOrThrow({
        where: { action: 'user.birth_year_changed', targetId: nia.id },
      });
      expect(log.details).toEqual({ from: 1990, to: 1980 });
      // Members can't use the admin route.
      await request(server())
        .patch(`/v1/admin/users/${nia.id}`)
        .set(nia.auth)
        .send({ birthYear: 1970 })
        .expect(403);
    });
  });

  describe('review round 1', () => {
    it('takes a country outside the old Swipe list everywhere, and never loses it', async () => {
      const pia = await person('pia');
      await enterAll(pia);
      await request(server())
        .put('/v1/videochat/profile')
        .set(pia.auth)
        .send(videochatSettings({ country: 'JP', gender: 'WOMAN' }))
        .expect(200);
      let rows = await profiles(pia.id);
      expect(rows.user).toMatchObject({ country: 'JP', gender: 'WOMAN' });
      expect(rows.swipe?.country).toBe('JP');
      expect(rows.cruising?.country).toBe('JP');
      // Swipe's form leaves them out: nothing is touched, and the country survives.
      await request(server())
        .put('/v1/swipe/profile')
        .set(pia.auth)
        .send({ seeking: [], interests: [], bio: 'Hi' })
        .expect(200);
      // The other forms accept it too.
      await request(server())
        .patch('/v1/cruising/profile')
        .set(pia.auth)
        .send({ country: 'JP' })
        .expect(200);
      await request(server())
        .patch('/v1/auth/me/profile')
        .set(pia.auth)
        .send({ country: 'NZ' })
        .expect(200);
      rows = await profiles(pia.id);
      expect(rows.user).toMatchObject({ country: 'NZ', gender: 'WOMAN' });
      expect(rows.videochat?.country).toBe('NZ');
      // Not an ISO code: refused, whichever form.
      for (const path of ['/v1/videochat/profile', '/v1/swipe/profile']) {
        await request(server())
          .put(path)
          .set(pia.auth)
          .send({ ...videochatSettings({ country: 'XX' }), interests: [] })
          .expect(400);
      }
    });

    it('keeps the full country list for people, and the old list for places', async () => {
      const nell = await person('nell', { country: 'JP' });
      await enterAll(nell);
      // A person in Japan, but spots are only in the places Cruising covers.
      await request(server())
        .post('/v1/cruising/spots')
        .set(nell.auth)
        .send(spot('JP'))
        .expect(400);
      await request(server())
        .post('/v1/cruising/spots')
        .set(nell.auth)
        .send(spot('XX'))
        .expect(400);
      const ok = await request(server()).post('/v1/cruising/spots').set(nell.auth).send(spot('ES'));
      expect(ok.status).toBe(201);
      await prisma.cruisingSpot.deleteMany({ where: { createdById: nell.id } });
      const trip = (countryCode: string) =>
        request(server())
          .post('/v1/cruising/trips')
          .set(nell.auth)
          .send({ countryCode, citySlug: 'somewhere', from: '2027-01-10', to: '2027-01-12' });
      expect((await trip('JP')).status).toBe(400);
      expect((await trip('ES')).status).not.toBe(400);
    });

    it('switches off the "only my country" filters when the country is cleared', async () => {
      const rex = await person('rex', { country: 'FR' });
      await enterAll(rex);
      await request(server())
        .put('/v1/videochat/profile')
        .set(rex.auth)
        .send(videochatSettings({ sameCountryOnly: true }))
        .expect(200);
      await request(server())
        .put('/v1/swipe/profile')
        .set(rex.auth)
        .send({ seeking: [], interests: [], sameCountry: true })
        .expect(200);
      let rows = await profiles(rex.id);
      expect([rows.videochat?.sameCountryOnly, rows.swipe?.sameCountry]).toEqual([true, true]);
      await request(server())
        .patch('/v1/auth/me/profile')
        .set(rex.auth)
        .send({ country: null })
        .expect(200);
      rows = await profiles(rex.id);
      expect(rows.videochat).toMatchObject({ country: null, sameCountryOnly: false });
      expect(rows.swipe).toMatchObject({ country: null, sameCountry: false });
      // Asking for the filter without a country is quietly off as well.
      await request(server())
        .put('/v1/videochat/profile')
        .set(rex.auth)
        .send(videochatSettings({ sameCountryOnly: true }))
        .expect(200);
      await request(server())
        .put('/v1/swipe/profile')
        .set(rex.auth)
        .send({ seeking: [], interests: [], sameCountry: true })
        .expect(200);
      rows = await profiles(rex.id);
      expect([rows.videochat?.sameCountryOnly, rows.swipe?.sameCountry]).toEqual([false, false]);
    });

    it('keeps only the latest five holds, so renaming cannot squat names', async () => {
      const ned = await person('ned');
      for (let i = 1; i <= 7; i += 1) {
        await request(server())
          .put('/v1/auth/me/username')
          .set(ned.auth)
          .send({ username: `ned${i}_${tag}` })
          .expect(200);
      }
      const held = await prisma.cruisingNicknameChange.findMany({
        where: { userId: ned.id },
        select: { oldNickname: true },
      });
      // Seven names were left behind (the first one included); the last five are held.
      expect(held.map((row) => row.oldNickname).toSorted()).toEqual(
        [
          `ned_${tag}`,
          `ned1_${tag}`,
          `ned2_${tag}`,
          `ned3_${tag}`,
          `ned4_${tag}`,
          `ned5_${tag}`,
          `ned6_${tag}`,
        ]
          .slice(2)
          .toSorted(),
      );
      // The oldest are free again; the latest are not.
      const other = await person('olga');
      await request(server())
        .put('/v1/auth/me/username')
        .set(other.auth)
        .send({ username: `ned_${tag}` })
        .expect(200);
      await request(server())
        .put('/v1/auth/me/username')
        .set(other.auth)
        .send({ username: `ned6_${tag}` })
        .expect(409);
    });

    it('holds the old username for an account without a Cruising profile', async () => {
      const sam = await person('sam');
      const tess = await person('tess');
      await request(server())
        .put('/v1/auth/me/username')
        .set(sam.auth)
        .send({ username: `sam_new_${tag}` })
        .expect(200);
      expect(
        await prisma.cruisingNicknameChange.count({
          where: { userId: sam.id, oldNickname: `sam_${tag}` },
        }),
      ).toBe(1);
      const taken = await request(server())
        .put('/v1/auth/me/username')
        .set(tess.auth)
        .send({ username: `sam_${tag}` })
        .expect(409);
      expect(taken.body).toMatchObject({ code: 'USERNAME_TAKEN', errors: [{ path: 'username' }] });
      await request(server())
        .put('/v1/auth/me/username')
        .set(sam.auth)
        .send({ username: `sam_${tag}` })
        .expect(200);
    });

    it('holds both old names, once each, and unifies a member whose two names differ', async () => {
      const una = await person('una');
      await enterAll(una);
      // From before the shared profile: the Cruising name is not the username.
      await prisma.cruisingProfile.update({
        where: { userId: una.id },
        data: { nickname: `una_cruise_${tag}` },
      });
      // Her video chat name is hidden.
      await request(server())
        .put('/v1/videochat/profile')
        .set(una.auth)
        .send(videochatSettings({ nickname: null }))
        .expect(200);
      // Sending the username she already has unifies the names and holds the Cruising one.
      await request(server())
        .put('/v1/auth/me/username')
        .set(una.auth)
        .send({ username: `una_${tag}` })
        .expect(200);
      let rows = await profiles(una.id);
      expect(rows.cruising?.nickname).toBe(`una_${tag}`);
      expect(rows.swipe?.nickname).toBe(`una_${tag}`);
      expect(rows.videochat?.nickname).toBeNull();
      expect(
        await prisma.cruisingNicknameChange.count({
          where: { userId: una.id, oldNickname: `una_cruise_${tag}` },
        }),
      ).toBe(1);
      // Two different old names at once.
      await prisma.cruisingProfile.update({
        where: { userId: una.id },
        data: { nickname: `una_other_${tag}` },
      });
      await request(server())
        .put('/v1/auth/me/username')
        .set(una.auth)
        .send({ username: `una_next_${tag}` })
        .expect(200);
      const held = await prisma.cruisingNicknameChange.findMany({
        where: { userId: una.id },
        select: { oldNickname: true },
      });
      expect(held.map((row) => row.oldNickname).toSorted()).toEqual(
        [`una_${tag}`, `una_cruise_${tag}`, `una_other_${tag}`].toSorted(),
      );
      // Another member can take none of them, and she can go back to either.
      const vic = await person('vic');
      for (const name of [`una_${tag}`, `una_other_${tag}`]) {
        await request(server())
          .put('/v1/auth/me/username')
          .set(vic.auth)
          .send({ username: name })
          .expect(409);
      }
      await request(server())
        .put('/v1/auth/me/username')
        .set(una.auth)
        .send({ username: `una_other_${tag}` })
        .expect(200);
      rows = await profiles(una.id);
      expect(rows.cruising?.nickname).toBe(`una_other_${tag}`);
    });

    it('gives a Cruising member with no name the free username on the next status, and a new username otherwise', async () => {
      const wes = await person('wes');
      const now = new Date();
      await prisma.cruisingProfile.create({
        data: {
          userId: wes.id,
          birthYear: 1990,
          termsVersion: (await request(server()).get('/v1/cruising/me').set(wes.auth)).body
            .termsVersion,
          acceptedAt: now,
        },
      });
      const status = await request(server()).get('/v1/cruising/me').set(wes.auth).expect(200);
      expect(status.body.profile).toMatchObject({ nickname: `wes_${tag}` });
      // A name another member holds: no name shows, and any new username sets it.
      const zed = await person('zed', { username: `zed_${tag}` });
      await prisma.cruisingProfile.create({
        data: {
          userId: zed.id,
          birthYear: 1990,
          termsVersion: status.body.termsVersion,
          acceptedAt: now,
        },
      });
      const other = await person('zoe');
      await prisma.cruisingProfile.create({
        data: {
          userId: other.id,
          birthYear: 1990,
          termsVersion: status.body.termsVersion,
          acceptedAt: now,
          nickname: `zed_${tag}`,
        },
      });
      const stuck = await request(server()).get('/v1/cruising/me').set(zed.auth).expect(200);
      expect(stuck.body).toMatchObject({ onboarded: true, profile: null });
      await request(server())
        .put('/v1/auth/me/username')
        .set(zed.auth)
        .send({ username: `zed2_${tag}` })
        .expect(200);
      const fixed = await request(server()).get('/v1/cruising/me').set(zed.auth).expect(200);
      expect(fixed.body.profile).toMatchObject({ nickname: `zed2_${tag}` });
    });

    it('saves the username and the year together on the completion page, or neither', async () => {
      const yan = await person('yan', { username: null, birthYear: null });
      const taker = await person('taker');
      const refused = await request(server())
        .put('/v1/auth/me/completion')
        .set(yan.auth)
        .send(full(`taker_${tag}`))
        .expect(409);
      expect(refused.body).toMatchObject({
        code: 'USERNAME_TAKEN',
        errors: [{ path: 'username' }],
      });
      expect((await profiles(yan.id)).user).toMatchObject({ birthYear: null, username: null });
      await request(server())
        .put('/v1/auth/me/completion')
        .set(yan.auth)
        .send(full(`yan_${tag}`))
        .expect(200);
      const again = await request(server())
        .put('/v1/auth/me/completion')
        .set(yan.auth)
        .send({ birthDate: '1991-01-01' })
        .expect(409);
      expect(again.body).toMatchObject({ code: 'ALREADY_SET' });
      expect(taker.id).toBeTruthy();
    });

    it('lets the team correct a year only, never confirming an age for the person', async () => {
      const abe = await person('abe');
      const before = (await profiles(abe.id)).user.adultConfirmedAt;
      const year = new Date().getUTCFullYear();
      await request(server())
        .patch(`/v1/admin/users/${abe.id}`)
        .set(admin.auth)
        .send({ birthYear: 1975 })
        .expect(200);
      const after = (await profiles(abe.id)).user;
      expect(after.birthYear).toBe(1975);
      expect(after.adultConfirmedAt).toEqual(before);
      for (const [birthYear, status] of [
        [year - 17, 403],
        [year - 150 > 1900 ? year - 150 : 1901, 400],
      ] as const) {
        await request(server())
          .patch(`/v1/admin/users/${abe.id}`)
          .set(admin.auth)
          .send({ birthYear })
          .expect(status);
      }
      // No year given by the person: an admin can't stand in for it.
      const bea = await person('bea', { birthYear: null });
      await request(server())
        .patch(`/v1/admin/users/${bea.id}`)
        .set(admin.auth)
        .send({ birthYear: 1980 })
        .expect(409);
      expect((await profiles(bea.id)).user.birthYear).toBeNull();
    });

    it('does not write the year when the same request fails another check', async () => {
      await request(server())
        .patch(`/v1/admin/users/${admin.id}`)
        .set(admin.auth)
        .send({ birthYear: 1970, isActive: false })
        .expect(400);
      expect((await profiles(admin.id)).user.birthYear).toBe(1990);
    });
  });

  it('puts the shared fields in the export, the year only', async () => {
    const oli = await person('oli', { gender: 'MAN', country: 'PT' });
    const res = await request(server()).get('/v1/auth/me/export').set(oli.auth).expect(200);
    expect(res.body.user).toMatchObject({
      username: `oli_${tag}`,
      birthYear: 1990,
      gender: 'MAN',
      country: 'PT',
    });
    expect(res.body.user.adultConfirmedAt).toBeTruthy();
  });
});

import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/app.setup.js';
import { Role } from '../src/generated/prisma/client.js';
import { SWIPE_TERMS_VERSION } from '../src/modules/swipe/swipe.schemas.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

const tag = randomUUID().slice(0, 8);

type Person = { id: string; email: string; auth: { Authorization: string } };

/** What `GET /swipe/me` answers: there is no `social`, no feature is gated. */
const STATUS_KEYS = [
  'acceptedTermsVersion',
  'allowed',
  'canUpload',
  'onboarded',
  'profile',
  'superLikesLeft',
  'suspended',
  'suspension',
  'termsVersion',
  'verification',
];

const city = (name: string) => `${name} ${tag}`;
const slug = (name: string) => `${name.toLowerCase()} ${tag}`.replaceAll(' ', '-');

const long = (n: number) => ({
  countryCode: 'ES',
  name: `${String(n).padStart(4, '0')} ${tag} ${'x'.repeat(90)}`,
});

describe('Swipe social features (e2e): always on', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let admin: Person;
  let member: Person;
  let cityId: string;

  const api = () => request(app.getHttpServer());

  async function person(name: string, role: Role = Role.CLIENT): Promise<Person> {
    const email = `e2e-social-${name.toLowerCase()}-${tag}@neoqlick.test`;
    const user = await prisma.user.create({
      data: {
        email,
        name,
        role,
        passwordHash: 'x',
        username: `${name.toLowerCase()}_${tag}`,
        birthYear: 1990,
        adultConfirmedAt: new Date(),
      },
    });
    const token = await app.get(JwtService).signAsync({ sub: user.id, email, name, role });
    return { id: user.id, email, auth: { Authorization: `Bearer ${token}` } };
  }

  /** A member who entered Swipe (current terms, a nickname) and has a live photo. */
  async function entered(who: Person): Promise<void> {
    await prisma.swipeProfile.create({
      data: {
        userId: who.id,
        adultConfirmedAt: new Date(),
        termsVersion: SWIPE_TERMS_VERSION,
        termsAcceptedAt: new Date(),
        nickname: `nick_${tag}`,
        gender: 'MAN',
        seeking: ['WOMAN'],
        birthYear: 1990,
      },
    });
  }

  const logged = (action: string) =>
    prisma.activityLog.findMany({
      where: { action, actorId: admin.id },
      orderBy: { createdAt: 'asc' },
    });

  beforeAll(async () => {
    app = (
      await Test.createTestingModule({ imports: [AppModule] }).compile()
    ).createNestApplication<NestExpressApplication>({ bufferLogs: true });
    configureApp(app);
    await app.init();
    prisma = app.get(PrismaService);
    admin = await person('Admin', Role.ADMIN);
    member = await person('Member');
    await entered(member);
    await prisma.swipePhoto.create({
      data: {
        ref: `S${randomUUID().replaceAll('-', '').slice(0, 7).toUpperCase()}`,
        ownerId: member.id,
        storageKey: `${randomUUID()}.webp`,
        width: 10,
        height: 10,
        hash: 'f0f0f0f00f0f0f0f',
        status: 'LIVE',
      },
    });
    const created = await prisma.swipeNowCity.create({
      data: { id: `ES-${slug('Always')}`, countryCode: 'ES', name: city('Always') },
    });
    cityId = created.id;
  });

  afterAll(async () => {
    if (prisma) {
      await prisma.swipeAvailability.deleteMany({ where: { userId: member.id } });
      await prisma.swipePhoto.deleteMany({ where: { ownerId: member.id } });
      await prisma.swipeNowCity.deleteMany({ where: { id: { endsWith: tag } } });
      await prisma.activityLog.deleteMany({ where: { actorId: admin.id } });
      await prisma.user.deleteMany({ where: { email: { endsWith: `${tag}@neoqlick.test` } } });
    }
    await app?.close();
  });

  it('answers Flash, Now and Live to a normal entered member with no switch row at all', async () => {
    // There is no table for a switch any more: nothing to set up and nothing a member can lack.
    const tables = await prisma.$queryRaw<{ name: string }[]>`
      SELECT table_name AS name FROM information_schema.tables
      WHERE table_schema = current_schema()
        AND table_name IN ('swipe_social_switches', 'swipe_social_invites')`;
    expect(tables).toEqual([]);

    const flashes = await api().get('/v1/swipe/flashes').set(member.auth);
    expect([flashes.status, flashes.body.detail]).toEqual([200, undefined]);
    expect((await api().get('/v1/swipe/flashes/mine').set(member.auth)).status).toBe(200);

    const cities = await api().get('/v1/swipe/now/cities').set(member.auth);
    expect(cities.status).toBe(200);
    expect((cities.body.items as { id: string }[]).map((item) => item.id)).toContain(cityId);
    expect((await api().get('/v1/swipe/now').set(member.auth)).status).toBe(200);

    const lives = await api().get('/v1/swipe/live').set(member.auth);
    expect([lives.status, lives.body.detail]).toEqual([200, undefined]);
  });

  it('answers Now with a start in a listed city, and a stop, for that member', async () => {
    const started = await api()
      .put('/v1/swipe/now')
      .set(member.auth)
      .send({ cityId, intention: 'CHAT', minutes: 60 });
    expect([started.status, started.body.detail]).toEqual([200, undefined]);
    expect((await api().delete('/v1/swipe/now').set(member.auth)).status).toBe(204);
  });

  it('answers a report of a Flash, a Now card and a Live with the target check, not a switch', async () => {
    for (const body of [
      { flashId: randomUUID() },
      { availabilityId: randomUUID() },
      { liveId: randomUUID() },
    ]) {
      const res = await api()
        .post('/v1/swipe/reports')
        .set(member.auth)
        .send({ ...body, reason: 'SPAM' });
      expect([res.status, res.body.detail]).toEqual([404, res.body.detail]);
    }
    // The same 404 for a photo that is not there proves the answer is the target's, not a gate's.
    const photo = await api()
      .post('/v1/swipe/reports')
      .set(member.auth)
      .send({ photoId: randomUUID(), reason: 'SPAM' });
    expect(photo.status).toBe(404);
  });

  it('leaves GET /swipe/me with no social field', async () => {
    for (const who of [member, admin]) {
      const body = (await api().get('/v1/swipe/me').set(who.auth).expect(200)).body;
      expect(Object.keys(body).toSorted()).toEqual(STATUS_KEYS);
      expect(body).not.toHaveProperty('social');
    }
  });

  it('has no admin route for a switch, an invitation or a city stage', async () => {
    const id = randomUUID();
    const gone: [string, string, object?][] = [
      ['get', '/v1/admin/swipe/social/switch'],
      ['put', '/v1/admin/swipe/social/switch', { feature: 'FLASH', stage: 'OFF' }],
      ['get', '/v1/admin/swipe/social/invites'],
      ['post', '/v1/admin/swipe/social/invites', { feature: 'FLASH', userId: id }],
      ['delete', `/v1/admin/swipe/social/invites/FLASH/${id}`],
      ['patch', `/v1/admin/swipe/social/cities/${cityId}`, { stage: 'OFF' }],
    ];
    for (const [method, path, body] of gone) {
      let req = (
        request(app.getHttpServer()) as unknown as Record<string, (p: string) => request.Test>
      )[method]!(path).set(admin.auth);
      if (body) req = req.send(body);
      expect((await req).status, `${method} ${path}`).toBe(404);
    }
  });

  it('needs a signed-in administrator for every route that is left', async () => {
    const routes: [string, string, object?][] = [
      ['get', '/v1/admin/swipe/social/stats'],
      ['get', '/v1/admin/swipe/social/health'],
      ['get', '/v1/admin/swipe/social/cities'],
      ['post', '/v1/admin/swipe/social/cities', { countryCode: 'ES', name: 'Madrid' }],
      [
        'post',
        '/v1/admin/swipe/social/cities/import',
        { items: [{ countryCode: 'ES', name: 'X' }] },
      ],
    ];
    for (const [method, path, body] of routes) {
      const call = (token?: Person) => {
        let req = (
          request(app.getHttpServer()) as unknown as Record<string, (p: string) => request.Test>
        )[method]!(path);
        if (token) req = req.set(token.auth);
        return body ? req.send(body) : req;
      };
      expect((await call()).status, `${method} ${path} anonymous`).toBe(401);
      expect((await call(member)).status, `${method} ${path} member`).toBe(403);
    }
  });

  describe('the account export', () => {
    it('has no social invitations and still carries the Flash and Now parts', async () => {
      const exported = await api().get('/v1/auth/me/export').set(member.auth).expect(200);
      expect(exported.body.swipe).not.toHaveProperty('socialInvites');
      expect(exported.body.swipe.flashesOpened).toEqual([]);
      expect(exported.body.swipe.reactionsGiven).toEqual([]);
    });
  });

  describe('cities', () => {
    it('adds, rejects repeats, imports and logs each change; a city has no stage', async () => {
      const before = (await logged('swipe.social_city')).length;
      const madrid = await api()
        .post('/v1/admin/swipe/social/cities')
        .set(admin.auth)
        .send({ countryCode: 'ES', name: city('Madrid') })
        .expect(201);
      expect(madrid.body).toEqual({
        id: `ES-${slug('Madrid')}`,
        countryCode: 'ES',
        name: city('Madrid'),
        createdAt: expect.any(String),
      });
      await api()
        .post('/v1/admin/swipe/social/cities')
        .set(admin.auth)
        .send({ countryCode: 'ES', name: city('Madrid') })
        .expect(409);
      await api()
        .post('/v1/admin/swipe/social/cities')
        .set(admin.auth)
        .send({ countryCode: 'ZZ', name: 'Nowhere' })
        .expect(400);
      await api()
        .post('/v1/admin/swipe/social/cities')
        .set(admin.auth)
        .send({ countryCode: 'ES', name: '!!' })
        .expect(400);

      const imported = await api()
        .post('/v1/admin/swipe/social/cities/import')
        .set(admin.auth)
        .send({
          items: [
            { countryCode: 'ES', name: city('Madrid') },
            { countryCode: 'ES', name: city('Sevilla') },
            { countryCode: 'MX', name: city('Puebla') },
          ],
        })
        .expect(200);
      expect(imported.body).toEqual({ created: 2, skipped: 1, invalid: 0 });

      const list = await api().get('/v1/admin/swipe/social/cities').set(admin.auth).expect(200);
      const mine = list.body.items.filter((item: { id: string }) => item.id.endsWith(tag));
      expect(mine).toHaveLength(4);
      for (const item of mine) expect(item).not.toHaveProperty('stage');

      const entries = (await logged('swipe.social_city')).slice(before);
      expect(entries.map((entry) => (entry.details as { change: string }).change)).toEqual([
        'created',
        'imported',
      ]);
    });

    it('opens a city to every member the moment it is added', async () => {
      const created = await api()
        .post('/v1/admin/swipe/social/cities')
        .set(admin.auth)
        .send({ countryCode: 'ES', name: city('Bilbao') })
        .expect(201);
      const res = await api().get('/v1/swipe/now/cities').set(member.auth).expect(200);
      expect((res.body.items as { id: string }[]).map((item) => item.id)).toContain(
        created.body.id,
      );
    });

    it('imports 500 names at the longest, refuses 501 and counts names with no letters', async () => {
      const items = Array.from({ length: 500 }, (_, n) => long(n));
      const over = await api()
        .post('/v1/admin/swipe/social/cities/import')
        .set(admin.auth)
        .send({ items: [...items, long(500)] });
      expect(over.status).toBe(400);
      const some = await api()
        .post('/v1/admin/swipe/social/cities/import')
        .set(admin.auth)
        .send({ items: [...items.slice(0, 3), { countryCode: 'ES', name: '!!' }] });
      expect([some.status, some.body.created, some.body.invalid]).toEqual([200, 3, 1]);
      const all = await api()
        .post('/v1/admin/swipe/social/cities/import')
        .set(admin.auth)
        .send({ items });
      expect([all.status, all.body.created, all.body.skipped]).toEqual([200, 497, 3]);
      await prisma.swipeNowCity.deleteMany({ where: { name: { endsWith: 'xxxxxxxxxx' } } });
    });
  });
});

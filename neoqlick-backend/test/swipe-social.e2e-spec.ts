import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/app.setup.js';
import { Role } from '../src/generated/prisma/client.js';
import { AppConfigService } from '../src/config/app-config.service.js';
import { SOCIAL_READY } from '../src/modules/swipe/swipe-social.rules.js';
import { SwipeSocialService } from '../src/modules/swipe/swipe-social.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

const tag = randomUUID().slice(0, 8);

type Person = { id: string; email: string; auth: { Authorization: string } };

/** What `GET /swipe/me` answered before the social switch: it gains `social` and nothing else. */
const STATUS_KEYS = [
  'acceptedTermsVersion',
  'allowed',
  'canUpload',
  'onboarded',
  'profile',
  'social',
  'superLikesLeft',
  'suspended',
  'suspension',
  'termsVersion',
  'verification',
];

async function boot(ready: { flash: boolean; now: boolean; live: boolean } | null) {
  let builder = Test.createTestingModule({ imports: [AppModule] });
  if (ready) builder = builder.overrideProvider(SOCIAL_READY).useValue(ready);
  const app = (await builder.compile()).createNestApplication<NestExpressApplication>({
    bufferLogs: true,
  });
  configureApp(app);
  await app.init();
  return app;
}

const city = (name: string) => `${name} ${tag}`;
const slug = (name: string) => `${name.toLowerCase()} ${tag}`.replaceAll(' ', '-');
const api = (app: NestExpressApplication) => request(app.getHttpServer());

const long = (n: number) => ({
  countryCode: 'ES',
  name: `${String(n).padStart(4, '0')} ${tag} ${'x'.repeat(90)}`,
});

describe('Swipe social switch (e2e)', () => {
  let shipped: NestExpressApplication;
  let ready: NestExpressApplication;
  let prisma: PrismaService;
  let admin: Person;
  let member: Person;
  let invited: Person;
  const cityIds: string[] = [];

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
    const token = await shipped.get(JwtService).signAsync({ sub: user.id, email, name, role });
    return { id: user.id, email, auth: { Authorization: `Bearer ${token}` } };
  }

  const me = (app: NestExpressApplication, who: Person) =>
    api(app).get('/v1/swipe/me').set(who.auth).expect(200);
  const setStage = (app: NestExpressApplication, feature: string, stage: string) =>
    api(app).put('/v1/admin/swipe/social/switch').set(admin.auth).send({ feature, stage });
  const social = async (app: NestExpressApplication, who: Person) =>
    (await me(app, who)).body.social;
  const post = (body: object) =>
    api(shipped).post('/v1/admin/swipe/social/invites').set(admin.auth).send(body);
  const logged = (action: string) =>
    prisma.activityLog.findMany({
      where: { action, actorId: admin.id },
      orderBy: { createdAt: 'asc' },
    });

  let citiesBefore: { id: string; stage: 'OFF' | 'TEAM' | 'INVITED' | 'EVERYONE' }[] = [];

  beforeAll(async () => {
    shipped = await boot(null);
    ready = await boot({ flash: true, now: true, live: true });
    prisma = shipped.get(PrismaService);
    citiesBefore = await prisma.swipeNowCity.findMany({ select: { id: true, stage: true } });
    await prisma.swipeNowCity.updateMany({ data: { stage: 'OFF' } });
    await prisma.swipeSocialSwitch.deleteMany({});
    (shipped.get(SwipeSocialService) as unknown as { invalidate(): void }).invalidate();
    (ready.get(SwipeSocialService) as unknown as { invalidate(): void }).invalidate();
    admin = await person('Admin', Role.ADMIN);
    member = await person('Member');
    invited = await person('Invited');
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await prisma.swipeSocialSwitch.updateMany({ data: { stage: 'OFF' } });
    await prisma.swipeNowCity.updateMany({ data: { stage: 'OFF' } });
    (shipped.get(SwipeSocialService) as unknown as { invalidate(): void }).invalidate();
    (ready.get(SwipeSocialService) as unknown as { invalidate(): void }).invalidate();
    await prisma.swipeSocialInvite.deleteMany({
      where: { userId: { in: [invited.id, member.id] } },
    });
  });

  afterAll(async () => {
    if (prisma) {
      await prisma.swipeNowCity.deleteMany({ where: { id: { endsWith: tag } } });
      for (const row of citiesBefore) {
        await prisma.swipeNowCity.updateMany({
          where: { id: row.id },
          data: { stage: row.stage },
        });
      }
      await prisma.swipeSocialSwitch.deleteMany({});
      await prisma.activityLog.deleteMany({ where: { actorId: admin.id } });
      await prisma.user.deleteMany({ where: { email: { endsWith: `${tag}@neoqlick.test` } } });
    }
    await shipped?.close();
    await ready?.close();
  });

  describe('as shipped (Flash ready, Now not ready)', () => {
    it('leaves GET /swipe/me as it was and adds only social, off for everybody when stage is OFF', async () => {
      for (const who of [member, admin, invited]) {
        const body = (await me(shipped, who)).body;
        expect(Object.keys(body).toSorted()).toEqual(STATUS_KEYS);
        expect(body.social).toEqual({ flash: false, now: false, live: false });
      }
    });

    it('needs a signed-in administrator for every route of the switch', async () => {
      const id = randomUUID();
      const routes: [string, string, object?][] = [
        ['get', '/v1/admin/swipe/social/switch'],
        ['put', '/v1/admin/swipe/social/switch', { feature: 'FLASH', stage: 'OFF' }],
        ['get', '/v1/admin/swipe/social/invites'],
        ['post', '/v1/admin/swipe/social/invites', { feature: 'FLASH', userId: id }],
        ['delete', `/v1/admin/swipe/social/invites/FLASH/${id}`],
        ['get', '/v1/admin/swipe/social/cities'],
        ['post', '/v1/admin/swipe/social/cities', { countryCode: 'ES', name: 'Madrid' }],
        [
          'post',
          '/v1/admin/swipe/social/cities/import',
          { items: [{ countryCode: 'ES', name: 'X' }] },
        ],
        ['patch', '/v1/admin/swipe/social/cities/ES-madrid', { stage: 'OFF' }],
      ];
      for (const [method, path, body] of routes) {
        const call = (token?: Person) => {
          let req = (
            request(shipped.getHttpServer()) as unknown as Record<
              string,
              (p: string) => request.Test
            >
          )[method]!(path);
          if (token) req = req.set(token.auth);
          return body ? req.send(body) : req;
        };
        expect((await call()).status, `${method} ${path} anonymous`).toBe(401);
        expect((await call(member)).status, `${method} ${path} member`).toBe(403);
      }
    });

    it('shows Flash ready and Now not ready', async () => {
      const res = await api(shipped)
        .get('/v1/admin/swipe/social/switch')
        .set(admin.auth)
        .expect(200);
      expect(res.body.items).toEqual([
        expect.objectContaining({ feature: 'FLASH', stage: 'OFF', ready: true, killed: false }),
        expect.objectContaining({ feature: 'NOW', stage: 'OFF', ready: true, killed: false }),
        expect.objectContaining({ feature: 'LIVE', stage: 'OFF', ready: true, killed: false }),
      ]);
    });

    it('refuses every stage above OFF when READY is false, even with the launch confirmed', async () => {
      const unready = await boot({ flash: false, now: false, live: false });
      try {
        vi.spyOn(unready.get(AppConfigService), 'socialLaunchOk', 'get').mockReturnValue([
          'flash',
          'now',
        ]);
        for (const stage of ['TEAM', 'INVITED', 'EVERYONE']) {
          const res = await setStage(unready, 'NOW', stage).expect(409);
          expect(res.body.code, `NOW ${stage}`).toBe('NOT_READY');
        }
        expect(await prisma.swipeSocialSwitch.count({ where: { stage: { not: 'OFF' } } })).toBe(0);
      } finally {
        await unready.close();
      }
    });

    it('lets the team write OFF, and logs it', async () => {
      const before = (await logged('swipe.social_switch')).length;
      const res = await setStage(shipped, 'FLASH', 'OFF').expect(200);
      expect(res.body).toMatchObject({ feature: 'FLASH', stage: 'OFF', updatedById: admin.id });
      const entries = await logged('swipe.social_switch');
      expect(entries.length).toBe(before + 1);
      expect(entries.at(-1)).toMatchObject({
        targetType: 'swipe',
        targetId: 'FLASH',
        details: { feature: 'FLASH', from: 'OFF', to: 'OFF' },
      });
    });

    it('caps unconfirmed FLASH and NOW at TEAM even when rows say EVERYONE', async () => {
      await setStage(shipped, 'FLASH', 'OFF').expect(200);
      await prisma.swipeSocialSwitch.update({
        where: { feature: 'FLASH' },
        data: { stage: 'EVERYONE' },
      });
      await prisma.swipeSocialSwitch.upsert({
        where: { feature: 'NOW' },
        create: { feature: 'NOW', stage: 'EVERYONE' },
        update: { stage: 'EVERYONE' },
      });
      await prisma.swipeNowCity.upsert({
        where: { id: 'ES-cap-check' },
        create: { id: 'ES-cap-check', countryCode: 'ES', name: 'Cap Check', stage: 'EVERYONE' },
        update: { stage: 'EVERYONE' },
      });
      (shipped.get(SwipeSocialService) as unknown as { invalidate(): void }).invalidate();
      await api(shipped)
        .post('/v1/admin/swipe/social/invites')
        .set(admin.auth)
        .send({ feature: 'FLASH', userId: invited.id })
        .expect(201);
      expect(await social(shipped, member)).toEqual({ flash: false, now: false, live: false });
      expect(await social(shipped, invited)).toEqual({ flash: false, now: false, live: false });
      expect(await social(shipped, admin)).toEqual({ flash: true, now: true, live: false });
      await prisma.swipeNowCity.deleteMany({ where: { id: 'ES-cap-check' } });
      await prisma.swipeSocialInvite.deleteMany({ where: { userId: invited.id } });
      await prisma.swipeSocialSwitch.deleteMany({});
    });

    it('validates the body', async () => {
      expect((await setStage(shipped, 'UNKNOWN', 'OFF')).status).toBe(400);
      expect((await setStage(shipped, 'FLASH', 'MAYBE')).status).toBe(400);
    });
  });

  describe('invitations', () => {
    it('invites by email or id once, lists them, removes them and logs each change', async () => {
      const before = (await logged('swipe.social_invite')).length;
      const first = await api(shipped)
        .post('/v1/admin/swipe/social/invites')
        .set(admin.auth)
        .send({ feature: 'FLASH', email: invited.email.toUpperCase() })
        .expect(201);
      expect(first.body).toEqual({ userId: invited.id, feature: 'FLASH', created: true });
      const again = await api(shipped)
        .post('/v1/admin/swipe/social/invites')
        .set(admin.auth)
        .send({ feature: 'FLASH', userId: invited.id })
        .expect(201);
      expect(again.body.created).toBe(false);
      await api(shipped)
        .post('/v1/admin/swipe/social/invites')
        .set(admin.auth)
        .send({ feature: 'NOW', userId: invited.id })
        .expect(201);

      const list = await api(shipped)
        .get('/v1/admin/swipe/social/invites?feature=FLASH')
        .set(admin.auth)
        .expect(200);
      expect(list.body.items).toEqual([
        expect.objectContaining({
          userId: invited.id,
          email: invited.email,
          feature: 'FLASH',
          byId: admin.id,
        }),
      ]);

      const exported = await api(shipped).get('/v1/auth/me/export').set(invited.auth).expect(200);
      expect(exported.body.swipe.socialInvites).toEqual([
        { feature: 'FLASH', createdAt: expect.any(String) },
        { feature: 'NOW', createdAt: expect.any(String) },
      ]);

      await api(shipped)
        .delete(`/v1/admin/swipe/social/invites/FLASH/${invited.id}`)
        .set(admin.auth)
        .expect(204);
      await api(shipped)
        .delete(`/v1/admin/swipe/social/invites/FLASH/${invited.id}`)
        .set(admin.auth)
        .expect(404);
      await api(shipped)
        .delete(`/v1/admin/swipe/social/invites/NOW/${invited.id}`)
        .set(admin.auth)
        .expect(204);

      const entries = (await logged('swipe.social_invite')).slice(before);
      expect(entries.map((entry) => entry.details)).toEqual([
        { feature: 'FLASH', change: 'added' },
        { feature: 'NOW', change: 'added' },
        { feature: 'FLASH', change: 'removed' },
        { feature: 'NOW', change: 'removed' },
      ]);
      expect(entries.every((entry) => entry.targetId === invited.id)).toBe(true);
    });

    it('answers 404 for an account that does not exist and 400 for a bad body', async () => {
      const statuses = [
        (await post({ feature: 'FLASH', email: `nobody-${tag}@neoqlick.test` })).status,
        (await post({ feature: 'FLASH', userId: randomUUID() })).status,
        (await post({ feature: 'FLASH' })).status,
        (await post({ feature: 'FLASH', userId: randomUUID(), email: 'a@b.co' })).status,
        (await post({ feature: 'UNKNOWN', userId: randomUUID() })).status,
      ];
      expect(statuses).toEqual([404, 404, 400, 400, 400]);
    });

    it('finds the account by its exact email: an underscore is not a wildcard', async () => {
      const lookalike = await person('Wild-cardxy');
      const wanted = await person('Wild_cardxy');
      const res = await post({ feature: 'FLASH', email: wanted.email.toUpperCase() });
      expect(res.status).toBe(201);
      expect(res.body.userId).toBe(wanted.id);
      expect(await prisma.swipeSocialInvite.count({ where: { userId: lookalike.id } })).toBe(0);
      expect(await prisma.swipeSocialInvite.count({ where: { userId: wanted.id } })).toBe(1);
    });

    it('keeps the switch and the invitations when the administrator who made them is deleted', async () => {
      const temp = await person('Tempadmin', Role.ADMIN);
      await prisma.swipeSocialSwitch.deleteMany({ where: { feature: 'FLASH' } });
      const put = await api(shipped)
        .put('/v1/admin/swipe/social/switch')
        .set(temp.auth)
        .send({ feature: 'FLASH', stage: 'OFF' });
      const invite = await api(shipped)
        .post('/v1/admin/swipe/social/invites')
        .set(temp.auth)
        .send({ feature: 'FLASH', userId: member.id });
      expect([put.status, invite.status]).toEqual([200, 201]);
      expect(
        (await prisma.swipeSocialSwitch.findUnique({ where: { feature: 'FLASH' } }))?.updatedById,
      ).toBe(temp.id);
      await prisma.user.delete({ where: { id: temp.id } });
      expect(
        await prisma.swipeSocialSwitch.findUnique({ where: { feature: 'FLASH' } }),
      ).toMatchObject({
        stage: 'OFF',
        updatedById: null,
      });
      expect(
        await prisma.swipeSocialInvite.findFirst({ where: { userId: member.id } }),
      ).toMatchObject({
        feature: 'FLASH',
        byId: null,
      });
    });

    it('goes with the account: the invitation is deleted with the person', async () => {
      const temp = await person('Temp');
      await api(shipped)
        .post('/v1/admin/swipe/social/invites')
        .set(admin.auth)
        .send({ feature: 'FLASH', userId: temp.id })
        .expect(201);
      await prisma.user.delete({ where: { id: temp.id } });
      expect(await prisma.swipeSocialInvite.count({ where: { userId: temp.id } })).toBe(0);
    });
  });

  describe('cities', () => {
    it('adds, rejects repeats, imports, sets a stage and logs each change', async () => {
      const before = (await logged('swipe.social_city')).length;
      const madrid = await api(shipped)
        .post('/v1/admin/swipe/social/cities')
        .set(admin.auth)
        .send({ countryCode: 'ES', name: city('Madrid') })
        .expect(201);
      expect(madrid.body).toMatchObject({
        id: `ES-${slug('Madrid')}`,
        countryCode: 'ES',
        stage: 'OFF',
      });
      cityIds.push(madrid.body.id);
      await api(shipped)
        .post('/v1/admin/swipe/social/cities')
        .set(admin.auth)
        .send({ countryCode: 'ES', name: city('Madrid') })
        .expect(409);
      await api(shipped)
        .post('/v1/admin/swipe/social/cities')
        .set(admin.auth)
        .send({ countryCode: 'ZZ', name: 'Nowhere' })
        .expect(400);
      await api(shipped)
        .post('/v1/admin/swipe/social/cities')
        .set(admin.auth)
        .send({ countryCode: 'ES', name: '!!' })
        .expect(400);

      const imported = await api(shipped)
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

      const list = await api(shipped)
        .get('/v1/admin/swipe/social/cities')
        .set(admin.auth)
        .expect(200);
      expect(list.body.items.filter((item: { id: string }) => item.id.endsWith(tag))).toHaveLength(
        3,
      );

      await api(shipped)
        .patch(`/v1/admin/swipe/social/cities/${madrid.body.id}`)
        .set(admin.auth)
        .send({ stage: 'EVERYONE' })
        .expect(409);
      const off = await api(shipped)
        .patch(`/v1/admin/swipe/social/cities/${madrid.body.id}`)
        .set(admin.auth)
        .send({ stage: 'OFF' })
        .expect(200);
      expect(off.body.stage).toBe('OFF');
      await api(shipped)
        .patch('/v1/admin/swipe/social/cities/ES-nowhere')
        .set(admin.auth)
        .send({ stage: 'OFF' })
        .expect(404);

      const entries = (await logged('swipe.social_city')).slice(before);
      expect(entries.map((entry) => (entry.details as { change: string }).change)).toEqual([
        'created',
        'imported',
        'stage',
      ]);
    });
  });

  describe('with the features ready', () => {
    it('lets Flash in by stage: OFF, TEAM, INVITED, EVERYONE', async () => {
      vi.spyOn(ready.get(AppConfigService), 'socialLaunchOk', 'get').mockReturnValue(['flash']);
      await api(ready)
        .post('/v1/admin/swipe/social/invites')
        .set(admin.auth)
        .send({ feature: 'FLASH', userId: invited.id })
        .expect(201);
      const who = async () => [
        (await social(ready, admin)).flash,
        (await social(ready, invited)).flash,
        (await social(ready, member)).flash,
      ];

      expect(await who()).toEqual([false, false, false]);
      expect((await setStage(ready, 'FLASH', 'TEAM').expect(200)).body).toMatchObject({
        stage: 'TEAM',
        effectiveStage: 'TEAM',
        ready: true,
      });
      expect(await who()).toEqual([true, false, false]);
      await setStage(ready, 'FLASH', 'INVITED').expect(200);
      expect(await who()).toEqual([true, true, false]);
      await setStage(ready, 'FLASH', 'EVERYONE').expect(200);
      expect(await who()).toEqual([true, true, true]);
      await setStage(ready, 'FLASH', 'OFF').expect(200);
      expect(await who()).toEqual([false, false, false]);

      const entries = (await logged('swipe.social_switch')).filter(
        (entry) => (entry.details as { feature: string }).feature === 'FLASH',
      );
      expect(entries.slice(-4).map((entry) => (entry.details as { to: string }).to)).toEqual([
        'TEAM',
        'INVITED',
        'EVERYONE',
        'OFF',
      ]);
      await prisma.swipeSocialInvite.deleteMany({ where: { userId: invited.id } });
    });

    it('needs the launch confirmed for INVITED and EVERYONE, not for TEAM', async () => {
      await setStage(ready, 'FLASH', 'TEAM').expect(200);
      for (const stage of ['INVITED', 'EVERYONE']) {
        const res = await setStage(ready, 'FLASH', stage).expect(409);
        expect(res.body.code).toBe('LAUNCH_NOT_CONFIRMED');
      }
      expect((await social(ready, member)).flash).toBe(false);
      vi.spyOn(ready.get(AppConfigService), 'socialLaunchOk', 'get').mockReturnValue(['now']);
      await setStage(ready, 'FLASH', 'EVERYONE').expect(409);
      await setStage(ready, 'NOW', 'EVERYONE').expect(200);
    });

    it('turns a feature off at once when it is killed, and refuses to raise it', async () => {
      vi.spyOn(ready.get(AppConfigService), 'socialLaunchOk', 'get').mockReturnValue(['flash']);
      await setStage(ready, 'FLASH', 'EVERYONE').expect(200);
      expect((await social(ready, member)).flash).toBe(true);
      vi.spyOn(ready.get(AppConfigService), 'socialKill', 'get').mockReturnValue(['flash']);
      for (const who of [member, admin]) expect((await social(ready, who)).flash).toBe(false);
      const res = await setStage(ready, 'FLASH', 'TEAM').expect(409);
      expect(res.body.code).toBe('KILLED');
      await setStage(ready, 'FLASH', 'OFF').expect(200);
    });

    it('refuses a city stage with the same codes as the feature', async () => {
      const created = await api(ready)
        .post('/v1/admin/swipe/social/cities')
        .set(admin.auth)
        .send({ countryCode: 'ES', name: city('Bilbao') })
        .expect(201);
      cityIds.push(created.body.id);
      const patch = (stage: string) =>
        api(ready)
          .patch(`/v1/admin/swipe/social/cities/${created.body.id}`)
          .set(admin.auth)
          .send({ stage });
      vi.spyOn(ready.get(AppConfigService), 'socialLaunchOk', 'get').mockReturnValue([]);
      const unconfirmed = await patch('EVERYONE');
      expect([unconfirmed.status, unconfirmed.body.code]).toEqual([409, 'LAUNCH_NOT_CONFIRMED']);
      expect((await patch('TEAM')).status).toBe(200);
      vi.spyOn(ready.get(AppConfigService), 'socialKill', 'get').mockReturnValue(['now']);
      const killed = await patch('TEAM');
      expect([killed.status, killed.body.code]).toEqual([409, 'KILLED']);
      expect((await patch('OFF')).status).toBe(200);
    });

    it('imports 500 names at the longest, refuses 501 and counts names with no letters', async () => {
      const items = Array.from({ length: 500 }, (_, n) => long(n));
      const over = await api(ready)
        .post('/v1/admin/swipe/social/cities/import')
        .set(admin.auth)
        .send({ items: [...items, long(500)] });
      expect(over.status).toBe(400);
      const some = await api(ready)
        .post('/v1/admin/swipe/social/cities/import')
        .set(admin.auth)
        .send({ items: [...items.slice(0, 3), { countryCode: 'ES', name: '!!' }] });
      expect([some.status, some.body.created, some.body.invalid]).toEqual([200, 3, 1]);
      const all = await api(ready)
        .post('/v1/admin/swipe/social/cities/import')
        .set(admin.auth)
        .send({ items });
      expect([all.status, all.body.created, all.body.skipped]).toEqual([200, 497, 3]);
      await prisma.swipeNowCity.deleteMany({ where: { name: { endsWith: 'xxxxxxxxxx' } } });
    });

    it('lets in the invited at INVITED, for the ceiling and for the city', async () => {
      vi.spyOn(ready.get(AppConfigService), 'socialLaunchOk', 'get').mockReturnValue(['now']);
      const created = await api(ready)
        .post('/v1/admin/swipe/social/cities')
        .set(admin.auth)
        .send({ countryCode: 'ES', name: city('Leon') })
        .expect(201);
      cityIds.push(created.body.id);
      await api(ready)
        .post('/v1/admin/swipe/social/invites')
        .set(admin.auth)
        .send({ feature: 'NOW', userId: invited.id })
        .expect(201);
      const patched = await api(ready)
        .patch(`/v1/admin/swipe/social/cities/${created.body.id}`)
        .set(admin.auth)
        .send({ stage: 'INVITED' });
      expect([patched.status, (await setStage(ready, 'NOW', 'INVITED')).status]).toEqual([
        200, 200,
      ]);
      expect([
        (await social(ready, admin)).now,
        (await social(ready, invited)).now,
        (await social(ready, member)).now,
      ]).toEqual([true, true, false]);
      expect((await setStage(ready, 'NOW', 'TEAM')).status).toBe(200);
      expect((await social(ready, invited)).now).toBe(false);
    });

    it('applies the lower of Now ceiling and city stage', async () => {
      vi.spyOn(ready.get(AppConfigService), 'socialLaunchOk', 'get').mockReturnValue(['now']);
      const created = await api(ready)
        .post('/v1/admin/swipe/social/cities')
        .set(admin.auth)
        .send({ countryCode: 'ES', name: city('Valencia') })
        .expect(201);
      cityIds.push(created.body.id);
      const patch = (stage: string) =>
        api(ready)
          .patch(`/v1/admin/swipe/social/cities/${created.body.id}`)
          .set(admin.auth)
          .send({ stage });
      const who = async () => [(await social(ready, admin)).now, (await social(ready, member)).now];

      await patch('EVERYONE').expect(200);
      expect(await who()).toEqual([false, false]);
      await setStage(ready, 'NOW', 'TEAM').expect(200);
      expect(await who()).toEqual([true, false]);
      await setStage(ready, 'NOW', 'EVERYONE').expect(200);
      expect(await who()).toEqual([true, true]);
      await patch('TEAM').expect(200);
      expect(await who()).toEqual([true, false]);
      await patch('OFF').expect(200);
      expect(await who()).toEqual([false, false]);
    });

    it('caches the stages for 5 seconds and drops them on every write', async () => {
      vi.spyOn(ready.get(AppConfigService), 'socialLaunchOk', 'get').mockReturnValue(['flash']);
      await setStage(ready, 'FLASH', 'OFF').expect(200);
      expect((await social(ready, member)).flash).toBe(false);
      await prisma.swipeSocialSwitch.update({
        where: { feature: 'FLASH' },
        data: { stage: 'EVERYONE' },
      });
      expect((await social(ready, member)).flash).toBe(false);
      await api(ready)
        .post('/v1/admin/swipe/social/invites')
        .set(admin.auth)
        .send({ feature: 'NOW', userId: invited.id })
        .expect(201);
      expect((await social(ready, member)).flash).toBe(true);
      await setStage(ready, 'FLASH', 'OFF').expect(200);
      expect((await social(ready, member)).flash).toBe(false);
      await prisma.swipeSocialInvite.deleteMany({ where: { userId: invited.id } });
    });

    it('settles on one of the stages when changes arrive together, one log entry each', async () => {
      vi.spyOn(ready.get(AppConfigService), 'socialLaunchOk', 'get').mockReturnValue(['flash']);
      const before = (await logged('swipe.social_switch')).length;
      const stages = ['TEAM', 'INVITED', 'EVERYONE'];
      const results = await Promise.all(stages.map((stage) => setStage(ready, 'FLASH', stage)));
      expect(results.map((res) => res.status)).toEqual([200, 200, 200]);
      const now = await api(ready).get('/v1/admin/swipe/social/switch').set(admin.auth).expect(200);
      const flash = now.body.items.find((item: { feature: string }) => item.feature === 'FLASH');
      expect(stages).toContain(flash.stage);
      expect((await logged('swipe.social_switch')).length).toBe(before + 3);
      await api(ready)
        .post('/v1/admin/swipe/social/invites')
        .set(admin.auth)
        .send({ feature: 'FLASH', userId: invited.id })
        .expect(201);
      const expected = {
        TEAM: [true, false, false],
        INVITED: [true, true, false],
        EVERYONE: [true, true, true],
      }[flash.stage as 'TEAM' | 'INVITED' | 'EVERYONE'];
      expect([
        (await social(ready, admin)).flash,
        (await social(ready, invited)).flash,
        (await social(ready, member)).flash,
      ]).toEqual(expected);
      const chain = (await logged('swipe.social_switch'))
        .slice(before)
        .map((entry) => entry.details as { from: string; to: string });
      // Entries are written after their commits, so their order may differ: each stage is left once.
      const left = ['OFF', ...chain.map((entry) => entry.to)];
      left.splice(left.lastIndexOf(flash.stage), 1);
      expect(chain.map((entry) => entry.from).toSorted()).toEqual(left.toSorted());
    });
  });
});

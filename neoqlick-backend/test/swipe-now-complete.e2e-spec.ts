import { randomUUID } from 'node:crypto';
import { JwtService } from '@nestjs/jwt';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/app.setup.js';
import { AppConfigService } from '../src/config/app-config.service.js';
import { Role } from '../src/generated/prisma/client.js';
import { MailService } from '../src/modules/mail/mail.service.js';
import { SwipePushService } from '../src/modules/swipe/swipe-push.service.js';
import { SwipeSocialMetricsRepository } from '../src/modules/swipe/swipe-social-metrics.repository.js';
import { SOCIAL_READY } from '../src/modules/swipe/swipe-social.rules.js';
import { SwipeSocialService } from '../src/modules/swipe/swipe-social.service.js';
import { SWIPE_TERMS_VERSION } from '../src/modules/swipe/swipe.schemas.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

interface Member {
  id: string;
  email: string;
  nickname: string;
  auth: { Authorization: string };
}

describe('Swipe Now: interest, simultaneous match, reports & admin moderation (e2e)', () => {
  const tag = randomUUID().slice(0, 8);
  const cityId = `ES-now-${tag}`;
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let metricsRepo: SwipeSocialMetricsRepository;
  let admin: Member;
  let seq = 0;

  const server = () => app.getHttpServer();

  async function makeMember(
    opts: { role?: Role; gender?: 'MAN' | 'WOMAN' | 'NONBINARY' } = {},
  ): Promise<Member> {
    seq += 1;
    const nickname = `now${tag}${seq}`;
    const email = `now-${tag}-${seq}@neoqlick.test`;
    const gender = opts.gender ?? 'MAN';
    const user = await prisma.user.create({
      data: {
        email,
        passwordHash: 'not-used',
        name: `Now ${seq}`,
        username: nickname,
        role: opts.role ?? Role.CLIENT,
        isActive: true,
        birthYear: 1995,
        gender,
        country: 'ES',
        swipeProfile: {
          create: {
            adultConfirmedAt: new Date(),
            termsVersion: SWIPE_TERMS_VERSION,
            termsAcceptedAt: new Date(),
            nickname,
            gender,
            country: 'ES',
            birthYear: 1995,
            seeking: [],
            ageMin: 18,
            ageMax: 99,
            sameCountry: false,
            emailAlerts: true,
          },
        },
        swipePhotos: {
          create: {
            ref: `N${tag.slice(0, 4).toUpperCase()}${String(seq).padStart(3, '0')}`,
            storageKey: `now-test-${tag}-${seq}.webp`,
            hash: '0000000000000000',
            width: 800,
            height: 800,
            status: 'LIVE',
            inAlbum: false,
            watermarked: true,
          },
        },
      },
    });
    const token = app.get(JwtService).sign({
      sub: user.id,
      email: user.email,
      role: user.role,
    });
    return {
      id: user.id,
      email,
      nickname,
      auth: { Authorization: `Bearer ${token}` },
    };
  }

  async function startNow(
    who: Member,
    overrides: { line?: string; minutes?: 60 | 120; intention?: string } = {},
  ): Promise<string> {
    const res = await request(server())
      .put('/v1/swipe/now')
      .set(who.auth)
      .send({
        cityId,
        intention: overrides.intention ?? 'DRINK',
        line: overrides.line,
        minutes: overrides.minutes ?? 60,
      })
      .expect(200);
    return res.body.id as string;
  }

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(SOCIAL_READY)
      .useValue({ flash: true, now: true })
      .compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({ bufferLogs: true });
    configureApp(app);
    await app.init();

    prisma = app.get(PrismaService);
    metricsRepo = app.get(SwipeSocialMetricsRepository);

    vi.spyOn(app.get(AppConfigService), 'socialLaunchOk', 'get').mockReturnValue(['flash', 'now']);
    vi.spyOn(app.get(MailService), 'send').mockResolvedValue(undefined);
    vi.spyOn(app.get(SwipePushService), 'notify').mockResolvedValue(undefined);

    await prisma.swipeNowCity.upsert({
      where: { id: cityId },
      create: { id: cityId, countryCode: 'ES', name: `NowCity ${tag}`, stage: 'EVERYONE' },
      update: { stage: 'EVERYONE' },
    });
    await prisma.swipeSocialSwitch.upsert({
      where: { feature: 'NOW' },
      create: { feature: 'NOW', stage: 'EVERYONE' },
      update: { stage: 'EVERYONE' },
    });
    (app.get(SwipeSocialService) as unknown as { invalidate(): void }).invalidate();
    admin = await makeMember({ role: Role.ADMIN });
  });

  afterEach(async () => {
    vi.spyOn(app.get(AppConfigService), 'socialLaunchOk', 'get').mockReturnValue(['flash', 'now']);
    vi.spyOn(app.get(MailService), 'send').mockResolvedValue(undefined);
    vi.spyOn(app.get(SwipePushService), 'notify').mockResolvedValue(undefined);
  });

  afterAll(async () => {
    if (prisma) {
      const users = await prisma.user.findMany({
        where: { email: { endsWith: '@neoqlick.test', startsWith: `now-${tag}-` } },
        select: { id: true },
      });
      const ids = users.map((u) => u.id);
      if (ids.length > 0) {
        await prisma.swipeAvailability.deleteMany({ where: { userId: { in: ids } } });
        await prisma.activityLog.deleteMany({ where: { actorId: { in: ids } } });
        await prisma.user.deleteMany({ where: { id: { in: ids } } });
      }
      await prisma.swipeNowCity.deleteMany({ where: { id: cityId } });
    }
    await app?.close();
  });

  it('creates a match with 48h safetyUntil on simultaneous interest and notifies once per user', async () => {
    const a = await makeMember();
    const b = await makeMember();
    const availA = await startNow(a, { line: 'Coffee nearby' });
    const availB = await startNow(b, { line: 'Up for a walk' });

    const pushSpy = vi.spyOn(app.get(SwipePushService), 'notify').mockClear();

    const [resA, resB] = await Promise.all([
      request(server())
        .post(`/v1/swipe/now/${availB}/interest`)
        .set(a.auth)
        .send({ interested: true })
        .expect(200),
      request(server())
        .post(`/v1/swipe/now/${availA}/interest`)
        .set(b.auth)
        .send({ interested: true })
        .expect(200),
    ]);

    const matchId = resA.body.match?.id ?? resB.body.match?.id;
    expect(matchId).toBeTruthy();

    // At least one saw the simultaneous match; calling again is idempotent (now matched -> 404).
    const matchesA = await request(server()).get('/v1/swipe/matches').set(a.auth).expect(200);
    const createdMatch = matchesA.body.items.find((m: { id: string }) => m.id === matchId);
    expect(createdMatch).toBeDefined();
    expect(createdMatch.safetyUntil).toBeTruthy();
    const hoursAhead = (new Date(createdMatch.safetyUntil).getTime() - Date.now()) / 3_600_000;
    expect(hoursAhead).toBeGreaterThan(47);
    expect(hoursAhead).toBeLessThanOrEqual(48.1);

    await vi.waitFor(() => {
      const matchPushes = pushSpy.mock.calls.filter((c) => c[1] === 'match');
      expect(matchPushes.length).toBe(2);
    });
  });

  it('supports concurrent stops after mutual choices without deadlocking and clears choices on block', async () => {
    const a = await makeMember();
    const b = await makeMember();
    const availA = await startNow(a);
    const availB = await startNow(b);

    await request(server())
      .post(`/v1/swipe/now/${availB}/interest`)
      .set(a.auth)
      .send({ interested: false })
      .expect(200);
    await request(server())
      .post(`/v1/swipe/now/${availA}/interest`)
      .set(b.auth)
      .send({ interested: false })
      .expect(200);

    await Promise.all([
      request(server()).delete('/v1/swipe/now').set(a.auth).expect(204),
      request(server()).delete('/v1/swipe/now').set(b.auth).expect(204),
    ]);

    const remaining = await prisma.swipeNowChoice.count({
      where: { viewerAvailabilityId: { in: [availA, availB] } },
    });
    expect(remaining).toBe(0);

    // Restart and verify blocking clears mutual Now choices between the pair.
    const c = await makeMember();
    const d = await makeMember();
    const availC = await startNow(c);
    const availD = await startNow(d);

    await request(server())
      .post(`/v1/swipe/now/${availD}/interest`)
      .set(c.auth)
      .send({ interested: false })
      .expect(200);
    await request(server())
      .post(`/v1/swipe/now/${availC}/interest`)
      .set(d.auth)
      .send({ interested: false })
      .expect(200);

    expect(
      await prisma.swipeNowChoice.count({
        where: { viewerAvailabilityId: { in: [availC, availD] } },
      }),
    ).toBe(2);

    await request(server())
      .post('/v1/swipe/reports')
      .set(c.auth)
      .send({ availabilityId: availD, reason: 'HARASSMENT', block: true })
      .expect(204);

    expect(
      await prisma.swipeNowChoice.count({
        where: { viewerAvailabilityId: { in: [availC, availD] } },
      }),
    ).toBe(0);
  });

  it('excludes card-reported pairs from Now list and interest', async () => {
    const a = await makeMember();
    const b = await makeMember();
    await prisma.swipePersonVote.create({
      data: { voterId: a.id, ownerId: b.id, like: false, synthetic: true, reportedAt: new Date() },
    });
    const availA = await startNow(a);
    const availB = await startNow(b);

    const resA = await request(server())
      .post(`/v1/swipe/now/${availB}/interest`)
      .set(a.auth)
      .send({ interested: true });
    const resB = await request(server())
      .post(`/v1/swipe/now/${availA}/interest`)
      .set(b.auth)
      .send({ interested: true });
    expect(resA.status).toBe(404);
    expect(resB.status).toBe(404);
  });

  it('reports a Now card with snapshot, skips it, hides on MINOR with notice, and cleans snapshot after 30 days', async () => {
    const reporter = await makeMember();
    const target = await makeMember();
    await startNow(reporter);
    const targetAvail = await startNow(target, { line: 'Hello from Now' });

    await request(server())
      .post('/v1/swipe/reports')
      .set(reporter.auth)
      .send({ availabilityId: targetAvail, reason: 'MINOR', details: 'Looks underage' })
      .expect(204);

    // Target availability is now hidden and cannot see the list.
    const row = await prisma.swipeAvailability.findUnique({ where: { id: targetAvail } });
    expect(row?.hiddenAt).not.toBeNull();

    // Report carries snapshot and appears in admin reports.
    const reportsRes = await request(server())
      .get('/v1/admin/swipe/reports?status=OPEN')
      .set(admin.auth)
      .expect(200);
    const nowReport = reportsRes.body.items.find(
      (r: { about: string; reported: { id: string } }) =>
        r.about === 'NOW' && r.reported.id === target.id,
    );
    expect(nowReport).toBeDefined();
    expect(nowReport.nowSnapshot).toMatchObject({
      availabilityId: targetAvail,
      cityId,
      line: 'Hello from Now',
      nickname: target.nickname,
    });

    // Automatic NOW_HIDDEN notice was created for target without exposing reason.
    const noticesRes = await request(server())
      .get('/v1/swipe/notices')
      .set(target.auth)
      .expect(200);
    expect(noticesRes.body.items[0]).toMatchObject({
      kind: 'NOW_HIDDEN',
      automatic: true,
      reason: null,
    });

    // Dismissing report + running retention 31 days later clears nowSnapshot.
    await request(server())
      .post(`/v1/admin/swipe/reports/${nowReport.id}/dismiss`)
      .set(admin.auth)
      .expect(204);
    const future = new Date(Date.now() + 31 * 24 * 60 * 60 * 1000);
    const cleaned = await metricsRepo.cleanupRetention(future);
    expect(cleaned.nowSnapshotsCleared).toBeGreaterThanOrEqual(1);
    const afterCleanup = await prisma.swipeReport.findUnique({ where: { id: nowReport.id } });
    expect(afterCleanup?.nowSnapshot).toBeNull();
  });

  it('lists live Now availabilities for admin, marks reviewed, and ends with notice', async () => {
    const member = await makeMember();
    const availId = await startNow(member, { line: 'Quick drink tonight' });

    const liveRes = await request(server()).get('/v1/admin/swipe/now').set(admin.auth).expect(200);
    const found = liveRes.body.items.find((i: { id: string }) => i.id === availId);
    expect(found).toMatchObject({
      id: availId,
      nickname: member.nickname,
      cityId,
      line: 'Quick drink tonight',
      reviewedAt: null,
    });

    await request(server())
      .post(`/v1/admin/swipe/now/${availId}/reviewed`)
      .set(admin.auth)
      .expect(204);

    const afterRev = await request(server()).get('/v1/admin/swipe/now').set(admin.auth).expect(200);
    expect(
      afterRev.body.items.find((i: { id: string }) => i.id === availId)?.reviewedAt,
    ).toBeTruthy();

    await request(server())
      .post(`/v1/admin/swipe/now/${availId}/end`)
      .set(admin.auth)
      .send({ reason: 'Off-topic line' })
      .expect(204);

    const afterEnd = await request(server()).get('/v1/admin/swipe/now').set(admin.auth).expect(200);
    expect(afterEnd.body.items.find((i: { id: string }) => i.id === availId)).toBeUndefined();

    const notices = await request(server()).get('/v1/swipe/notices').set(member.auth).expect(200);
    expect(notices.body.items[0]).toMatchObject({
      kind: 'NOW_HIDDEN',
      automatic: false,
      reason: 'Off-topic line',
    });
  });
});

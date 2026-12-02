import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { JwtService } from '@nestjs/jwt';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/app.setup.js';
import { AppConfigService } from '../src/config/app-config.service.js';
import { Role } from '../src/generated/prisma/client.js';
import { SWIPE_TERMS_VERSION } from '../src/modules/swipe/swipe.schemas.js';
import { SOCIAL_READY } from '../src/modules/swipe/swipe-social.rules.js';
import { SwipeSocialService } from '../src/modules/swipe/swipe-social.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

type Member = { id: string; email: string; nickname: string; auth: { Authorization: string } };

function openWs(url: string): Promise<{
  ws: WebSocket;
  next: (predicate?: (msg: Record<string, unknown>) => boolean) => Promise<Record<string, unknown>>;
}> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, { headers: { Origin: 'http://localhost:3000' } });
    const queue: Record<string, unknown>[] = [];
    const waiters: Array<{
      predicate: (msg: Record<string, unknown>) => boolean;
      resolve: (msg: Record<string, unknown>) => void;
    }> = [];

    ws.on('message', (raw) => {
      const msg = JSON.parse(String(raw)) as Record<string, unknown>;
      const idx = waiters.findIndex((w) => w.predicate(msg));
      if (idx >= 0) {
        const waiter = waiters.splice(idx, 1)[0]!;
        waiter.resolve(msg);
      } else {
        queue.push(msg);
      }
    });

    ws.once('open', () => {
      resolve({
        ws,
        next: (predicate = () => true) => {
          const idx = queue.findIndex(predicate);
          if (idx >= 0) return Promise.resolve(queue.splice(idx, 1)[0]!);
          return new Promise((res, rej) => {
            const timer = setTimeout(() => rej(new Error('WS message timeout')), 5_000);
            waiters.push({
              predicate,
              resolve: (msg) => {
                clearTimeout(timer);
                res(msg);
              },
            });
          });
        },
      });
    });
    ws.once('error', reject);
  });
}

describe('Swipe Live broadcasts (e2e)', () => {
  const tag = randomUUID().slice(0, 8);
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let jwt: JwtService;
  let baseWsUrl: string;
  let seq = 0;

  const server = () => app.getHttpServer();

  async function makeMember(role: Role = Role.CLIENT): Promise<Member> {
    seq += 1;
    const nickname = `lv_${tag}_${seq}`;
    const email = `e2e-live-${seq}-${tag}@neoqlick.test`;
    const user = await prisma.user.create({
      data: {
        email,
        name: `Live ${seq}`,
        username: nickname,
        passwordHash: 'test-hash',
        role,
        isActive: true,
        birthYear: 1994,
        gender: 'MAN',
        country: 'ES',
        adultConfirmedAt: new Date(),
      },
    });
    await prisma.swipeProfile.create({
      data: {
        userId: user.id,
        nickname,
        gender: 'MAN',
        country: 'ES',
        birthYear: 1994,
        seeking: ['MAN', 'WOMAN', 'NONBINARY'],
        ageMin: 18,
        ageMax: 99,
        termsVersion: SWIPE_TERMS_VERSION,
        termsAcceptedAt: new Date(),
        adultConfirmedAt: new Date(),
      },
    });
    const token = jwt.sign({ sub: user.id, email: user.email, role: user.role });
    return { id: user.id, email, nickname, auth: { Authorization: `Bearer ${token}` } };
  }

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(SOCIAL_READY)
      .useValue({ flash: true, now: true, live: true })
      .compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({ bufferLogs: true });
    configureApp(app);
    await app.listen(0, '127.0.0.1');
    const addr = app.getHttpServer().address() as AddressInfo;
    baseWsUrl = `ws://127.0.0.1:${addr.port}/v1/swipe/ws`;
    prisma = app.get(PrismaService);
    jwt = app.get(JwtService);
  });

  beforeEach(async () => {
    vi.restoreAllMocks();
    vi.spyOn(app.get(AppConfigService), 'socialLaunchOk', 'get').mockReturnValue([
      'flash',
      'now',
      'live',
    ]);
    await prisma.swipeSocialSwitch.upsert({
      where: { feature: 'LIVE' },
      create: { feature: 'LIVE', stage: 'EVERYONE' },
      update: { stage: 'EVERYONE' },
    });
    (app.get(SwipeSocialService) as unknown as { invalidate(): void }).invalidate();
  });

  afterAll(async () => {
    if (prisma) {
      const users = await prisma.user.findMany({
        where: { email: { endsWith: `${tag}@neoqlick.test` } },
        select: { id: true },
      });
      const ids = users.map((u) => u.id);
      if (ids.length > 0) {
        await prisma.swipeLiveStream.deleteMany({ where: { hostId: { in: ids } } });
        await prisma.swipeReport.deleteMany({ where: { reportedId: { in: ids } } });
        await prisma.swipeModerationNotice.deleteMany({ where: { userId: { in: ids } } });
        await prisma.user.deleteMany({ where: { id: { in: ids } } });
      }
    }
    await app?.close();
  });

  it('starts a Live stream, relays WebRTC signals/comments/reactions over /v1/swipe/ws, kicks viewer and ends cleanly', async () => {
    const host = await makeMember();
    const viewer = await makeMember();

    // Contact info in title is rejected.
    await request(server())
      .post('/v1/swipe/live')
      .set(host.auth)
      .send({
        title: 'Call me at +34 612 345 678',
        audience: 'DECK',
        consent: true,
        ackScreenshots: true,
      })
      .expect(400);

    // Start Live.
    const started = await request(server())
      .post('/v1/swipe/live')
      .set(host.auth)
      .send({
        title: 'Hanging out in Madrid',
        audience: 'DECK',
        consent: true,
        ackScreenshots: true,
      })
      .expect(201);
    const streamId = started.body.id as string;
    expect(started.body.mine).toBe(true);

    // Second concurrent Live returns 409 LIVE_ACTIVE.
    const dup = await request(server())
      .post('/v1/swipe/live')
      .set(host.auth)
      .send({
        title: 'Second stream',
        audience: 'DECK',
        consent: true,
        ackScreenshots: true,
      })
      .expect(409);
    expect(dup.body.code).toBe('LIVE_ACTIVE');

    // Viewer sees the stream in the list.
    const list = await request(server()).get('/v1/swipe/live').set(viewer.auth).expect(200);
    expect(list.body.items.some((item: { id: string }) => item.id === streamId)).toBe(true);

    // Issue single-use WS tickets.
    const hostTicket = await request(server())
      .post(`/v1/swipe/live/${streamId}/ticket`)
      .set(host.auth)
      .expect(200);
    expect(hostTicket.body.role).toBe('host');

    const viewerTicket = await request(server())
      .post(`/v1/swipe/live/${streamId}/ticket`)
      .set(viewer.auth)
      .expect(200);
    expect(viewerTicket.body.role).toBe('viewer');

    const hostWs = await openWs(baseWsUrl);
    const viewerWs = await openWs(baseWsUrl);
    try {
      hostWs.ws.send(JSON.stringify({ type: 'auth', ticket: hostTicket.body.ticket }));
      const hostReady = await hostWs.next((m) => m.type === 'ready');
      expect(hostReady.role).toBe('host');

      viewerWs.ws.send(JSON.stringify({ type: 'auth', ticket: viewerTicket.body.ticket }));
      const [viewerReady, joined] = await Promise.all([
        viewerWs.next((m) => m.type === 'ready'),
        hostWs.next((m) => m.type === 'viewer-joined'),
      ]);
      expect(viewerReady.role).toBe('viewer');
      const viewerConnId = joined.viewerId as string;

      // Host sends SDP offer -> viewer receives it.
      hostWs.ws.send(
        JSON.stringify({
          type: 'signal',
          to: viewerConnId,
          data: { sdp: { type: 'offer', sdp: 'v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\n' } },
        }),
      );
      const offerMsg = await viewerWs.next((m) => m.type === 'signal');
      expect((offerMsg.data as { sdp: { type: string } }).sdp.type).toBe('offer');

      // Viewer sends comment -> both receive it; contact info is blocked.
      viewerWs.ws.send(JSON.stringify({ type: 'comment', text: 'Hello live!' }));
      const commentMsg = await hostWs.next((m) => m.type === 'comment');
      expect(commentMsg.text).toBe('Hello live!');

      viewerWs.ws.send(JSON.stringify({ type: 'comment', text: 'Write me at test@example.com' }));
      const blockedErr = await viewerWs.next((m) => m.type === 'error');
      expect(blockedErr.code).toBe('CONTACT_BLOCKED');

      // Viewer sends reaction -> host receives it.
      viewerWs.ws.send(JSON.stringify({ type: 'react', kind: 'FIRE' }));
      const reactMsg = await hostWs.next((m) => m.type === 'react');
      expect(reactMsg.kind).toBe('FIRE');

      // Host kicks viewer.
      hostWs.ws.send(JSON.stringify({ type: 'kick', viewerId: viewerConnId }));
      const kicked = await viewerWs.next((m) => m.type === 'kicked');
      expect(kicked.type).toBe('kicked');

      // Kicked viewer cannot obtain a new ticket for the same stream.
      await request(server())
        .post(`/v1/swipe/live/${streamId}/ticket`)
        .set(viewer.auth)
        .expect(403);
    } finally {
      hostWs.ws.close();
      viewerWs.ws.close();
    }

    // Host can end even when LIVE switch is OFF (NEVER_OFF).
    await prisma.swipeSocialSwitch.update({ where: { feature: 'LIVE' }, data: { stage: 'OFF' } });
    (app.get(SwipeSocialService) as unknown as { invalidate(): void }).invalidate();
    await request(server()).post(`/v1/swipe/live/${streamId}/end`).set(host.auth).expect(204);

    const row = await prisma.swipeLiveStream.findUnique({ where: { id: streamId } });
    expect(row?.status).toBe('ENDED');
  });

  it('immediately ends stream on MINOR report with transcript snapshot and supports admin live moderation', async () => {
    const admin = await makeMember(Role.ADMIN);
    const host = await makeMember();
    const viewer = await makeMember();

    const started = await request(server())
      .post('/v1/swipe/live')
      .set(host.auth)
      .send({
        title: 'Admin review stream',
        audience: 'DECK',
        consent: true,
        ackScreenshots: true,
      })
      .expect(201);
    const streamId = started.body.id as string;

    // Admin sees stream, marks reviewed, and ends it.
    const adminList = await request(server())
      .get('/v1/admin/swipe/live')
      .set(admin.auth)
      .expect(200);
    expect(adminList.body.items.some((s: { id: string }) => s.id === streamId)).toBe(true);

    await request(server())
      .post(`/v1/admin/swipe/live/${streamId}/reviewed`)
      .set(admin.auth)
      .expect(204);
    await request(server())
      .post(`/v1/admin/swipe/live/${streamId}/end`)
      .set(admin.auth)
      .send({ reason: 'Rule breach' })
      .expect(204);

    const endedByAdmin = await prisma.swipeLiveStream.findUnique({ where: { id: streamId } });
    expect(endedByAdmin?.status).toBe('ENDED_BY_TEAM');

    // Host starts another Live and viewer reports MINOR -> immediately ended + LIVE_ENDED notice.
    const second = await request(server())
      .post('/v1/swipe/live')
      .set(host.auth)
      .send({
        title: 'Reported stream',
        audience: 'DECK',
        consent: true,
        ackScreenshots: true,
      })
      .expect(201);
    const secondId = second.body.id as string;

    await request(server())
      .post('/v1/swipe/reports')
      .set(viewer.auth)
      .send({ liveId: secondId, reason: 'MINOR', details: 'Suspected minor' })
      .expect(204);

    const endedByReport = await prisma.swipeLiveStream.findUnique({ where: { id: secondId } });
    expect(endedByReport?.status).toBe('ENDED_BY_TEAM');

    const reports = await request(server())
      .get('/v1/admin/swipe/reports?status=OPEN')
      .set(admin.auth)
      .expect(200);
    const liveReport = reports.body.items.find(
      (r: { about?: string; liveSnapshot?: { streamId?: string } }) =>
        r.about === 'LIVE' && r.liveSnapshot?.streamId === secondId,
    );
    expect(liveReport).toBeDefined();
    expect(liveReport.liveSnapshot.title).toBe('Reported stream');

    const notices = await prisma.swipeModerationNotice.findMany({
      where: { userId: host.id, kind: 'LIVE_ENDED' },
    });
    expect(notices.length).toBeGreaterThanOrEqual(2);
  });

  it('revokes pending tickets on stream end, limits viewers to one tab and blocks suspended tickets', async () => {
    const host = await makeMember();
    const viewer = await makeMember();
    const suspended = await makeMember();

    await prisma.adultSuspension.create({
      data: {
        userId: suspended.id,
        category: 'ILLEGAL',
        sourceApp: 'CRUISING',
        reason: 'Shared suspension test',
        until: new Date(Date.now() + 60 * 60 * 1000),
      },
    });

    const started = await request(server())
      .post('/v1/swipe/live')
      .set(host.auth)
      .send({
        title: 'Security checks live',
        audience: 'DECK',
        consent: true,
        ackScreenshots: true,
      })
      .expect(201);
    const streamId = started.body.id as string;

    // Shared 18+ suspension blocks ticket issuance.
    await request(server())
      .post(`/v1/swipe/live/${streamId}/ticket`)
      .set(suspended.auth)
      .expect(403);

    // Same viewer opening two tabs replaces the first tab and keeps viewerCount at 1.
    const t1 = await request(server())
      .post(`/v1/swipe/live/${streamId}/ticket`)
      .set(viewer.auth)
      .expect(200);
    const t2 = await request(server())
      .post(`/v1/swipe/live/${streamId}/ticket`)
      .set(viewer.auth)
      .expect(200);
    const t3 = await request(server())
      .post(`/v1/swipe/live/${streamId}/ticket`)
      .set(viewer.auth)
      .expect(200);

    const tab1 = await openWs(baseWsUrl);
    const tab2 = await openWs(baseWsUrl);
    let tab1CloseCode: number | null = null;
    const tab1Closed = new Promise<void>((resolve) => {
      tab1.ws.once('close', (code: number) => {
        tab1CloseCode = code;
        resolve();
      });
    });

    try {
      tab1.ws.send(JSON.stringify({ type: 'auth', ticket: t1.body.ticket }));
      const ready1 = await tab1.next((m) => m.type === 'ready');
      expect(ready1.viewerCount).toBe(1);

      tab2.ws.send(JSON.stringify({ type: 'auth', ticket: t2.body.ticket }));
      const [ready2] = await Promise.all([tab2.next((m) => m.type === 'ready'), tab1Closed]);
      expect(ready2.viewerCount).toBe(1);
      expect(tab1CloseCode).toBe(4009);
    } finally {
      tab1.ws.close();
      tab2.ws.close();
    }

    // Ending the stream revokes t3 so it cannot recreate a zombie room.
    await request(server()).post(`/v1/swipe/live/${streamId}/end`).set(host.auth).expect(204);

    const lateWs = await openWs(baseWsUrl);
    try {
      lateWs.ws.send(JSON.stringify({ type: 'auth', ticket: t3.body.ticket }));
      const err = await lateWs.next((m) => m.type === 'error');
      expect(err.code).toBe('INVALID_TICKET');
    } finally {
      lateWs.ws.close();
    }
  });
});

import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { JwtService } from '@nestjs/jwt';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/app.setup.js';
import { AppConfigService } from '../src/config/app-config.service.js';
import { Role } from '../src/generated/prisma/client.js';
import { MailService } from '../src/modules/mail/mail.service.js';
import { SWIPE_TERMS_VERSION } from '../src/modules/swipe/swipe.schemas.js';
import { LIVE_REVIEW_HOLDS_MS } from '../src/modules/swipe/swipe-live.rules.js';
import { SwipeLiveService } from '../src/modules/swipe/swipe-live.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

type Member = { id: string; email: string; nickname: string; auth: { Authorization: string } };

function openWs(
  url: string,
  origin = 'http://localhost:3000',
): Promise<{
  ws: WebSocket;
  next: (predicate?: (msg: Record<string, unknown>) => boolean) => Promise<Record<string, unknown>>;
}> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, { headers: { Origin: origin } });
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

async function eventually(check: () => Promise<boolean>, ms = 4_000): Promise<void> {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  expect(await check()).toBe(true);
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
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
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
      // An old page: any kind is one heart, with no name, after the window of a few hundred ms.
      const reactMsg = await hostWs.next((m) => m.type === 'react');
      expect(reactMsg).toMatchObject({ kind: 'HEART', from: '' });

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
    const reviewed = await request(server())
      .get('/v1/admin/swipe/live')
      .set(admin.auth)
      .expect(200);
    const line = reviewed.body.items.find((s: { id: string }) => s.id === streamId);
    expect(Date.parse(line.reviewHoldsUntil) - Date.parse(line.reviewedAt)).toBe(
      LIVE_REVIEW_HOLDS_MS,
    );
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

    // Only someone who was in the room can report it.
    await request(server())
      .post('/v1/swipe/reports')
      .set(viewer.auth)
      .send({ liveId: secondId, reason: 'MINOR', details: 'Suspected minor' })
      .expect(404);
    // A match of the host made during the Live: the end by a report writes the summary's tally too.
    const [matchA, matchB] = host.id < viewer.id ? [host.id, viewer.id] : [viewer.id, host.id];
    await prisma.swipeMatch.create({ data: { userAId: matchA, userBId: matchB } });
    await join(viewer, secondId);
    await request(server())
      .post('/v1/swipe/reports')
      .set(viewer.auth)
      .send({ liveId: secondId, reason: 'MINOR', details: 'Suspected minor' })
      .expect(204);

    const endedByReport = await prisma.swipeLiveStream.findUnique({ where: { id: secondId } });
    expect(endedByReport?.status).toBe('ENDED_BY_TEAM');
    expect(endedByReport?.newMatches).toBe(1);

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

    // A person holds one pending viewer ticket: asking again revokes the earlier one.
    const stale = await request(server())
      .post(`/v1/swipe/live/${streamId}/ticket`)
      .set(viewer.auth)
      .expect(200);
    const t1 = await request(server())
      .post(`/v1/swipe/live/${streamId}/ticket`)
      .set(viewer.auth)
      .expect(200);
    const staleWs = await openWs(baseWsUrl);
    try {
      staleWs.ws.send(JSON.stringify({ type: 'auth', ticket: stale.body.ticket }));
      expect((await staleWs.next((m) => m.type === 'error')).code).toBe('INVALID_TICKET');
    } finally {
      staleWs.ws.close();
    }

    // Same viewer opening two tabs replaces the first tab and keeps viewerCount at 1.
    const tab1 = await openWs(baseWsUrl);
    const tab2 = await openWs(baseWsUrl);
    let tab1CloseCode: number | null = null;
    const tab1Closed = new Promise<void>((resolve) => {
      tab1.ws.once('close', (code: number) => {
        tab1CloseCode = code;
        resolve();
      });
    });

    let t3: { body: { ticket: string } };
    try {
      tab1.ws.send(JSON.stringify({ type: 'auth', ticket: t1.body.ticket }));
      const ready1 = await tab1.next((m) => m.type === 'ready');
      expect(ready1.viewerCount).toBe(1);

      const t2 = await request(server())
        .post(`/v1/swipe/live/${streamId}/ticket`)
        .set(viewer.auth)
        .expect(200);
      tab2.ws.send(JSON.stringify({ type: 'auth', ticket: t2.body.ticket }));
      const [ready2] = await Promise.all([tab2.next((m) => m.type === 'ready'), tab1Closed]);
      expect(ready2.viewerCount).toBe(1);
      expect(tab1CloseCode).toBe(4009);
      t3 = await request(server())
        .post(`/v1/swipe/live/${streamId}/ticket`)
        .set(viewer.auth)
        .expect(200);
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

  // ---- Safety (review fixes) ---------------------------------------------------------------------

  const sockets: WebSocket[] = [];
  afterEach(() => {
    for (const ws of sockets.splice(0)) ws.close();
  });

  async function startLive(host: Member, audience: 'DECK' | 'MATCHES' = 'DECK'): Promise<string> {
    const res = await request(server())
      .post('/v1/swipe/live')
      .set(host.auth)
      .send({ title: `Safety ${seq}`, audience, consent: true, ackScreenshots: true })
      .expect(201);
    return res.body.id as string;
  }

  const tryStart = (host: Member) =>
    request(server())
      .post('/v1/swipe/live')
      .set(host.auth)
      .send({ title: 'Again', audience: 'DECK', consent: true, ackScreenshots: true });

  /** Opens the room as `member` (host or viewer) and waits for `ready`. */
  async function join(member: Member, streamId: string) {
    const ticket = await request(server())
      .post(`/v1/swipe/live/${streamId}/ticket`)
      .set(member.auth)
      .expect(200);
    const socket = await openWs(baseWsUrl);
    sockets.push(socket.ws);
    socket.ws.send(JSON.stringify({ type: 'auth', ticket: ticket.body.ticket }));
    const ready = await socket.next((m) => m.type === 'ready');
    return { ...socket, ready, ticket: ticket.body as Record<string, unknown> };
  }

  const report = (member: Member, liveId: string, reason: string) =>
    request(server()).post('/v1/swipe/reports').set(member.auth).send({ liveId, reason });

  const watchable = async (viewer: Member, id: string) => {
    const card = await request(server()).get(`/v1/swipe/live/${id}`).set(viewer.auth);
    const list = await request(server()).get('/v1/swipe/live').set(viewer.auth);
    const listed = list.body.items.some((item: { id: string }) => item.id === id);
    const ticket = await request(server()).post(`/v1/swipe/live/${id}/ticket`).set(viewer.auth);
    return [card.status, listed, ticket.status];
  };

  /** Other tests leave unredeemed tickets (30 s) that the global budget would count. */
  const clearTickets = () =>
    (app.get(SwipeLiveService) as unknown as { tickets: Map<string, unknown> }).tickets.clear();

  const statusOf = async (id: string) =>
    (await prisma.swipeLiveStream.findUnique({ where: { id } }))?.status;

  const makeMatch = async (a: Member, b: Member) => {
    const [userAId, userBId] = a.id < b.id ? [a.id, b.id] : [b.id, a.id];
    await prisma.swipeMatch.create({ data: { userAId, userBId } });
  };

  it('lets a host start again however many Lives they had today, one at a time', async () => {
    const host = await makeMember();
    // Rows, not requests: the route's 10 a minute (the only brake left) is not what is tested.
    await prisma.swipeLiveStream.createMany({
      data: Array.from({ length: 30 }, (_, index) => ({
        hostId: host.id,
        title: `Earlier ${index}`,
        audience: 'DECK' as const,
        status: 'ENDED' as const,
        startedAt: new Date(Date.now() - (index + 1) * 60_000),
        endedAt: new Date(Date.now() - (index + 1) * 60_000 + 30_000),
      })),
    });
    expect((await tryStart(host)).status).toBe(201);
    const second = await tryStart(host);
    expect([second.status, second.body.code]).toEqual([409, 'LIVE_ACTIVE']);
  });

  it('keeps a MATCHES Live and a blocked host hidden: 404 on list, card and ticket', async () => {
    const host = await makeMember();
    const stranger = await makeMember();
    const friend = await makeMember();
    const blocked = await makeMember();
    const id = await startLive(host, 'MATCHES');
    await makeMatch(host, friend);

    const list = await request(server()).get('/v1/swipe/live').set(stranger.auth).expect(200);
    expect(list.body.items.some((item: { id: string }) => item.id === id)).toBe(false);
    await request(server()).get(`/v1/swipe/live/${id}`).set(stranger.auth).expect(404);
    await request(server()).post(`/v1/swipe/live/${id}/ticket`).set(stranger.auth).expect(404);

    await request(server()).get(`/v1/swipe/live/${id}`).set(friend.auth).expect(200);
    await request(server()).post(`/v1/swipe/live/${id}/ticket`).set(friend.auth).expect(200);

    const deck = await startLive(await makeMember());
    await prisma.swipeBlock.create({ data: { blockerId: blocked.id, blockedId: host.id } });
    const other = await request(server()).get(`/v1/swipe/live/${deck}`).set(blocked.auth);
    expect(other.status).toBe(200);
    await request(server()).get(`/v1/swipe/live/${id}`).set(blocked.auth).expect(404);
    await request(server()).post(`/v1/swipe/live/${id}/ticket`).set(blocked.auth).expect(404);
  });

  it('hides a Live from a viewer when its host is suspended, as the list does', async () => {
    const host = await makeMember();
    const viewer = await makeMember();
    const id = await startLive(host);
    await prisma.swipeProfile.update({
      where: { userId: host.id },
      data: { suspendedAt: new Date(), suspendedUntil: new Date(Date.now() + 3_600_000) },
    });
    await request(server()).get(`/v1/swipe/live/${id}`).set(viewer.auth).expect(404);
    await request(server()).post(`/v1/swipe/live/${id}/ticket`).set(viewer.auth).expect(404);
    expect(await statusOf(id)).toBe('LIVE');
  });

  it('refuses a bad or missing Origin and a replayed ticket', async () => {
    const host = await makeMember();
    const id = await startLive(host);

    const refused = (headers: Record<string, string>) =>
      new Promise<number>((resolve, reject) => {
        const ws = new WebSocket(baseWsUrl, { headers });
        ws.once('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0));
        ws.once('open', () => reject(new Error('opened')));
        ws.once('error', () => undefined);
      });
    expect(await refused({ Origin: 'https://evil.example' })).toBe(403);
    const { appHostUrl, siteUrl } = app.get(AppConfigService);
    expect(await refused({ Origin: siteUrl.replace('://', '://apps.') })).toBe(403);
    // The app host opens it, as Swipe's own host does.
    const fromAppHost = await openWs(baseWsUrl, appHostUrl);
    sockets.push(fromAppHost.ws);
    vi.spyOn(app.get(AppConfigService), 'isProduction', 'get').mockReturnValue(true);
    expect(await refused({})).toBe(403);
    vi.restoreAllMocks();

    const ticket = await request(server())
      .post(`/v1/swipe/live/${id}/ticket`)
      .set(host.auth)
      .expect(200);
    const first = await openWs(baseWsUrl);
    sockets.push(first.ws);
    first.ws.send(JSON.stringify({ type: 'auth', ticket: ticket.body.ticket }));
    await first.next((m) => m.type === 'ready');
    const replay = await openWs(baseWsUrl);
    sockets.push(replay.ws);
    replay.ws.send(JSON.stringify({ type: 'auth', ticket: ticket.body.ticket }));
    expect((await replay.next((m) => m.type === 'error')).code).toBe('INVALID_TICKET');
  });

  it('answers the host-end route 404 for anyone else and for no Live, 204 for the host twice', async () => {
    const host = await makeMember();
    const other = await makeMember();
    const id = await startLive(host);
    await request(server()).post(`/v1/swipe/live/${id}/end`).set(other.auth).expect(404);
    await request(server()).post(`/v1/swipe/live/${randomUUID()}/end`).set(host.auth).expect(404);
    expect(await statusOf(id)).toBe('LIVE');
    await request(server()).post(`/v1/swipe/live/${id}/end`).set(host.auth).expect(204);
    await request(server()).post(`/v1/swipe/live/${id}/end`).set(host.auth).expect(204);
    expect(await statusOf(id)).toBe('ENDED');
  });

  it('ends the Live of a host suspended in Swipe only, and one deactivated, and drops a suspended viewer', async () => {
    const admin = await makeMember(Role.ADMIN);
    const host = await makeMember();
    const host2 = await makeMember();
    const viewer = await makeMember();
    const id = await startLive(host);
    const id2 = await startLive(host2);
    const hostRoom = await join(host, id);
    const viewerRoom = await join(viewer, id);

    await request(server())
      .post(`/v1/admin/swipe/users/${viewer.id}/suspend`)
      .set(admin.auth)
      .send({ reason: 'Rules', duration: '24h', category: 'SPAM' })
      .expect(204);
    const dropped = await viewerRoom.next((m) => m.type === 'ended');
    expect(dropped.reason).toBe('standing');
    expect(await statusOf(id)).toBe('LIVE');

    await request(server())
      .post(`/v1/admin/swipe/users/${host.id}/suspend`)
      .set(admin.auth)
      .send({ reason: 'Rules', duration: '24h', category: 'SPAM' })
      .expect(204);
    await eventually(async () => (await statusOf(id)) === 'ENDED_BY_TEAM');
    expect((await hostRoom.next((m) => m.type === 'ended')).reason).toBe('suspended');

    await request(server())
      .patch(`/v1/admin/users/${host2.id}`)
      .set(admin.auth)
      .send({ isActive: false })
      .expect(200);
    await eventually(async () => (await statusOf(id2)) === 'ENDED_BY_TEAM');
  });

  it('closes a room whose Live is not on air, in the sweep, and refuses to rebuild it', async () => {
    const host = await makeMember();
    const id = await startLive(host);
    const room = await join(host, id);
    await prisma.swipeLiveStream.update({ where: { id }, data: { status: 'ENDED' } });
    await app.get(SwipeLiveService).sweep();
    expect((await room.next((m) => m.type === 'ended')).reason).toBe('ended');
  });

  it('answers the relay policy, the production TURN requirement and the capacity budget', async () => {
    const host = await makeMember();
    const v1 = await makeMember();
    const v2 = await makeMember();
    const id = await startLive(host);
    const config = app.get(AppConfigService);

    const plain = await request(server())
      .post(`/v1/swipe/live/${id}/ticket`)
      .set(v1.auth)
      .expect(200);
    expect(plain.body.iceTransportPolicy).toBe('all');

    vi.spyOn(config, 'turn', 'get').mockReturnValue({
      urls: ['stun:t.example:3478', 'turn:t.example:3478'],
      secret: 'secret',
      userKey: 'test-key',
    });
    const relay = await request(server())
      .post(`/v1/swipe/live/${id}/ticket`)
      .set(v1.auth)
      .expect(200);
    expect(relay.body.iceTransportPolicy).toBe('relay');
    expect(relay.body.iceServers).toHaveLength(1);
    expect(relay.body.iceServers[0].credential).toBeTruthy();

    vi.spyOn(config, 'liveRelayViewerBudget', 'get').mockReturnValue(1);
    const full = await request(server()).post(`/v1/swipe/live/${id}/ticket`).set(v2.auth);
    expect([full.status, full.body.code]).toEqual([503, 'LIVE_CAPACITY']);
    expect(full.body.detail).toBe('Live is busy, try again in a moment');
    vi.restoreAllMocks();

    vi.spyOn(config, 'isProduction', 'get').mockReturnValue(true);
    const noTurn = await request(server()).post(`/v1/swipe/live/${id}/ticket`).set(v2.auth);
    expect([noTurn.status, noTurn.body.code]).toEqual([503, 'LIVE_UNAVAILABLE']);
    expect(noTurn.body.detail).toBe('Live is not available right now');
    const start = await request(server())
      .post('/v1/swipe/live')
      .set((await makeMember()).auth)
      .send({ title: 'No relay', audience: 'DECK', consent: true, ackScreenshots: true });
    expect([start.status, start.body.code]).toEqual([503, 'LIVE_UNAVAILABLE']);
  });

  it('holds one pending viewer ticket per person, so one account cannot use many budget slots', async () => {
    const host = await makeMember();
    const v1 = await makeMember();
    const v2 = await makeMember();
    const id = await startLive(host);
    const config = app.get(AppConfigService);
    clearTickets();
    vi.spyOn(config, 'liveRelayViewerBudget', 'get').mockReturnValue(2);

    for (let i = 0; i < 20; i += 1) {
      await request(server()).post(`/v1/swipe/live/${id}/ticket`).set(v1.auth).expect(200);
    }
    await request(server()).post(`/v1/swipe/live/${id}/ticket`).set(v2.auth).expect(200);
    const third = await request(server())
      .post(`/v1/swipe/live/${id}/ticket`)
      .set((await makeMember()).auth);
    expect([third.status, third.body.code]).toEqual([503, 'LIVE_CAPACITY']);
  });

  it('does not count a connected viewer twice when they ask for a ticket again', async () => {
    const host = await makeMember();
    const viewer = await makeMember();
    const id = await startLive(host);
    await join(viewer, id);
    clearTickets();
    vi.spyOn(app.get(AppConfigService), 'liveRelayViewerBudget', 'get').mockReturnValue(1);
    await request(server()).post(`/v1/swipe/live/${id}/ticket`).set(viewer.auth).expect(200);
    const other = await request(server())
      .post(`/v1/swipe/live/${id}/ticket`)
      .set((await makeMember()).auth);
    expect([other.status, other.body.code]).toEqual([503, 'LIVE_CAPACITY']);
  });

  describe('a MINOR report about a Live keeps it on air unless it ended it', () => {
    it("keeps a kicked viewer's review-only MINOR report from hiding or ending the Live", async () => {
      const host = await makeMember();
      const kicked = await makeMember();
      const watcher = await makeMember();
      const id = await startLive(host);
      const hostRoom = await join(host, id);
      const kickedRoom = await join(kicked, id);
      const joined = await hostRoom.next(
        (m) => m.type === 'viewer-joined' && m.nickname === kicked.nickname,
      );
      hostRoom.ws.send(JSON.stringify({ type: 'kick', viewerId: joined.viewerId }));
      await kickedRoom.next((m) => m.type === 'kicked');
      await report(kicked, id, 'MINOR').expect(204);
      expect(
        await prisma.swipeReport.count({ where: { reportedId: host.id, status: 'OPEN' } }),
      ).toBe(1);

      expect(await watchable(watcher, id)).toEqual([200, true, 200]);
      await app.get(SwipeLiveService).sweep();
      expect(await statusOf(id)).toBe('LIVE');
      expect(
        await app.get(SwipeLiveService).admit({
          streamId: id,
          hostId: host.id,
          userId: host.id,
          role: 'host',
          nickname: 'h',
          verified: false,
          expiresAt: 0,
        }),
      ).toBe('ok');
    });

    it('keeps a Live the team already reviewed on air after a review-only MINOR report', async () => {
      const host = await makeMember();
      const viewer = await makeMember();
      const watcher = await makeMember();
      const id = await startLive(host);
      await join(host, id);
      await join(viewer, id);
      await prisma.swipeLiveStream.update({ where: { id }, data: { reviewedAt: new Date() } });
      await report(viewer, id, 'MINOR').expect(204);

      expect(await watchable(watcher, id)).toEqual([200, true, 200]);
      await app.get(SwipeLiveService).sweep();
      expect(await statusOf(id)).toBe('LIVE');
    });

    it('ends it at once when the review is older than an hour', async () => {
      const host = await makeMember();
      const viewer = await makeMember();
      const id = await startLive(host);
      await join(host, id);
      await join(viewer, id);
      const reviewedAt = new Date(Date.now() - LIVE_REVIEW_HOLDS_MS);
      await prisma.swipeLiveStream.update({ where: { id }, data: { reviewedAt } });
      await report(viewer, id, 'MINOR').expect(204);
      expect(await statusOf(id)).not.toBe('LIVE');
    });

    it('still hides the Live for an open MINOR report from another source', async () => {
      const host = await makeMember();
      const reporter = await makeMember();
      const watcher = await makeMember();
      const id = await startLive(host);
      await join(host, id);
      await prisma.swipeReport.create({
        data: { reporterId: reporter.id, reportedId: host.id, about: 'OTHER', reason: 'MINOR' },
      });
      expect(await watchable(watcher, id)).toEqual([404, false, 404]);
      await app.get(SwipeLiveService).sweep();
      expect(await statusOf(id)).toBe('ENDED_BY_TEAM');
    });

    it('still refuses to start a Live with any open MINOR report, a Live one included', async () => {
      const host = await makeMember();
      const reporter = await makeMember();
      await prisma.swipeReport.create({
        data: { reporterId: reporter.id, reportedId: host.id, about: 'LIVE', reason: 'MINOR' },
      });
      const start = await request(server())
        .post('/v1/swipe/live')
        .set(host.auth)
        .send({ title: 'Again', audience: 'DECK', consent: true, ackScreenshots: true });
      expect(start.status).toBe(403);
    });
  });

  describe('reporting a Live', () => {
    it('is 404 for the host, a Live that is gone, someone who never joined', async () => {
      const host = await makeMember();
      const outsider = await makeMember();
      const id = await startLive(host);
      await report(host, id, 'OTHER').expect(404);
      await report(outsider, randomUUID(), 'OTHER').expect(404);
      await report(outsider, id, 'MINOR').expect(404);
      expect(await statusOf(id)).toBe('LIVE');
      expect(await prisma.swipeReport.count({ where: { reportedId: host.id } })).toBe(0);
    });

    it('is accepted for review only when attendance is unknown (before this boot) and visible', async () => {
      const host = await makeMember();
      const viewer = await makeMember();
      const stranger = await makeMember();
      const old = await prisma.swipeLiveStream.create({
        data: {
          hostId: host.id,
          title: 'Before the boot',
          audience: 'MATCHES',
          startedAt: new Date(Date.now() - 3_600_000),
        },
      });
      await makeMatch(host, viewer);
      await report(stranger, old.id, 'MINOR').expect(404);
      await report(viewer, old.id, 'MINOR').expect(204);
      expect(await statusOf(old.id)).toBe('LIVE');
      expect(await prisma.swipeReport.count({ where: { reportedId: host.id } })).toBe(1);
    });

    it('ends the Live at once for an attendee, MINOR always and the rest by the rules', async () => {
      const host = await makeMember();
      const id = await startLive(host);
      await join(host, id);

      const other = await makeMember();
      await join(other, id);
      await report(other, id, 'OTHER').expect(204);
      expect(await statusOf(id)).toBe('LIVE');

      // NON_CONSENSUAL after a report on this Live was dismissed for the same reporter: review only.
      const again = await makeMember();
      await join(again, id);
      await prisma.swipeReport.create({
        data: {
          reporterId: again.id,
          reportedId: host.id,
          about: 'LIVE',
          reason: 'NON_CONSENSUAL',
          status: 'DISMISSED',
          liveSnapshot: { streamId: id },
        },
      });
      await report(again, id, 'NON_CONSENSUAL').expect(204);
      expect(await statusOf(id)).toBe('LIVE');

      // Reviewed by the team: even MINOR waits for the team.
      await prisma.swipeLiveStream.update({ where: { id }, data: { reviewedAt: new Date() } });
      const late = await makeMember();
      const fresh = await makeMember();
      await join(late, id);
      await join(fresh, id);
      await report(late, id, 'MINOR').expect(204);
      expect(await statusOf(id)).toBe('LIVE');
      await prisma.swipeLiveStream.update({ where: { id }, data: { reviewedAt: null } });

      // A clean MINOR report from an attendee ends it with a notice.
      await report(fresh, id, 'MINOR').expect(204);
      expect(await statusOf(id)).toBe('ENDED_BY_TEAM');
      expect(
        await prisma.swipeModerationNotice.count({
          where: { userId: host.id, kind: 'LIVE_ENDED' },
        }),
      ).toBe(1);
    });

    it('does not end a Live at once for NON_CONSENSUAL from someone whose report about another Live of this host was dismissed', async () => {
      const host = await makeMember();
      const reporter = await makeMember();
      const clean = await makeMember();
      const earlier = await prisma.swipeLiveStream.create({
        data: { hostId: host.id, title: 'Earlier', status: 'ENDED', endedAt: new Date() },
      });
      await prisma.swipeReport.create({
        data: {
          reporterId: reporter.id,
          reportedId: host.id,
          about: 'LIVE',
          reason: 'OTHER',
          status: 'DISMISSED',
          liveSnapshot: { streamId: earlier.id },
        },
      });
      const id = await startLive(host);
      await join(host, id);
      await join(reporter, id);
      await join(clean, id);
      await report(reporter, id, 'NON_CONSENSUAL').expect(204);
      expect(await statusOf(id)).toBe('LIVE');
      await report(clean, id, 'NON_CONSENSUAL').expect(204);
      expect(await statusOf(id)).toBe('ENDED_BY_TEAM');
    });

    it('keeps the host from starting again after a NON_CONSENSUAL end until the team decides, without a time limit', async () => {
      const admin = await makeMember(Role.ADMIN);
      for (const decision of ['dismiss', 'action'] as const) {
        const host = await makeMember();
        const viewer = await makeMember();
        const id = await startLive(host);
        await join(host, id);
        await join(viewer, id);
        await report(viewer, id, 'NON_CONSENSUAL').expect(204);
        expect(await statusOf(id)).toBe('ENDED_BY_TEAM');

        const refused = await tryStart(host);
        expect([refused.status, refused.body.detail]).toEqual([403, 'Publishing is not available']);
        // Two days later it still holds: unlike a MINOR report, it does not lift by itself.
        const held = await prisma.swipeReport.findFirstOrThrow({ where: { reportedId: host.id } });
        expect(held.liveSnapshot).toMatchObject({ streamId: id, endedLive: true });
        await prisma.swipeReport.update({
          where: { id: held.id },
          data: { createdAt: new Date(Date.now() - 48 * 3_600_000) },
        });
        expect((await tryStart(host)).status).toBe(403);
        // Only starting a Live: the host still sees the others'.
        await request(server()).get('/v1/swipe/live').set(host.auth).expect(200);

        await request(server())
          .post(`/v1/admin/swipe/reports/${held.id}/${decision}`)
          .set(admin.auth)
          .send({})
          .expect(204);
        expect((await tryStart(host)).status).toBe(201);
      }
    });

    it('does not keep the host from starting for a NON_CONSENSUAL report that ended nothing', async () => {
      const host = await makeMember();
      const viewer = await makeMember();
      const id = await startLive(host);
      await join(host, id);
      await join(viewer, id);
      await prisma.swipeLiveStream.update({ where: { id }, data: { reviewedAt: new Date() } });
      await report(viewer, id, 'NON_CONSENSUAL').expect(204);
      expect(await statusOf(id)).toBe('LIVE');
      const open = await prisma.swipeReport.findFirstOrThrow({ where: { reportedId: host.id } });
      expect(open.liveSnapshot).toMatchObject({ endedLive: false });
      await request(server()).post(`/v1/swipe/live/${id}/end`).set(host.auth).expect(204);
      expect((await tryStart(host)).status).toBe(201);
    });

    it('emails the team at once about a Live, saying whether it is still on air', async () => {
      const host = await makeMember();
      const viewers = await Promise.all([makeMember(), makeMember(), makeMember(), makeMember()]);
      const id = await startLive(host);
      await join(host, id);
      for (const viewer of viewers) await join(viewer, id);
      const send = vi.spyOn(app.get(MailService), 'send').mockResolvedValue(undefined);
      const team = app.get(AppConfigService).teamNotifyTo;
      const alerts = () => send.mock.calls.map(([mail]) => mail).filter((mail) => mail.to === team);

      await report(viewers[0]!, id, 'SPAM').expect(204);
      expect(alerts()).toHaveLength(0);
      await report(viewers[1]!, id, 'ILLEGAL').expect(204);
      expect(await statusOf(id)).toBe('LIVE');
      expect(alerts()).toHaveLength(1);
      expect(alerts()[0]!.text).toContain('still on air');
      expect(alerts()[0]!.text).toContain('://admin.localhost:3000/es/swipe?tab=lives');
      await report(viewers[2]!, id, 'MINOR').expect(204);
      expect(alerts()[1]!.text).toContain('ended automatically');
      await report(viewers[3]!, id, 'NON_CONSENSUAL').expect(204);
      expect(alerts()[2]!.text).toContain('already over');
      for (const mail of alerts()) expect(mail.text).not.toMatch(/photo/i);
    });

    it('never ends at once for an attendee who was kicked or blocked, and accepts it for review', async () => {
      const host = await makeMember();
      const kicked = await makeMember();
      const blocked = await makeMember();
      const id = await startLive(host);
      const hostRoom = await join(host, id);
      const kickedRoom = await join(kicked, id);
      await join(blocked, id);
      const joined = await hostRoom.next(
        (m) => m.type === 'viewer-joined' && m.nickname === kicked.nickname,
      );
      hostRoom.ws.send(JSON.stringify({ type: 'kick', viewerId: joined.viewerId }));
      await kickedRoom.next((m) => m.type === 'kicked');
      await report(kicked, id, 'MINOR').expect(204);
      expect(await statusOf(id)).toBe('LIVE');

      await prisma.swipeBlock.create({ data: { blockerId: host.id, blockedId: blocked.id } });
      await report(blocked, id, 'MINOR').expect(204);
      expect(await statusOf(id)).toBe('LIVE');
      expect(
        await prisma.swipeReport.count({ where: { reportedId: host.id, status: 'OPEN' } }),
      ).toBe(2);
    });

    it('accepts an attendee after the Live ended for 30 minutes, then 404', async () => {
      const host = await makeMember();
      const viewer = await makeMember();
      const id = await startLive(host);
      await join(host, id);
      await join(viewer, id);
      await request(server()).post(`/v1/swipe/live/${id}/end`).set(host.auth).expect(204);
      await report(viewer, id, 'OTHER').expect(204);
      await prisma.swipeLiveStream.update({
        where: { id },
        data: { endedAt: new Date(Date.now() - 31 * 60_000) },
      });
      await report(viewer, id, 'OTHER').expect(404);
      expect(await prisma.swipeReport.count({ where: { reportedId: host.id } })).toBe(1);
    });
  });

  it('keeps a deleted host open serious Live reports as a LIVE held case', async () => {
    const admin = await makeMember(Role.ADMIN);
    const host = await makeMember();
    const reporter = await makeMember();
    const id = await startLive(host);
    await join(reporter, id);
    await report(reporter, id, 'OTHER').expect(204);
    await prisma.swipeReport.create({
      data: {
        reporterId: reporter.id,
        reportedId: host.id,
        about: 'LIVE',
        reason: 'ILLEGAL',
        liveSnapshot: {
          streamId: id,
          title: 'Held',
          transcript: [{ from: 'a', text: 'b', at: 'c' }],
        },
      },
    });
    await request(server()).delete(`/v1/admin/users/${host.id}`).set(admin.auth).expect(204);
    const held = await prisma.swipeHeldCase.findMany({ where: { kind: 'LIVE' } });
    const mine = held.filter((row) => JSON.stringify(row.reports).includes('"Held"'));
    expect(mine).toHaveLength(1);
    expect(mine[0]!.category).toBe('ILLEGAL');
    await prisma.swipeHeldCase.deleteMany({ where: { id: { in: mine.map((row) => row.id) } } });
  });

  it('exports the Live broadcasts the person hosted', async () => {
    const host = await makeMember();
    const id = await startLive(host);
    const res = await request(server()).get('/v1/auth/me/export').set(host.auth).expect(200);
    expect(res.body.swipe.liveStreams).toEqual([
      expect.objectContaining({ id, title: expect.any(String), status: 'LIVE', audience: 'DECK' }),
    ]);
  });
});

import { createHash, randomUUID } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { JwtService } from '@nestjs/jwt';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { AccessToken } from 'livekit-server-sdk';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/app.setup.js';
import { LIVEKIT_ROOMS } from '../src/common/sfu/sfu.providers.js';
import { AppConfigService } from '../src/config/app-config.service.js';
import { AdultEvents } from '../src/modules/adult/adult-events.js';
import { AdultCallsCleanupService } from '../src/modules/calls/calls-cleanup.service.js';
import { roomOf } from '../src/modules/calls/calls-media.service.js';
import { CallsRepository } from '../src/modules/calls/calls.repository.js';
import { CallsService } from '../src/modules/calls/calls.service.js';
import { SWIPE_TERMS_VERSION } from '../src/modules/swipe/swipe.schemas.js';
import { VIDEOCHAT_TERMS_VERSION } from '../src/modules/videochat/videochat.schemas.js';
import { NotificationPushService } from '../src/modules/notifications/notification-push.service.js';
import { AdultSafetyService } from '../src/modules/adult/adult-safety.service.js';
import { CallsStreams } from '../src/modules/calls/calls-streams.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

/**
 * The video calls against a real database with a fake room API: eligibility, what a caller is never
 * told, the state machine and its races, blocks and standing, the media, the log and the privacy
 * of it, the notifications, and the report from a call. The rules themselves are unit-tested in
 * calls.rules.spec.ts.
 */

// The environment is validated when the application module is imported, so it is set before.
const { KEY, SECRET } = await vi.hoisted(async () => {
  const webpush = (await import('web-push')).default;
  const vapid = webpush.generateVAPIDKeys();
  process.env.VAPID_PUBLIC_KEY = vapid.publicKey;
  process.env.VAPID_PRIVATE_KEY = vapid.privateKey;
  const values = { KEY: 'e2e-calls-key', SECRET: 'e2e-calls-secret-e2e-calls-secret-0123' };
  process.env.LIVEKIT_URL = 'http://livekit.test:7880';
  process.env.LIVEKIT_PUBLIC_URL = 'wss://rtc.test';
  process.env.LIVEKIT_API_KEY = values.KEY;
  process.env.LIVEKIT_API_SECRET = values.SECRET;
  process.env.SFU_IDENTITY_KEY = 'e2e-calls-identity-key-e2e-calls-identity-key';
  // 10 units: Videochat's share (80%) holds one call (6 units) and not two.
  process.env.SFU_BUDGET_UNITS = '10';
  return values;
});

type Member = {
  id: string;
  nickname: string;
  auth: { Authorization: string; 'X-Forwarded-For': string };
};

const SECOND = 1000;
const afterRing = () => new Date(Date.now() + 31 * SECOND);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const hh = (n: number) => `${String((n + 24) % 24).padStart(2, '0')}:00`;

const ordered = (a: Member, b: Member): [Member, Member] => (a.id < b.id ? [a, b] : [b, a]);

function claims(jwtText: string) {
  return JSON.parse(Buffer.from(jwtText.split('.')[1]!, 'base64url').toString()) as {
    sub: string;
    exp: number;
    nbf: number;
    video: Record<string, unknown>;
  };
}

describe('video calls (e2e)', () => {
  const tag = randomUUID().slice(0, 8);
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let jwt: JwtService;
  let calls: CallsService;
  let events: AdultEvents;
  let cruisingTerms: string;
  let seq = 0;
  let ip = 10;

  const rooms = {
    createRoom: vi.fn(),
    deleteRoom: vi.fn(),
    removeParticipant: vi.fn(),
    listRooms: vi.fn(),
    listParticipants: vi.fn(),
  };
  const server = () => app.getHttpServer();
  const pushed: Array<{
    endpoint: string;
    payload: Record<string, string>;
    options: { TTL?: number; urgency?: string };
  }> = [];

  async function member(over: { admin?: boolean; callsOn?: boolean } = {}): Promise<Member> {
    seq += 1;
    ip += 1;
    const nickname = `c${seq}_${tag}`;
    const user = await prisma.user.create({
      data: {
        email: `e2e-calls-${seq}-${tag}@neoqlick.test`,
        name: `Calls ${seq}`,
        username: nickname,
        passwordHash: 'x',
        role: over.admin ? 'ADMIN' : 'CLIENT',
        birthYear: 1990,
        gender: 'MAN',
        country: 'ES',
        adultConfirmedAt: new Date(),
      },
    });
    const now = new Date();
    await prisma.swipeProfile.create({
      data: {
        userId: user.id,
        nickname,
        gender: 'MAN',
        country: 'ES',
        birthYear: 1990,
        seeking: ['MAN', 'WOMAN', 'NONBINARY'],
        ageMin: 18,
        ageMax: 99,
        termsVersion: SWIPE_TERMS_VERSION,
        termsAcceptedAt: now,
        adultConfirmedAt: now,
        callsOn: over.callsOn ?? true,
      },
    });
    await prisma.cruisingProfile.create({
      data: {
        userId: user.id,
        birthYear: 1990,
        termsVersion: cruisingTerms,
        acceptedAt: now,
        nickname,
        callsOn: over.callsOn ?? true,
      },
    });
    await prisma.videochatProfile.create({
      data: {
        userId: user.id,
        adultConfirmedAt: now,
        termsVersion: VIDEOCHAT_TERMS_VERSION,
        termsAcceptedAt: now,
        nickname,
      },
    });
    const token = jwt.sign({ sub: user.id, email: user.email, role: user.role });
    return {
      id: user.id,
      nickname,
      auth: {
        Authorization: `Bearer ${token}`,
        'X-Forwarded-For': `10.9.${seq % 250}.${ip % 250}`,
      },
    };
  }

  /** A Swipe match where both have written (or not). */
  async function swipeTie(a: Member, b: Member, written: 'both' | 'one' | 'none' = 'both') {
    const [x, y] = ordered(a, b);
    const match = await prisma.swipeMatch.create({ data: { userAId: x.id, userBId: y.id } });
    if (written !== 'none') {
      await prisma.swipeMessage.create({ data: { matchId: match.id, senderId: a.id, text: 'hi' } });
    }
    if (written === 'both') {
      await prisma.swipeMessage.create({
        data: { matchId: match.id, senderId: b.id, text: 'hey' },
      });
    }
    return match.id;
  }

  async function cruisingTie(a: Member, b: Member) {
    const [x, y] = ordered(a, b);
    const conversation = await prisma.cruisingConversation.create({
      data: { userAId: x.id, userBId: y.id, starterId: a.id },
    });
    await prisma.cruisingMessage.createMany({
      data: [
        { conversationId: conversation.id, senderId: a.id, text: 'hi' },
        { conversationId: conversation.id, senderId: b.id, text: 'hey' },
      ],
    });
    return conversation.id;
  }

  const post = (who: Member, path: string, body?: Record<string, unknown>) =>
    request(server())
      .post(`/v1${path}`)
      .set(who.auth)
      .send(body ?? {});
  const get = (who: Member, path: string) => request(server()).get(`/v1${path}`).set(who.auth);

  const startSwipe = (caller: Member, matchId: string) =>
    post(caller, '/calls', { app: 'SWIPE', matchId });

  /** A started call, its row and the pair, for the tests that need an accepted or ringing one. */
  async function ringing(
    over: { calleeCallsOn?: boolean; prepare?: (a: Member, b: Member) => Promise<void> } = {},
  ) {
    const a = await member();
    const b = await member({ callsOn: over.calleeCallsOn ?? true });
    const matchId = await swipeTie(a, b);
    await over.prepare?.(a, b);
    const res = await startSwipe(a, matchId).expect(201);
    return { a, b, matchId, id: res.body.id as string, body: res.body as Record<string, unknown> };
  }

  async function active() {
    const t = await ringing();
    await post(t.b, `/calls/${t.id}/accept`).expect(204);
    return t;
  }

  const row = (id: string) => prisma.adultCall.findUniqueOrThrow({ where: { id } });
  const seats = (id: string) => prisma.sfuSeat.findMany({ where: { room: roomOf(id) } });
  const removedFrom = () =>
    rooms.removeParticipant.mock.calls.map((call) => `${String(call[0])}:${String(call[1])}`);

  /** Opens the event stream of an app and keeps what it sends. */
  function open(who: Member, path = '/v1/calls/events?app=SWIPE') {
    return new Promise<{
      status: number;
      headers: http.IncomingHttpHeaders;
      text: () => string;
      ended: () => boolean;
      close: () => void;
    }>((resolve) => {
      const port = (server().address() as AddressInfo).port;
      let received = '';
      let finished = false;
      const req = http.get({ host: '127.0.0.1', port, path, headers: who.auth }, (res) => {
        res.on('data', (chunk: Buffer) => (received += String(chunk)));
        res.on('end', () => (finished = true));
        resolve({
          status: res.statusCode ?? 0,
          headers: res.headers,
          text: () => received,
          ended: () => finished,
          close: () => req.destroy(),
        });
      });
    });
  }

  const cruisingCall = async () => {
    const a = await member();
    const b = await member();
    const conversationId = await cruisingTie(a, b);
    const started = await post(a, '/calls', { app: 'CRUISING', conversationId }).expect(201);
    return { a, b, conversationId, id: started.body.id as string };
  };

  const subscribe = (who: Member, appName: string) =>
    request(server())
      .put(`/v1/notifications/push/${appName}`)
      .set(who.auth)
      .send({
        endpoint: `https://push.example.test/${randomUUID()}/${appName}`,
        keys: { p256dh: 'p256dh-key', auth: 'auth-key' },
        locale: 'es',
        timeZone: 'UTC',
      })
      .expect(204);

  /** A webhook signed like LiveKit signs it. */
  async function webhook(event: Record<string, unknown>) {
    const body = JSON.stringify(event);
    const at = new AccessToken(KEY, SECRET);
    at.sha256 = createHash('sha256').update(body).digest('base64');
    return request(server())
      .post('/v1/internal/livekit/webhook')
      .set('Content-Type', 'application/webhook+json')
      .set('Authorization', await at.toJwt())
      .send(body);
  }
  const sfuEvent = (kind: string, room: string, identity?: string) => ({
    event: kind,
    id: `EV_${tag}_${(seq += 1)}`,
    createdAt: String(Math.floor(Date.now() / 1000)),
    room: { sid: 'RM_1', name: room, creationTime: String(Math.floor(Date.now() / 1000)) },
    ...(identity ? { participant: { identity } } : {}),
  });

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(LIVEKIT_ROOMS)
      .useValue(rooms)
      .compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({ bufferLogs: true });
    configureApp(app);
    await app.listen(0, '127.0.0.1');
    prisma = app.get(PrismaService);
    jwt = app.get(JwtService);
    calls = app.get(CallsService);
    events = app.get(AdultEvents);
    cruisingTerms = app.get(AppConfigService).cruisingTermsVersion;
    vi.spyOn(app.get(NotificationPushService), 'send').mockImplementation(
      (target, payload, options) => {
        pushed.push({
          endpoint: target.endpoint,
          payload: JSON.parse(payload) as Record<string, string>,
          options: options as { TTL?: number; urgency?: string },
        });
        return Promise.resolve({});
      },
    );
  });

  beforeEach(async () => {
    pushed.length = 0;
    for (const fn of Object.values(rooms)) fn.mockReset();
    rooms.createRoom.mockResolvedValue({ sid: 'RM_1', creationTime: 1_000n });
    rooms.deleteRoom.mockResolvedValue(undefined);
    rooms.removeParticipant.mockResolvedValue(undefined);
    rooms.listRooms.mockResolvedValue([]);
    rooms.listParticipants.mockResolvedValue([]);
    // The budget is global: the calls of the tests before this one must not hold seats, nor take
    // them again in a sweep, as a running call does.
    await prisma.adultCall.updateMany({
      where: { state: 'ACTIVE' },
      data: { state: 'ENDED', endReason: 'HANGUP', endedBy: 'CALLER', endedAt: new Date() },
    });
    await prisma.sfuSeat.deleteMany({ where: { room: { startsWith: 'ac_' } } });
  });

  afterAll(async () => {
    if (prisma) {
      await calls?.flush();
      const users = await prisma.user.findMany({
        where: { email: { endsWith: `${tag}@neoqlick.test` } },
        select: { id: true },
      });
      const ids = users.map((user) => user.id);
      await prisma.swipeReport.deleteMany({ where: { reportedId: { in: ids } } });
      await prisma.cruisingReport.deleteMany({ where: { reportedId: { in: ids } } });
      await prisma.sfuSeat.deleteMany({ where: { room: { startsWith: 'ac_' } } });
      await prisma.user.deleteMany({ where: { id: { in: ids } } });
      await prisma.sfuRevocation.deleteMany({ where: { room: { startsWith: 'ac_' } } });
    }
    await app?.close();
  });

  // ---- Who may call whom ------------------------------------------------------------------------

  describe('eligibility', () => {
    it('starts a call from a Swipe match and from a Cruising conversation', async () => {
      const a = await member();
      const b = await member();
      const matchId = await swipeTie(a, b);
      const swipe = await startSwipe(a, matchId).expect(201);
      expect(swipe.body).toMatchObject({ state: 'RINGING' });
      expect(Date.parse(swipe.body.ringExpiresAt as string)).toBeGreaterThan(Date.now());
      await post(a, `/calls/${swipe.body.id}/cancel`).expect(204);

      const conversationId = await cruisingTie(a, b);
      const cruising = await post(a, '/calls', { app: 'CRUISING', conversationId }).expect(201);
      expect((await row(cruising.body.id as string)).app).toBe('CRUISING');
    });

    it('is a 409 CALL_NOT_AVAILABLE until both have written, and a 404 for a tie that is not theirs', async () => {
      const a = await member();
      const b = await member();
      const c = await member();
      const one = await swipeTie(a, b, 'one');
      const res = await startSwipe(a, one).expect(409);
      expect(res.body.code).toBe('CALL_NOT_AVAILABLE');
      await startSwipe(b, one).expect(409);
      // Somebody else's match is a 404, as is one that does not exist.
      await startSwipe(c, one).expect(404);
      await startSwipe(a, randomUUID()).expect(404);
      await post(a, '/calls', { app: 'SWIPE', matchId: 'not-a-uuid' }).expect(400);
      await post(a, '/calls', { app: 'SWIPE', matchId: one, conversationId: randomUUID() }).expect(
        400,
      );
    });

    it('is a 404 for a blocked pair, in either direction, and writes no row', async () => {
      const a = await member();
      const b = await member();
      const matchId = await swipeTie(a, b);
      await prisma.swipeBlock.create({ data: { blockerId: b.id, blockedId: a.id } });
      await startSwipe(a, matchId).expect(404);
      await startSwipe(b, matchId).expect(404);
      expect(await prisma.adultCall.count({ where: { callerId: { in: [a.id, b.id] } } })).toBe(0);
    });

    it('answers with the app gate: old rules, not entered, suspended', async () => {
      const a = await member();
      const b = await member();
      const matchId = await swipeTie(a, b);
      await prisma.swipeProfile.update({ where: { userId: a.id }, data: { termsVersion: 'old' } });
      const old = await startSwipe(a, matchId).expect(409);
      expect(old.body.detail).toBe('Confirm your age and accept the rules first');
      await prisma.swipeProfile.update({
        where: { userId: a.id },
        data: { termsVersion: SWIPE_TERMS_VERSION, suspendedAt: new Date() },
      });
      await startSwipe(a, matchId).expect(403);
      await prisma.swipeProfile.update({ where: { userId: a.id }, data: { suspendedAt: null } });
      await prisma.cruisingProfile.update({
        where: { userId: a.id },
        data: { termsVersion: 'old' },
      });
      const conversationId = await cruisingTie(a, b);
      const cruising = await post(a, '/calls', { app: 'CRUISING', conversationId }).expect(403);
      expect(cruising.body.detail).toBe('Confirm your age and accept the rules first');
    });

    it('allows one call at a time, and three to the same person in an hour', async () => {
      const a = await member();
      const b = await member();
      const matchId = await swipeTie(a, b);
      const first = await startSwipe(a, matchId).expect(201);
      const busy = await startSwipe(a, matchId).expect(409);
      expect(busy.body.code).toBe('CALL_IN_PROGRESS');
      await post(a, `/calls/${first.body.id}/cancel`).expect(204);
      for (let i = 0; i < 2; i += 1) {
        const next = await startSwipe(a, matchId).expect(201);
        await post(a, `/calls/${next.body.id}/cancel`).expect(204);
      }
      await startSwipe(a, matchId).expect(429);
    });

    it('counts the calls that never rang too, so the wait does not tell that calls are off', async () => {
      const t = await ringing({ calleeCallsOn: false });
      await post(t.a, `/calls/${t.id}/cancel`).expect(204);
      for (let i = 0; i < 2; i += 1) {
        const next = await startSwipe(t.a, t.matchId).expect(201);
        await post(t.a, `/calls/${next.body.id}/cancel`).expect(204);
      }
      await calls.flush();
      expect(
        await prisma.adultCall.count({ where: { calleeId: t.b.id, endReason: 'NOT_RUNG' } }),
      ).toBe(3);
      await startSwipe(t.a, t.matchId).expect(429);
    });
  });

  // ---- What a caller is never told ----------------------------------------------------------------

  describe('reasons not told', () => {
    it('answers a call that rings, one that is not rung and one that is declined the same, to the caller', async () => {
      const shapes: unknown[] = [];
      for (const kind of ['rung', 'off', 'declined'] as const) {
        const t = await ringing({ calleeCallsOn: kind !== 'off' });
        if (kind === 'declined') await post(t.b, `/calls/${t.id}/decline`).expect(204);
        await calls.flush();
        const current = await get(t.a, '/calls/current?app=SWIPE').expect(200);
        // The same keys, the same state, and the ring ends at the same moment after the start.
        const ring =
          Date.parse(current.body.call.ringExpiresAt as string) -
          (await row(t.id)).createdAt.getTime();
        shapes.push({
          start: Object.keys(t.body).toSorted(),
          startState: t.body.state,
          current: { ...current.body.call, id: 'x', tieId: 'x', name: 'x', ringExpiresAt: ring },
        });
      }
      expect(shapes[1]).toEqual(shapes[0]);
      expect(shapes[2]).toEqual(shapes[0]);
      expect(shapes[0]).toMatchObject({
        startState: 'RINGING',
        current: { state: 'RINGING', role: 'CALLER' },
      });
    });

    it('closes the caller screen only when the ring is over, whatever the true end, and shows NO_ANSWER in the export', async () => {
      const rung = await ringing();
      const off = await ringing({ calleeCallsOn: false });
      const declined = await ringing();
      await post(declined.b, `/calls/${declined.id}/decline`).expect(204);
      const after = new Date(Date.now() + 31 * SECOND);
      for (const t of [rung, off, declined]) await calls.onRingTimer(t.id, after);
      await calls.flush();
      expect((await row(rung.id)).endReason).toBe('MISSED');
      expect((await row(off.id)).endReason).toBe('NOT_RUNG');
      expect((await row(declined.id)).endReason).toBe('DECLINED');
      for (const t of [rung, off, declined]) {
        const exported = await get(t.a, '/auth/me/export').expect(200);
        const mine = (exported.body.calls as Array<Record<string, unknown>>).filter(
          (call) => call.role === 'CALLER',
        );
        expect(mine).toHaveLength(1);
        expect(mine[0]).toMatchObject({ endReason: 'NO_ANSWER', app: 'SWIPE' });
      }
      // The callee never saw the call that was not rung: it is not in their export.
      expect((await get(off.b, '/auth/me/export').expect(200)).body.calls).toEqual([]);
      expect((await get(declined.b, '/auth/me/export').expect(200)).body.calls[0].endReason).toBe(
        'DECLINED',
      );
    });

    it('gives the callee of a call that was not rung nothing: no entry, no event, and a 404 on its id', async () => {
      const t = await ringing({ calleeCallsOn: false });
      await calls.flush();
      expect(
        await prisma.notification.count({ where: { userId: t.b.id, kind: 'INCOMING_CALL' } }),
      ).toBe(0);
      expect((await get(t.b, '/calls/current?app=SWIPE').expect(200)).body.call).toBeNull();
      await post(t.b, `/calls/${t.id}/accept`).expect(404);
      await post(t.b, `/calls/${t.id}/decline`).expect(404);
      await post(t.b, `/calls/${t.id}/token`).expect(404);
      // The caller's own cancel closes their screen at once.
      await post(t.a, `/calls/${t.id}/cancel`).expect(204);
      expect((await get(t.a, '/calls/current?app=SWIPE').expect(200)).body.call).toBeNull();
    });

    it('is a 404 for anyone who is not a party, and never leaks a token', async () => {
      const t = await active();
      const stranger = await member();
      const statuses: number[] = [];
      for (const path of ['accept', 'decline', 'cancel', 'end', 'token', 'block']) {
        statuses.push((await post(stranger, `/calls/${t.id}/${path}`)).status);
      }
      statuses.push((await post(stranger, `/calls/${t.id}/report`, { reason: 'SPAM' })).status);
      statuses.push((await post(stranger, `/calls/${randomUUID()}/end`)).status);
      expect(statuses).toEqual(Array(8).fill(404));
      await post(stranger, '/calls/not-a-uuid/end').expect(400);
      expect((await row(t.id)).state).toBe('ACTIVE');
    });
  });

  // ---- The state machine ----------------------------------------------------------------------------

  describe('the state machine', () => {
    it('rings the callee with a notification that holds only ids, and the accept opens the room and two seats', async () => {
      const t = await ringing();
      await calls.flush();
      const entry = await prisma.notification.findFirstOrThrow({
        where: { userId: t.b.id, kind: 'INCOMING_CALL' },
      });
      expect(entry.data).toEqual({ callId: t.id, tieId: t.matchId });
      expect(entry.actorId).toBe(t.a.id);
      expect(JSON.stringify(entry.data)).not.toMatch(/token|name/i);
      const current = await get(t.b, '/calls/current?app=SWIPE').expect(200);
      expect(current.body.call).toMatchObject({ id: t.id, role: 'CALLEE', state: 'RINGING' });
      expect(current.body.call.name).toBe(t.a.nickname);

      await post(t.b, `/calls/${t.id}/accept`).expect(204);
      await calls.flush();
      expect((await row(t.id)).state).toBe('ACTIVE');
      expect(rooms.createRoom).toHaveBeenCalledWith(
        expect.objectContaining({ name: roomOf(t.id), maxParticipants: 2 }),
      );
      const held = await seats(t.id);
      expect(held).toHaveLength(2);
      expect(held.every((seat) => seat.kind === 'CALL' && seat.units === 3)).toBe(true);
      // The incoming entry goes once it is answered.
      expect(
        await prisma.notification.count({ where: { userId: t.b.id, kind: 'INCOMING_CALL' } }),
      ).toBe(0);
    });

    it('lets only the callee accept and decline, only the caller cancel, and either hang up', async () => {
      const t = await ringing();
      await post(t.a, `/calls/${t.id}/accept`).expect(404);
      await post(t.a, `/calls/${t.id}/decline`).expect(404);
      await post(t.b, `/calls/${t.id}/cancel`).expect(404);
      await post(t.b, `/calls/${t.id}/accept`).expect(204);
      const again = await post(t.b, `/calls/${t.id}/accept`);
      expect([204, 409]).toContain(again.status);
      await post(t.a, `/calls/${t.id}/end`).expect(204);
      const done = await row(t.id);
      expect(done).toMatchObject({ state: 'ENDED', endReason: 'HANGUP', endedBy: 'CALLER' });
      await calls.flush();
      expect(rooms.deleteRoom).toHaveBeenCalledWith(roomOf(t.id));
      expect((await seats(t.id)).every((seat) => seat.releasedAt !== null)).toBe(true);
      // Late actions meet a call that ended.
      const late = await post(t.b, `/calls/${t.id}/end`).expect(409);
      expect(late.body.code).toBe('CALL_ENDED');
      await post(t.b, `/calls/${t.id}/accept`).expect(409);
    });

    it('a decline reaches only the callee: the caller keeps ringing until the ring is over or they cancel', async () => {
      const t = await ringing();
      await post(t.b, `/calls/${t.id}/decline`).expect(204);
      await calls.flush();
      expect((await row(t.id)).endReason).toBe('DECLINED');
      expect((await get(t.a, '/calls/current?app=SWIPE').expect(200)).body.call?.state).toBe(
        'RINGING',
      );
      expect((await get(t.b, '/calls/current?app=SWIPE').expect(200)).body.call).toBeNull();
      await post(t.a, `/calls/${t.id}/cancel`).expect(204);
      expect((await get(t.a, '/calls/current?app=SWIPE').expect(200)).body.call).toBeNull();
      // They may call again once it is closed, though not to a busy callee's detriment.
      await startSwipe(t.a, t.matchId).expect(201);
    });

    it('ends a ring that was not answered MISSED, writes the missed entry once, and refuses an accept after it', async () => {
      const t = await ringing();
      const after = new Date(Date.now() + 31 * SECOND);
      await calls.onRingTimer(t.id, after);
      await calls.onRingTimer(t.id, after);
      await calls.flush();
      expect((await row(t.id)).endReason).toBe('MISSED');
      expect(
        await prisma.notification.count({ where: { userId: t.b.id, kind: 'MISSED_CALL' } }),
      ).toBe(1);
      expect(
        await prisma.notification.count({ where: { userId: t.b.id, kind: 'INCOMING_CALL' } }),
      ).toBe(0);
      await expect(calls.accept(t.b.id, t.id, after)).rejects.toMatchObject({
        status: 409,
        response: { code: 'CALL_ENDED' },
      });
      expect((await row(t.id)).state).toBe('ENDED');
    });

    it('answers a second accept on a running call 409', async () => {
      const t = await active();
      const res = await post(t.b, `/calls/${t.id}/accept`).expect(409);
      expect(res.body.code).toBe('CALL_ENDED');
      expect((await row(t.id)).state).toBe('ACTIVE');
    });

    it('lets exactly one of two accepts and a cancel at the same time win, and answers the rest 409', async () => {
      for (let round = 0; round < 4; round += 1) {
        const t = await ringing();
        const results = await Promise.all([
          post(t.b, `/calls/${t.id}/accept`),
          post(t.b, `/calls/${t.id}/accept`),
          post(t.a, `/calls/${t.id}/cancel`),
        ]);
        await calls.flush();
        expect(results.map((res) => res.status).toSorted()).toEqual([204, 409, 409]);
        const final = await row(t.id);
        const held = (await seats(t.id)).filter((seat) => seat.releasedAt === null);
        expect(held).toHaveLength(final.state === 'ACTIVE' ? 2 : 0);
        // A room made for the accept that lost does not outlive it.
        expect(rooms.deleteRoom.mock.calls.some(([name]) => name === roomOf(t.id))).toBe(
          final.state !== 'ACTIVE',
        );
        // Give the budget back for the next round (a won accept holds 6 of the 10 units).
        if (final.state === 'ACTIVE') await post(t.a, `/calls/${t.id}/end`).expect(204);
        await calls.flush();
        rooms.createRoom.mockClear();
        rooms.deleteRoom.mockClear();
      }
    });

    it('ends a call whose room is lost, on the sweep after a minute', async () => {
      const lost = await active();
      rooms.listRooms.mockResolvedValue([]);
      const t0 = new Date(Date.now() + 60 * SECOND);
      await calls.sweep(t0);
      expect((await row(lost.id)).state).toBe('ACTIVE');
      await calls.sweep(new Date(t0.getTime() + 61 * SECOND));
      await calls.flush();
      expect((await row(lost.id)).endReason).toBe('FAILED');
    });

    it('ends FAILED when fewer than two joined 30 seconds after the accept', async () => {
      const t = await active();
      rooms.listParticipants.mockResolvedValue([{ identity: 'someone' }]);
      await calls.onConnectTimer(t.id, new Date(Date.now() + 31 * SECOND));
      await calls.flush();
      expect((await row(t.id)).endReason).toBe('FAILED');
    });
  });

  // ---- Capacity and the media -------------------------------------------------------------------------

  describe('media', () => {
    it('fails the accept with CALL_CAPACITY when two seats do not fit, writing no seat and ending the call FAILED', async () => {
      const first = await active();
      const second = await ringing();
      const res = await post(second.b, `/calls/${second.id}/accept`).expect(503);
      expect(res.body.code).toBe('CALL_CAPACITY');
      expect(await seats(second.id)).toHaveLength(0);
      expect(await seats(first.id)).toHaveLength(2);
      expect((await row(second.id)).endReason).toBe('FAILED');
      // The room made before the transaction for the second is deleted; the first one's stays.
      const deleted = rooms.deleteRoom.mock.calls.map(([name]) => name);
      expect(deleted).toContain(roomOf(second.id));
      expect(deleted).not.toContain(roomOf(first.id));
      // The caller of a call that failed to start is told so (both were told live).
      const exported = await get(second.a, '/auth/me/export').expect(200);
      expect(exported.body.calls[0].endReason).toBe('FAILED');
    });

    it('fails the accept with CALL_UNAVAILABLE and gives the seats back when the SFU cannot make the room', async () => {
      const t = await ringing();
      rooms.createRoom.mockRejectedValue(new Error('livekit down'));
      const res = await post(t.b, `/calls/${t.id}/accept`).expect(503);
      expect(res.body.code).toBe('CALL_UNAVAILABLE');
      expect((await seats(t.id)).every((seat) => seat.releasedAt !== null)).toBe(true);
      expect((await row(t.id)).endReason).toBe('FAILED');
    });

    it('issues a 120 second token only to a party of an active call, for its room only, without a recording grant', async () => {
      const t = await ringing();
      // Not before the accept.
      await post(t.b, `/calls/${t.id}/token`).expect(409);
      await post(t.b, `/calls/${t.id}/accept`).expect(204);
      const mine = await post(t.a, `/calls/${t.id}/token`).expect(200);
      const theirs = await post(t.b, `/calls/${t.id}/token`).expect(200);
      expect(mine.body).toMatchObject({ expiresIn: 120, media: { url: 'wss://rtc.test' } });
      const a = claims(mine.body.media.token as string);
      const b = claims(theirs.body.media.token as string);
      expect(a.exp - a.nbf).toBeLessThanOrEqual(121);
      expect(a.video).toMatchObject({ room: roomOf(t.id), roomJoin: true });
      expect(a.video.roomRecord).toBeFalsy();
      expect(a.video.roomAdmin).toBeFalsy();
      expect(a.video.roomCreate).toBeFalsy();
      // An opaque identity per person and room, never the account id or the name.
      expect(a.sub).toMatch(/^p_/);
      expect(a.sub).not.toBe(b.sub);
      expect(JSON.stringify(a)).not.toContain(t.a.id);
      expect(JSON.stringify(a)).not.toContain(t.a.nickname);
      // Asking again keeps the identity (a rejoin) and the seat.
      expect(
        claims((await post(t.a, `/calls/${t.id}/token`).expect(200)).body.media.token).sub,
      ).toBe(a.sub);
      expect(await seats(t.id)).toHaveLength(2);
    });

    it('removes a join of an identity the API did not issue, and confirms the right ones', async () => {
      const t = await active();
      const mine = claims(
        (await post(t.a, `/calls/${t.id}/token`).expect(200)).body.media.token,
      ).sub;
      await webhook(sfuEvent('participant_joined', roomOf(t.id), 'p_stranger')).then((res) =>
        expect(res.status).toBe(204),
      );
      expect(removedFrom()).toContain(`${roomOf(t.id)}:p_stranger`);
      rooms.removeParticipant.mockClear();
      await webhook(sfuEvent('participant_joined', roomOf(t.id), mine)).then((res) =>
        expect(res.status).toBe(204),
      );
      expect(rooms.removeParticipant).not.toHaveBeenCalled();
      expect((await seats(t.id)).find((seat) => seat.identity === mine)?.joinedAt).not.toBeNull();
    });

    it('ends the call DROPPED when someone leaves and does not come back, and not when they do', async () => {
      const t = await active();
      const me = claims((await post(t.a, `/calls/${t.id}/token`).expect(200)).body.media.token).sub;
      rooms.listParticipants.mockResolvedValue([{ identity: me }]);
      await calls.onDropTimer(t.id, me);
      expect((await row(t.id)).state).toBe('ACTIVE');
      rooms.listParticipants.mockResolvedValue([]);
      await calls.onDropTimer(t.id, me);
      await calls.flush();
      expect((await row(t.id)).endReason).toBe('DROPPED');
    });
  });

  // ---- Blocks and standing ----------------------------------------------------------------------------------

  describe('blocks and standing', () => {
    it('ends an active call at a block, removes both people and revokes their identities', async () => {
      const t = await active();
      const mine = claims(
        (await post(t.a, `/calls/${t.id}/token`).expect(200)).body.media.token,
      ).sub;
      await post(t.b, `/calls/${t.id}/block`).expect(204);
      await sleep(300);
      await calls.flush();
      const done = await row(t.id);
      expect(done.endReason).toBe('BLOCKED');
      expect(rooms.deleteRoom).toHaveBeenCalledWith(roomOf(t.id));
      expect(removedFrom()).toContain(`${roomOf(t.id)}:${mine}`);
      expect(await prisma.sfuRevocation.count({ where: { room: roomOf(t.id) } })).toBe(2);
      // Neither person is given a token again, and neither is told why.
      for (const who of [t.a, t.b]) {
        const res = await post(who, `/calls/${t.id}/token`);
        expect([404, 409]).toContain(res.status);
      }
      // The pair's log stays its 30 days: the call is still there.
      expect(await prisma.adultCall.count({ where: { id: t.id } })).toBe(1);
    });

    it('ends a ringing call at the callee block silently for the caller, as a decline is', async () => {
      const t = await ringing();
      const caller = await open(t.a);
      const callee = await open(t.b);
      await sleep(150);
      await post(t.b, `/calls/${t.id}/block`).expect(204);
      await sleep(300);
      await calls.flush();
      expect((await row(t.id)).endReason).toBe('BLOCKED');
      // The callee's own pages stop at once; the caller is told nothing and still sees the ring.
      expect(callee.text()).toContain('event: call.ended');
      expect(caller.text()).not.toContain('call.ended');
      const view = (await get(t.a, '/calls/current?app=SWIPE').expect(200)).body.call;
      expect(view).toMatchObject({ id: t.id, state: 'RINGING' });
      expect((await get(t.b, '/calls/current?app=SWIPE').expect(200)).body.call).toBeNull();
      // The ring runs out for the caller as a missed one, and the export says no answer.
      await calls.onRingTimer(t.id, new Date(Date.now() + 31 * SECOND));
      await sleep(300);
      expect(caller.text()).toContain('"reason":"missed"');
      expect(caller.text()).not.toMatch(/block/i);
      const exported = await get(t.a, '/auth/me/export').expect(200);
      expect(exported.body.calls[0]).toMatchObject({ endReason: 'NO_ANSWER' });
      caller.close();
      callee.close();
    });

    it('ends a ringing call at the caller block for both screens, the callee told it was cancelled', async () => {
      const t = await ringing();
      const caller = await open(t.a);
      const callee = await open(t.b);
      await sleep(150);
      await post(t.a, `/calls/${t.id}/block`).expect(204);
      await sleep(300);
      await calls.flush();
      expect(caller.text()).toContain('"reason":"ended"');
      expect(callee.text()).toContain('"reason":"cancelled"');
      expect((await get(t.a, '/calls/current?app=SWIPE').expect(200)).body.call).toBeNull();
      expect((await get(t.b, '/calls/current?app=SWIPE').expect(200)).body.call).toBeNull();
      expect(
        await prisma.notification.count({ where: { userId: t.b.id, kind: 'INCOMING_CALL' } }),
      ).toBe(0);
      caller.close();
      callee.close();
    });

    it('treats a block during a call that was never rung by who made it', async () => {
      const calleeBlocks = await ringing({ calleeCallsOn: false });
      await post(calleeBlocks.b, `/calls/${calleeBlocks.id}/block`).expect(404);
      await prisma.swipeBlock.create({
        data: { blockerId: calleeBlocks.b.id, blockedId: calleeBlocks.a.id },
      });
      await calls.onBlocked({ a: calleeBlocks.b.id, b: calleeBlocks.a.id, sourceApp: 'SWIPE' });
      await calls.flush();
      // Still ringing for the caller, as a never-rung call does.
      expect(
        (await get(calleeBlocks.a, '/calls/current?app=SWIPE').expect(200)).body.call,
      ).toMatchObject({ id: calleeBlocks.id, state: 'RINGING' });

      const callerBlocks = await ringing({ calleeCallsOn: false });
      await post(callerBlocks.a, `/calls/${callerBlocks.id}/block`).expect(204);
      await sleep(300);
      await calls.flush();
      expect(
        (await get(callerBlocks.a, '/calls/current?app=SWIPE').expect(200)).body.call,
      ).toBeNull();
    });

    it('a call and a block at the same instant never leave an active call between two blocked people', async () => {
      for (let round = 0; round < 6; round += 1) {
        const t = await ringing();
        const results = await Promise.allSettled([
          post(t.b, `/calls/${t.id}/accept`),
          post(t.a, `/calls/${t.id}/block`),
        ]);
        expect(results.every((result) => result.status === 'fulfilled')).toBe(true);
        await sleep(250);
        await calls.flush();
        const final = await row(t.id);
        const blocked = await prisma.swipeBlock.count({
          where: { OR: [{ blockerId: t.a.id, blockedId: t.b.id }] },
        });
        expect(blocked).toBe(1);
        expect(final.state).toBe('ENDED');
        expect(['BLOCKED', 'CANCELLED', 'MISSED', 'FAILED']).toContain(final.endReason);
        expect((await seats(t.id)).every((seat) => seat.releasedAt !== null)).toBe(true);
      }
    });

    it('ends the calls of a person who is suspended, closes their streams, and tells nobody why', async () => {
      const admin = await member({ admin: true });
      const t = await active();
      await post(admin, `/admin/adult/users/${t.b.id}/suspension`, {
        category: 'MINOR',
        sourceApp: 'SWIPE',
        reason: 'test',
        duration: 'permanent',
      }).expect(204);
      await sleep(300);
      await calls.flush();
      expect((await row(t.id)).endReason).toBe('SUSPENDED');
      expect(rooms.deleteRoom).toHaveBeenCalledWith(roomOf(t.id));
      expect(await prisma.sfuRevocation.count({ where: { room: roomOf(t.id) } })).toBe(2);
      // What the other person's page sees of it is a generic end, in their export.
      const exported = await get(t.a, '/auth/me/export').expect(200);
      expect(exported.body.calls[0].endReason).toBe('ENDED');
    });

    it('lets a callee who is suspended during the ring look like a decline to the caller', async () => {
      const admin = await member({ admin: true });
      const t = await ringing();
      const hidden = await ringing({ calleeCallsOn: false });
      const caller = await open(t.a);
      const hiddenCaller = await open(hidden.a);
      await sleep(150);
      for (const suspended of [t.b, hidden.b]) {
        await post(admin, `/admin/adult/users/${suspended.id}/suspension`, {
          category: 'MINOR',
          sourceApp: 'SWIPE',
          reason: 'test',
          duration: 'permanent',
        }).expect(204);
      }
      await sleep(300);
      await calls.flush();
      expect((await row(t.id)).endReason).toBe('SUSPENDED');
      for (const [stream, who] of [
        [caller, t],
        [hiddenCaller, hidden],
      ] as const) {
        expect(stream.text()).not.toContain('call.ended');
        expect((await get(who.a, '/calls/current?app=SWIPE').expect(200)).body.call).toMatchObject({
          id: who.id,
          state: 'RINGING',
        });
      }
      const after = new Date(Date.now() + 31 * SECOND);
      await calls.onRingTimer(t.id, after);
      await calls.onRingTimer(hidden.id, after);
      await sleep(300);
      for (const stream of [caller, hiddenCaller]) {
        expect(stream.text()).toContain('"reason":"missed"');
        expect(stream.text()).not.toMatch(/suspend/i);
        stream.close();
      }
    });

    it('ends the ring of a caller who is suspended for both screens, the callee told it was cancelled', async () => {
      const admin = await member({ admin: true });
      const t = await ringing();
      const caller = await open(t.a);
      const callee = await open(t.b);
      await sleep(150);
      await post(admin, `/admin/adult/users/${t.a.id}/suspension`, {
        category: 'MINOR',
        sourceApp: 'SWIPE',
        reason: 'test',
        duration: 'permanent',
      }).expect(204);
      await sleep(300);
      expect(callee.text()).toContain('"reason":"cancelled"');
      expect((await get(t.b, '/calls/current?app=SWIPE').expect(200)).body.call).toBeNull();
      caller.close();
      callee.close();
    });

    it('closes the streams of a person whose standing ends, on its own', async () => {
      const a = await member();
      const handle = await new Promise<{ close: () => void; chunks: string[] }>((resolve) => {
        const port = (server().address() as AddressInfo).port;
        const chunks: string[] = [];
        const req = http.get(
          { host: '127.0.0.1', port, path: '/v1/calls/events?app=SWIPE', headers: a.auth },
          (res) => {
            res.on('data', (chunk: Buffer) => chunks.push(String(chunk)));
            res.on('end', () => chunks.push('END'));
            resolve({ close: () => req.destroy(), chunks });
          },
        );
      });
      await sleep(200);
      events.standing.next({ userId: a.id, scope: 'ALL', cause: 'SUSPENDED' });
      await sleep(200);
      expect(handle.chunks.join('')).toContain('event: call.snapshot');
      expect(handle.chunks).toContain('END');
      handle.close();
    });
  });

  // ---- The stream -----------------------------------------------------------------------------------------------

  describe('the event stream', () => {
    it('sends a snapshot, then the ring to the callee and the accept to the caller, with the right headers', async () => {
      const a = await member();
      const b = await member();
      const matchId = await swipeTie(a, b);
      const caller = await open(a);
      const callee = await open(b);
      expect(callee.status).toBe(200);
      expect(callee.headers['content-type']).toContain('text/event-stream');
      expect(callee.headers['cache-control']).toBe('private, no-store, no-transform');
      expect(callee.headers['x-accel-buffering']).toBe('no');
      await sleep(150);
      expect(callee.text()).toContain('event: call.snapshot');
      expect(callee.text()).toContain('"call":null');

      const started = await startSwipe(a, matchId).expect(201);
      await sleep(300);
      expect(callee.text()).toContain('event: call.ringing');
      expect(callee.text()).toContain(started.body.id as string);
      expect(callee.text()).toContain(a.nickname);
      expect(caller.text()).toContain('event: call.state');
      expect(caller.text()).not.toContain('call.ringing');
      expect(callee.text()).not.toMatch(/token/i);

      await post(b, `/calls/${started.body.id}/accept`).expect(204);
      await sleep(300);
      expect(caller.text()).toContain('event: call.accepted');
      caller.close();
      callee.close();
    });

    it('tells the caller of a declined call nothing until the ring is over', async () => {
      const t = await ringing();
      const caller = await open(t.a);
      await sleep(150);
      await post(t.b, `/calls/${t.id}/decline`).expect(204);
      await sleep(300);
      expect(caller.text()).not.toContain('call.ended');
      await calls.onRingTimer(t.id, new Date(Date.now() + 31 * SECOND));
      await sleep(300);
      expect(caller.text()).toContain('event: call.ended');
      expect(caller.text()).toContain('"reason":"missed"');
      expect(caller.text()).not.toMatch(/declin|not-rung|blocked/i);
      caller.close();
    });

    it('gives the slot back when the client leaves while the snapshot is read', async () => {
      const a = await member();
      const hub = app.get(CallsStreams);
      type Internals = { viewOf: (...args: unknown[]) => Promise<unknown> };
      const internals = calls as unknown as Internals;
      const original = internals.viewOf.bind(calls);
      const spy = vi.spyOn(internals, 'viewOf').mockImplementation(async (...args) => {
        await sleep(400);
        return original(...args);
      });
      try {
        const port = (server().address() as AddressInfo).port;
        const req = http.get({
          host: '127.0.0.1',
          port,
          path: '/v1/calls/events?app=SWIPE',
          headers: a.auth,
        });
        req.on('error', () => undefined);
        await sleep(150);
        req.destroy();
        await sleep(800);
      } finally {
        spy.mockRestore();
      }
      expect(hub.count(a.id)).toBe(0);
      // Five more still open: nothing was left taken.
      const five: Array<{ close: () => void }> = [];
      for (let i = 0; i < 5; i += 1) five.push(await open(a));
      expect(hub.count(a.id)).toBe(5);
      for (const stream of five) stream.close();
    });

    it('allows five streams per account and refuses the sixth with a 429', async () => {
      const a = await member();
      const open5: Array<{ close: () => void }> = [];
      for (let i = 0; i < 5; i += 1) open5.push(await open(a));
      const sixth = await open(a);
      expect(sixth.status).toBe(429);
      for (const stream of open5) stream.close();
    });

    it('closes the streams of a session that was revoked, on the keepalive tick', async () => {
      const a = await member();
      const family = randomUUID();
      const session = await prisma.session.create({
        data: {
          userId: a.id,
          tokenHash: randomUUID(),
          familyId: family,
          expiresAt: new Date(Date.now() + 3600_000),
        },
      });
      const token = jwt.sign({ sub: a.id, email: 'x@neoqlick.test', role: 'CLIENT', sid: family });
      const port = (server().address() as AddressInfo).port;
      const chunks: string[] = [];
      const req = http.get(
        {
          host: '127.0.0.1',
          port,
          path: '/v1/calls/events?app=SWIPE',
          headers: { Authorization: `Bearer ${token}`, 'X-Forwarded-For': '10.8.0.1' },
        },
        (res) => {
          res.on('data', (chunk: Buffer) => chunks.push(String(chunk)));
          res.on('end', () => chunks.push('END'));
        },
      );
      await sleep(250);
      expect(chunks.join('')).toContain('call.snapshot');
      await prisma.session.update({ where: { id: session.id }, data: { revokedAt: new Date() } });
      await calls.tickStreams();
      await sleep(150);
      expect(chunks).toContain('END');
      req.destroy();
    });
  });

  // ---- The log, the admin and the export -----------------------------------------------------------------------------

  describe('log and privacy', () => {
    it('holds nothing beyond its columns, expires after 30 days and is deleted by the cleanup, but a report keeps its facts', async () => {
      const t = await active();
      await post(t.a, `/calls/${t.id}/end`).expect(204);
      await post(t.b, `/calls/${t.id}/report`, { reason: 'HARASSMENT', details: 'rude' }).expect(
        201,
      );
      const columns = await prisma.$queryRaw<Array<{ column_name: string }>>`
        SELECT column_name FROM information_schema.columns WHERE table_name = 'adult_calls'`;
      expect(columns.map((c) => c.column_name).toSorted()).toEqual(
        [
          'id',
          'app',
          'caller_id',
          'callee_id',
          'tie_id',
          'state',
          'end_reason',
          'ended_by',
          'created_at',
          'ring_expires_at',
          'answered_at',
          'ended_at',
          'caller_closed_at',
          'expires_at',
        ].toSorted(),
      );
      const stored = await row(t.id);
      expect(stored.expiresAt.getTime() - stored.createdAt.getTime()).toBeLessThanOrEqual(
        30 * 24 * 60 * 60 * 1000,
      );
      const cleaned = await app
        .get(AdultCallsCleanupService)
        .run(new Date(stored.expiresAt.getTime() + SECOND));
      expect(cleaned).toBeGreaterThanOrEqual(1);
      expect(await prisma.adultCall.count({ where: { id: t.id } })).toBe(0);
      const report = await prisma.swipeReport.findFirstOrThrow({ where: { callId: t.id } });
      expect(report.callInfo).toMatchObject({ app: 'SWIPE', role: 'CALLEE', endReason: 'HANGUP' });
    });

    it('lists the calls of the last 30 days in the export, naming nobody who blocked or was blocked', async () => {
      const t = await active();
      await post(t.a, `/calls/${t.id}/end`).expect(204);
      const before = await get(t.a, '/auth/me/export').expect(200);
      expect(before.body.calls).toHaveLength(1);
      expect(before.body.calls[0]).toMatchObject({
        app: 'SWIPE',
        role: 'CALLER',
        with: t.b.nickname,
        endReason: 'HANGUP',
      });
      expect(Object.keys(before.body.calls[0]).toSorted()).toEqual(
        ['answeredAt', 'app', 'endReason', 'endedAt', 'role', 'startedAt', 'with'].toSorted(),
      );
      await prisma.swipeBlock.create({ data: { blockerId: t.b.id, blockedId: t.a.id } });
      const after = await get(t.a, '/auth/me/export').expect(200);
      expect(after.body.calls[0].with).toBeNull();
    });

    it('lets the team read a person calls only through the admin routes, and logs each reading', async () => {
      const admin = await member({ admin: true });
      const t = await active();
      await post(t.a, `/calls/${t.id}/end`).expect(204);
      const person = await get(admin, `/admin/adult/users/${t.a.id}`).expect(200);
      expect(person.body.calls).toHaveLength(1);
      expect(person.body.calls[0]).toMatchObject({
        id: t.id,
        role: 'CALLER',
        otherId: t.b.id,
        endReason: 'HANGUP',
      });
      const between = await get(admin, `/admin/adult/users/${t.a.id}/calls/${t.b.id}`).expect(200);
      expect(between.body.calls).toHaveLength(1);
      expect(
        await prisma.activityLog.count({
          where: { action: 'adult.calls_read', targetId: t.a.id },
        }),
      ).toBe(2);
      // A member cannot read them.
      await get(t.a, `/admin/adult/users/${t.b.id}/calls/${t.a.id}`).expect(403);
    });
  });

  // ---- The report from a call --------------------------------------------------------------------------------------------

  describe('the report from a call', () => {
    it('stores the app report with the call id and its facts, the transcript, and blocks only when asked', async () => {
      const t = await active();
      await post(t.a, `/calls/${t.id}/report`, { reason: 'NON_CONSENSUAL' }).expect(201);
      const report = await prisma.swipeReport.findFirstOrThrow({ where: { callId: t.id } });
      expect(report).toMatchObject({ reporterId: t.a.id, reportedId: t.b.id });
      expect(report.callInfo).toMatchObject({ app: 'SWIPE', role: 'CALLER', endReason: null });
      expect(Array.isArray(report.transcript)).toBe(true);
      expect((report.transcript as unknown[]).length).toBe(2);
      // No block without the flag, and the call goes on.
      expect(await prisma.swipeBlock.count({ where: { blockerId: t.a.id } })).toBe(0);
      expect((await row(t.id)).state).toBe('ACTIVE');
      // The reason must be one the app takes.
      await post(t.a, `/calls/${t.id}/report`, { reason: 'DANGER' }).expect(400);
      await post(t.a, `/calls/${t.id}/report`, { reason: 'SPAM', block: true }).expect(201);
      await sleep(300);
      await calls.flush();
      expect(await prisma.swipeBlock.count({ where: { blockerId: t.a.id } })).toBe(1);
      expect((await row(t.id)).endReason).toBe('BLOCKED');
    });

    it('reports a Cruising call as a conversation report, with NON_CONSENSUAL now taken', async () => {
      const a = await member();
      const b = await member();
      const conversationId = await cruisingTie(a, b);
      const started = await post(a, '/calls', { app: 'CRUISING', conversationId }).expect(201);
      await post(b, `/calls/${started.body.id}/accept`).expect(204);
      await post(b, `/calls/${started.body.id}/report`, { reason: 'DANGER' }).expect(201);
      await post(b, `/calls/${started.body.id}/report`, { reason: 'NON_CONSENSUAL' }).expect(201);
      const reports = await prisma.cruisingReport.findMany({
        where: { callId: started.body.id as string },
      });
      expect(reports).toHaveLength(2);
      expect(reports.every((r) => r.targetType === 'CONVERSATION')).toBe(true);
      expect(reports[0]!.callInfo).toMatchObject({ app: 'CRUISING', role: 'CALLEE' });
    });

    it("takes NON_CONSENSUAL on a conversation through Cruising's own report route too", async () => {
      const a = await member();
      const b = await member();
      const conversationId = await cruisingTie(a, b);
      const taken = await post(a, '/cruising/reports', {
        conversationId,
        reason: 'NON_CONSENSUAL',
      });
      expect(taken.status).toBe(204);
      // Still not a reason for what it does not fit.
      await post(a, '/cruising/reports', { conversationId, reason: 'STOLEN' }).expect(400);
    });

    it('keeps the report of a call whose tie is gone, with no transcript', async () => {
      const t = await active();
      await post(t.a, `/calls/${t.id}/end`).expect(204);
      await prisma.swipeMatch.delete({ where: { id: t.matchId } });
      await post(t.b, `/calls/${t.id}/report`, { reason: 'HARASSMENT' }).expect(201);
      const report = await prisma.swipeReport.findFirstOrThrow({ where: { callId: t.id } });
      expect(report.transcript).toEqual([]);
    });

    it('never shows the reporter of a never-rung call, and the callee cannot report one', async () => {
      const t = await ringing({ calleeCallsOn: false });
      await post(t.b, `/calls/${t.id}/report`, { reason: 'SPAM' }).expect(404);
      await post(t.a, `/calls/${t.id}/report`, { reason: 'SPAM' }).expect(201);
      const report = await prisma.swipeReport.findFirstOrThrow({ where: { callId: t.id } });
      // The team's copy keeps the true reason.
      expect(report.callInfo).toMatchObject({ role: 'CALLER', endReason: 'NOT_RUNG' });
    });
  });

  // ---- The settings -----------------------------------------------------------------------------------------------------------

  describe('the switch for calls', () => {
    it('is on by default, and a callee who turns it off is not rung, through the profile routes', async () => {
      const a = await member();
      const b = await member();
      const status = await get(b, '/swipe/me').expect(200);
      expect(status.body.profile?.callsOn ?? status.body.callsOn).toBe(true);
      await request(server())
        .patch('/v1/swipe/profile')
        .set(b.auth)
        .send({ callsOn: false })
        .expect(200);
      await request(server())
        .patch('/v1/cruising/profile')
        .set(b.auth)
        .send({ callsOn: false })
        .expect(200);
      expect(
        (await prisma.swipeProfile.findUniqueOrThrow({ where: { userId: b.id } })).callsOn,
      ).toBe(false);
      const matchId = await swipeTie(a, b);
      const started = await startSwipe(a, matchId).expect(201);
      expect((await row(started.body.id as string)).endReason).toBe('NOT_RUNG');
    });
  });

  // ---- Cases the first pass left open --------------------------------------------------------------

  describe('ties that are gone, and the app a call belongs to', () => {
    it('is a 404 for a match that ended and a conversation that was left', async () => {
      const a = await member();
      const b = await member();
      const matchId = await swipeTie(a, b);
      const conversationId = await cruisingTie(a, b);
      await prisma.swipeMatch.delete({ where: { id: matchId } });
      await prisma.cruisingConversation.delete({ where: { id: conversationId } });
      await startSwipe(a, matchId).expect(404);
      await post(a, '/calls', { app: 'CRUISING', conversationId }).expect(404);
      expect(await prisma.adultCall.count({ where: { callerId: a.id } })).toBe(0);
    });

    it('rings a Swipe call in Swipe only: nothing reaches the callee on Cruising, and the tie of one app is no tie of the other', async () => {
      const t = await ringing();
      await calls.flush();
      const entry = await prisma.notification.findFirstOrThrow({
        where: { userId: t.b.id, kind: 'INCOMING_CALL' },
      });
      expect(entry.app).toBe('SWIPE');
      expect((await get(t.b, '/calls/current?app=CRUISING').expect(200)).body.call).toBeNull();
      expect((await get(t.b, '/calls/current?app=SWIPE').expect(200)).body.call).not.toBeNull();
      // The Swipe match is not a Cruising conversation.
      await post(t.a, '/calls', { app: 'CRUISING', conversationId: t.matchId }).expect(404);
    });
  });

  describe('every way a call is not rung looks the same to the caller', () => {
    const variants: Array<[string, (a: Member, b: Member) => Promise<void>]> = [
      [
        'the callee turned calls off',
        async (_a, b) =>
          void (await prisma.swipeProfile.update({
            where: { userId: b.id },
            data: { callsOn: false },
          })),
      ],
      [
        'the callee has old rules',
        async (_a, b) =>
          void (await prisma.swipeProfile.update({
            where: { userId: b.id },
            data: { termsVersion: 'old' },
          })),
      ],
      [
        'the callee is suspended',
        async (_a, b) =>
          void (await prisma.swipeProfile.update({
            where: { userId: b.id },
            data: { suspendedAt: new Date() },
          })),
      ],
      [
        'the callee is busy with a call of their own',
        async (_a, b) => {
          const other = await member();
          await startSwipe(b, await swipeTie(b, other)).expect(201);
        },
      ],
    ];

    it.each(variants)('%s', async (_name, prepare) => {
      const reference = await ringing();
      const t = await ringing({ prepare });
      await calls.flush();
      expect((await row(t.id)).endReason).toBe('NOT_RUNG');
      expect(Object.keys(t.body).toSorted()).toEqual(Object.keys(reference.body).toSorted());
      expect(t.body.state).toBe(reference.body.state);
      const a = (await get(t.a, '/calls/current?app=SWIPE').expect(200)).body.call;
      const b = (await get(reference.a, '/calls/current?app=SWIPE').expect(200)).body.call;
      expect({ ...a, id: 'x', tieId: 'x', name: 'x', ringExpiresAt: 'x' }).toEqual({
        ...b,
        id: 'x',
        tieId: 'x',
        name: 'x',
        ringExpiresAt: 'x',
      });
      expect(
        await prisma.notification.count({
          where: {
            userId: t.b.id,
            kind: 'INCOMING_CALL',
            data: { path: ['callId'], equals: t.id },
          },
        }),
      ).toBe(0);
      // After the same ring both read "no answer" in the export and the screen closes.
      const after = new Date(Date.now() + 31 * SECOND);
      await calls.onRingTimer(t.id, after);
      await calls.onRingTimer(reference.id, after);
      await calls.flush();
      const exported = (id: Member) =>
        get(id, '/auth/me/export').then(
          (res) =>
            (res.body.calls as Array<Record<string, unknown>>).filter(
              (c) => c.role === 'CALLER',
            )[0]!.endReason,
        );
      expect(await exported(t.a)).toBe('NO_ANSWER');
      expect(await exported(reference.a)).toBe('NO_ANSWER');
      expect((await get(t.a, '/calls/current?app=SWIPE').expect(200)).body.call).toBeNull();
    });
  });

  describe('races between two actions', () => {
    it('gives the accept or the timeout the win, never both, and the loser a conflict', async () => {
      const finish = async (t: Awaited<ReturnType<typeof ringing>>, status: number) => {
        await calls.flush();
        const final = await row(t.id);
        const unreleased = (await seats(t.id)).filter((seat) => seat.releasedAt === null);
        const outcome = {
          won: final.state === 'ACTIVE',
          status,
          reason: final.endReason,
          openSeats: unreleased.length,
          missed: await prisma.notification.count({
            where: { userId: t.b.id, kind: 'MISSED_CALL' },
          }),
        };
        // Give the budget back for the next round (a won accept holds 6 of the 10 units).
        if (outcome.won) await post(t.a, `/calls/${t.id}/end`).expect(204);
        await calls.flush();
        return outcome;
      };
      const won = { won: true, status: 204, reason: null, openSeats: 2, missed: 0 };
      const lost = { won: false, status: 409, reason: 'MISSED', openSeats: 0, missed: 1 };
      // Each order on its own, so both are always exercised.
      const first = await ringing();
      const accepted = await post(first.b, `/calls/${first.id}/accept`);
      await calls.onRingTimer(first.id, afterRing());
      expect(await finish(first, accepted.status)).toEqual(won);
      const second = await ringing();
      await calls.onRingTimer(second.id, afterRing());
      const refused = await post(second.b, `/calls/${second.id}/accept`);
      expect(await finish(second, refused.status)).toEqual(lost);
      // And at the same instant, whoever wins.
      for (let round = 0; round < 5; round += 1) {
        const t = await ringing();
        const [raced] = await Promise.all([
          post(t.b, `/calls/${t.id}/accept`),
          calls.onRingTimer(t.id, afterRing()),
        ]);
        const outcome = await finish(t, raced.status);
        expect(outcome).toEqual(outcome.won ? won : lost);
      }
    });

    it('rings one of two callers and sends the other to a hidden call, the callee getting one entry', async () => {
      const callee = await member();
      const x = await member();
      const y = await member();
      const tieX = await swipeTie(x, callee);
      const tieY = await swipeTie(y, callee);
      const [rx, ry] = await Promise.all([startSwipe(x, tieX), startSwipe(y, tieY)]);
      expect([rx.status, ry.status]).toEqual([201, 201]);
      await calls.flush();
      const rows = await prisma.adultCall.findMany({ where: { calleeId: callee.id } });
      expect(rows).toHaveLength(2);
      expect(rows.filter((call) => call.endReason === 'NOT_RUNG')).toHaveLength(1);
      expect(
        await prisma.notification.count({ where: { userId: callee.id, kind: 'INCOMING_CALL' } }),
      ).toBe(1);
    });
  });

  describe('the room goes with every end', () => {
    const ends: Array<[string, (t: Awaited<ReturnType<typeof active>>) => Promise<void>, string]> =
      [
        ['HANGUP', async (t) => void (await post(t.a, `/calls/${t.id}/end`).expect(204)), 'HANGUP'],
        [
          'FAILED (not connected)',
          async (t) => void (await calls.onConnectTimer(t.id, new Date(Date.now() + 31 * SECOND))),
          'FAILED',
        ],
        [
          'DROPPED',
          async (t) => void (await calls.onDropTimer(t.id, 'p_gone', new Date())),
          'DROPPED',
        ],
        [
          'FAILED (room lost)',
          async (t) => {
            await calls.transition(
              t.id,
              { type: 'ROOM_LOST', goneSince: new Date(Date.now() - 61 * SECOND) },
              null,
              new Date(),
            );
          },
          'FAILED',
        ],
        [
          'BLOCKED',
          async (t) => void (await post(t.b, `/calls/${t.id}/block`).expect(204)),
          'BLOCKED',
        ],
        [
          'SUSPENDED',
          async (t) =>
            void events.standing.next({ userId: t.b.id, scope: 'ALL', cause: 'SUSPENDED' }),
          'SUSPENDED',
        ],
      ];

    it.each(ends)(
      '%s deletes the room and gives the seats back',
      async (_name, trigger, reason) => {
        const t = await active();
        rooms.listParticipants.mockResolvedValue([]);
        await trigger(t);
        await sleep(300);
        await calls.flush();
        expect((await row(t.id)).endReason).toBe(reason);
        expect(rooms.deleteRoom).toHaveBeenCalledWith(roomOf(t.id));
        expect(await seats(t.id)).toHaveLength(2);
        expect((await seats(t.id)).every((seat) => seat.releasedAt !== null)).toBe(true);
      },
    );
  });

  describe('a block that has not arrived yet', () => {
    it('refuses the token and ends the call when a block row exists and the event is late', async () => {
      const t = await active();
      await prisma.swipeBlock.create({ data: { blockerId: t.b.id, blockedId: t.a.id } });
      const res = await post(t.a, `/calls/${t.id}/token`).expect(409);
      expect(res.body.code).toBe('CALL_ENDED');
      await calls.flush();
      expect((await row(t.id)).endReason).toBe('BLOCKED');
      expect(rooms.deleteRoom).toHaveBeenCalledWith(roomOf(t.id));
      await post(t.b, `/calls/${t.id}/token`).expect(409);
    });

    it('refuses the accept the same way, and the call never starts', async () => {
      const t = await ringing();
      await prisma.swipeBlock.create({ data: { blockerId: t.a.id, blockedId: t.b.id } });
      await post(t.b, `/calls/${t.id}/accept`).expect(409);
      expect((await row(t.id)).endReason).toBe('BLOCKED');
      expect(rooms.deleteRoom).toHaveBeenCalledWith(roomOf(t.id));
      expect(await seats(t.id)).toHaveLength(0);
      // The caller blocked: their screen ended with it.
      await calls.flush();
      expect((await get(t.a, '/calls/current?app=SWIPE').expect(200)).body.call).toBeNull();
    });
  });

  describe('a revoked identity', () => {
    it('is removed again by the webhook when it joins', async () => {
      const t = await active();
      const mine = claims(
        (await post(t.a, `/calls/${t.id}/token`).expect(200)).body.media.token,
      ).sub;
      await prisma.sfuRevocation.create({
        data: {
          room: roomOf(t.id),
          identity: mine,
          expiresAt: new Date(Date.now() + 600 * SECOND),
        },
      });
      await webhook(sfuEvent('participant_joined', roomOf(t.id), mine)).then((res) =>
        expect(res.status).toBe(204),
      );
      expect(removedFrom()).toContain(`${roomOf(t.id)}:${mine}`);
      // And no token is issued to it any more.
      await post(t.a, `/calls/${t.id}/token`).expect(404);
    });
  });

  describe('the entries and the pushes', () => {
    it('leaves no missed entry after a decline or an answer', async () => {
      const declined = await ringing();
      await post(declined.b, `/calls/${declined.id}/decline`).expect(204);
      const answered = await ringing();
      await post(answered.b, `/calls/${answered.id}/accept`).expect(204);
      await calls.flush();
      for (const t of [declined, answered]) {
        expect(
          await prisma.notification.count({ where: { userId: t.b.id, kind: 'MISSED_CALL' } }),
        ).toBe(0);
        expect(
          await prisma.notification.count({ where: { userId: t.b.id, kind: 'INCOMING_CALL' } }),
        ).toBe(0);
      }
    });

    it('pushes an incoming call only to the devices of the call app, urgent, in quiet hours, to the call page', async () => {
      const a = await member();
      const b = await member();
      for (const appName of ['SWIPE', 'CRUISING', 'VIDEOCHAT']) await subscribe(b, appName);
      const hour = new Date().getUTCHours();
      await prisma.notificationSettings.update({
        where: { userId: b.id },
        data: { quietEnabled: true, quietFrom: hh(hour - 1), quietTo: hh(hour + 2) },
      });
      const devices = await prisma.pushSubscription.findMany({ where: { userId: b.id } });
      const endpointOf = (originApp: string) =>
        devices.find((d) => d.originApp === originApp)!.endpoint;

      const matchId = await swipeTie(a, b);
      const swipe = await startSwipe(a, matchId).expect(201);
      await calls.flush();
      expect(pushed.map((push) => push.endpoint)).toEqual([endpointOf('SWIPE')]);
      expect(pushed[0]!.payload.url).toBe(`/es/matches/${matchId}/call`);
      expect(pushed[0]!.options).toMatchObject({ TTL: 300, urgency: 'high' });
      expect(Object.keys(pushed[0]!.payload).toSorted()).toEqual(['body', 'tag', 'title', 'url']);
      await post(a, `/calls/${swipe.body.id}/cancel`).expect(204);

      pushed.length = 0;
      const conversationId = await cruisingTie(a, b);
      await post(a, '/calls', { app: 'CRUISING', conversationId }).expect(201);
      await calls.flush();
      expect(pushed.map((push) => push.endpoint)).toEqual([endpointOf('CRUISING')]);
      expect(pushed[0]!.payload.url).toBe(`/es/messages/${conversationId}/call`);
    });
  });

  describe('a report made late', () => {
    it('is taken for 30 days after the call and refused after, and the stored report outlives the row', async () => {
      const t = await active();
      await post(t.a, `/calls/${t.id}/end`).expect(204);
      const stored = await row(t.id);
      const day = 24 * 60 * 60 * SECOND;
      await calls.report(
        t.b.id,
        t.id,
        { reason: 'SPAM' },
        new Date(stored.createdAt.getTime() + 29 * day),
      );
      await expect(
        calls.report(
          t.b.id,
          t.id,
          { reason: 'SPAM' },
          new Date(stored.createdAt.getTime() + 31 * day),
        ),
      ).rejects.toMatchObject({ status: 404 });
      const reports = await prisma.swipeReport.findMany({ where: { callId: t.id } });
      expect(reports).toHaveLength(1);
      await prisma.adultCall.delete({ where: { id: t.id } });
      await post(t.b, `/calls/${t.id}/report`, { reason: 'SPAM' }).expect(404);
      const kept = await prisma.swipeReport.findFirstOrThrow({ where: { callId: t.id } });
      expect(kept.callInfo).toMatchObject({ app: 'SWIPE', role: 'CALLEE', endReason: 'HANGUP' });
    });
  });

  // ---- What the review of the first design found -------------------------------------------------

  describe('standing, deletion and the tie, by who and where', () => {
    it('ends a Cruising call at a Cruising-only suspension, and not at a Swipe-only one', async () => {
      const admin = await member({ admin: true });
      const t = await cruisingCall();
      const cruisingStream = await open(t.b, '/v1/calls/events?app=CRUISING');
      const swipeStream = await open(t.b);
      await sleep(150);
      events.standing.next({ userId: t.b.id, scope: 'SWIPE', cause: 'SUSPENDED' });
      await sleep(300);
      expect((await row(t.id)).state).toBe('RINGING');
      expect(cruisingStream.ended()).toBe(false);
      expect(swipeStream.ended()).toBe(true);

      await post(admin, `/admin/cruising/users/${t.b.id}/suspend`, {
        category: 'SPAM',
        duration: 'permanent',
      }).expect(204);
      await sleep(300);
      await calls.flush();
      expect((await row(t.id)).endReason).toBe('SUSPENDED');
      expect(cruisingStream.ended()).toBe(true);
      cruisingStream.close();
    });

    it('leaves a Swipe call and stream alone at a Cruising-only suspension', async () => {
      const admin = await member({ admin: true });
      const t = await ringing();
      const swipeStream = await open(t.b);
      await sleep(150);
      await post(admin, `/admin/cruising/users/${t.b.id}/suspend`, {
        category: 'SPAM',
        duration: 'permanent',
      }).expect(204);
      await sleep(300);
      expect((await row(t.id)).state).toBe('RINGING');
      expect(swipeStream.ended()).toBe(false);
      swipeStream.close();
    });

    it('ends a running call of a deleted account for the one who stays, with the room and seats gone', async () => {
      const admin = await member({ admin: true });
      const t = await active();
      const caller = await open(t.a);
      await sleep(150);
      await request(server()).delete(`/v1/admin/users/${t.b.id}`).set(admin.auth).expect(204);
      await sleep(300);
      await calls.flush();
      expect(caller.text()).toContain('event: call.ended');
      expect(rooms.deleteRoom).toHaveBeenCalledWith(roomOf(t.id));
      expect((await seats(t.id)).every((seat) => seat.releasedAt !== null)).toBe(true);
      expect(await prisma.adultCall.count({ where: { id: t.id } })).toBe(0);
      caller.close();
    });

    it('tells the caller of a deleted callee that the ring was missed when the ring runs out, not before', async () => {
      const admin = await member({ admin: true });
      const t = await ringing();
      const caller = await open(t.a);
      await sleep(150);
      await request(server()).delete(`/v1/admin/users/${t.b.id}`).set(admin.auth).expect(204);
      await sleep(300);
      expect(caller.text()).not.toContain('call.ended');
      await calls.onRingTimer(t.id, new Date(Date.now() + 31 * SECOND));
      await sleep(300);
      expect(caller.text()).toContain('"reason":"missed"');
      caller.close();
    });

    it('releases the seats of an orphan room that the sweep deletes', async () => {
      const t = await active();
      await prisma.adultCall.delete({ where: { id: t.id } });
      rooms.listRooms.mockResolvedValue([
        { name: roomOf(t.id), creationTime: BigInt(Math.floor(Date.now() / 1000) - 600) },
      ]);
      rooms.listParticipants.mockResolvedValue([]);
      await calls.sweep(new Date());
      expect(rooms.deleteRoom).toHaveBeenCalledWith(roomOf(t.id));
      expect((await seats(t.id)).every((seat) => seat.releasedAt !== null)).toBe(true);
    });

    it('ends the call between two people when the match is left, by who left', async () => {
      const callerLeaves = await ringing();
      const callerStream = await open(callerLeaves.a);
      const calleeStream = await open(callerLeaves.b);
      await sleep(150);
      await request(server())
        .delete(`/v1/swipe/matches/${callerLeaves.matchId}`)
        .set(callerLeaves.a.auth)
        .expect(204);
      await sleep(300);
      expect(callerStream.text()).toContain('"reason":"ended"');
      expect(calleeStream.text()).toContain('"reason":"cancelled"');
      callerStream.close();
      calleeStream.close();

      const calleeLeaves = await ringing();
      const heardByCaller = await open(calleeLeaves.a);
      await sleep(150);
      await request(server())
        .delete(`/v1/swipe/matches/${calleeLeaves.matchId}`)
        .set(calleeLeaves.b.auth)
        .expect(204);
      await sleep(300);
      expect((await row(calleeLeaves.id)).state).toBe('ENDED');
      expect(heardByCaller.text()).not.toContain('call.ended');
      expect(
        (await get(calleeLeaves.a, '/calls/current?app=SWIPE').expect(200)).body.call,
      ).toMatchObject({ id: calleeLeaves.id, state: 'RINGING' });
      heardByCaller.close();

      const running = await active();
      await request(server())
        .delete(`/v1/swipe/matches/${running.matchId}`)
        .set(running.b.auth)
        .expect(204);
      await sleep(300);
      await calls.flush();
      expect((await row(running.id)).endReason).toBe('TIE_ENDED');
      expect(rooms.deleteRoom).toHaveBeenCalledWith(roomOf(running.id));
      expect(await prisma.sfuRevocation.count({ where: { room: roomOf(running.id) } })).toBe(2);
    });

    it('ends a Cruising call when the conversation is left', async () => {
      const t = await cruisingCall();
      await post(t.b, `/calls/${t.id}/accept`).expect(204);
      await request(server())
        .delete(`/v1/cruising/conversations/${t.conversationId}`)
        .set(t.a.auth)
        .expect(204);
      await sleep(300);
      await calls.flush();
      expect((await row(t.id)).state).toBe('ENDED');
      expect(rooms.deleteRoom).toHaveBeenCalledWith(roomOf(t.id));
    });
  });

  describe('the seats, the room and the clocks of an accepted call', () => {
    it('keeps both seats while the call runs, so a rejoin is never refused', async () => {
      const t = await active();
      const stored = await row(t.id);
      for (const seat of await seats(t.id)) {
        expect(seat.expiresAt.getTime()).toBe(stored.answeredAt!.getTime() + 2 * 60 * 60 * SECOND);
      }
      await post(t.a, `/calls/${t.id}/token`).expect(200);
      // A second call cannot take the place of a person who left and may come back.
      const other = await ringing();
      const full = await post(other.b, `/calls/${other.id}/accept`).expect(503);
      expect(full.body.code).toBe('CALL_CAPACITY');
    });

    it('goes on for as long as they want: each round keeps both seats, also while the SFU is silent', async () => {
      const t = await active();
      const answeredAt = (await row(t.id)).answeredAt!.getTime();
      const hours = (n: number) => new Date(answeredAt + n * 60 * 60 * SECOND);
      rooms.listRooms.mockRejectedValue(new Error('down'));
      for (const hour of [1, 2, 3, 4, 5, 6]) await calls.sweep(hours(hour));
      await calls.flush();
      expect((await row(t.id)).state).toBe('ACTIVE');
      for (const seat of await seats(t.id)) {
        expect(seat.releasedAt).toBeNull();
        expect(seat.expiresAt).toEqual(hours(8));
      }
    });

    it('takes the seats again when an outage outlived them, joined only for who is in the room', async () => {
      const t = await active();
      const mine = claims(
        (await post(t.a, `/calls/${t.id}/token`).expect(200)).body.media.token,
      ).sub;
      await prisma.sfuSeat.deleteMany({ where: { room: roomOf(t.id) } });
      rooms.listParticipants.mockResolvedValue([{ identity: mine }]);
      const now = new Date();
      await calls.sweep(now);
      const held = await seats(t.id);
      expect(held).toHaveLength(2);
      for (const seat of held) {
        expect(seat.releasedAt).toBeNull();
        expect(seat.expiresAt).toEqual(new Date(now.getTime() + 2 * 60 * 60 * SECOND));
        expect(seat.joinedAt !== null).toBe(seat.identity === mine);
      }
    });

    it('leaves no seat taken again for a call that ended meanwhile', async () => {
      const t = await active();
      await prisma.sfuSeat.deleteMany({ where: { room: roomOf(t.id) } });
      rooms.listParticipants.mockImplementation(async () => {
        await prisma.adultCall.update({
          where: { id: t.id },
          data: { state: 'ENDED', endReason: 'HANGUP', endedBy: 'CALLER', endedAt: new Date() },
        });
        return [];
      });
      await calls.sweep(new Date());
      const held = await seats(t.id);
      expect(held).toHaveLength(2);
      for (const seat of held) expect(seat.releasedAt).not.toBeNull();
    });

    it('renews the seats even when the rings cannot be read', async () => {
      const t = await active();
      const spy = vi
        .spyOn(app.get(CallsRepository), 'ringOverBefore')
        .mockRejectedValueOnce(new Error('down'));
      const later = new Date(Date.now() + 60 * 60 * SECOND);
      await calls.sweep(later);
      expect(spy).toHaveBeenCalled();
      spy.mockRestore();
      for (const seat of await seats(t.id)) {
        expect(seat.expiresAt).toEqual(new Date(later.getTime() + 2 * 60 * 60 * SECOND));
      }
    });

    it('makes a caller wait only after three calls the other did not answer', async () => {
      const a = await member();
      const b = await member();
      const matchId = await swipeTie(a, b);
      const at = new Date(Date.now() - 10 * 60 * SECOND);
      const past = (answered: boolean, endReason: 'HANGUP' | 'DECLINED' | 'FAILED') =>
        prisma.adultCall.create({
          data: {
            app: 'SWIPE',
            callerId: a.id,
            calleeId: b.id,
            tieId: matchId,
            state: 'ENDED',
            createdAt: at,
            ringExpiresAt: new Date(at.getTime() + 30 * SECOND),
            expiresAt: new Date(at.getTime() + 30 * 24 * 60 * 60 * SECOND),
            answeredAt: answered ? at : null,
            endedAt: at,
            endReason,
            endedBy: 'SYSTEM',
            callerClosedAt: at,
          },
        });
      for (let i = 0; i < 25; i += 1) await past(true, 'HANGUP');
      await past(false, 'FAILED');
      await past(false, 'DECLINED');
      await past(false, 'DECLINED');
      const third = await startSwipe(a, matchId).expect(201);
      await post(a, `/calls/${third.body.id}/cancel`).expect(204);
      expect((await startSwipe(a, matchId)).status).toBe(429);
    });

    it('does not starve the connection pool when many accepts run at once', async () => {
      const pending = [];
      for (let i = 0; i < 12; i += 1) pending.push(await ringing());
      const results = await Promise.all(pending.map((t) => post(t.b, `/calls/${t.id}/accept`)));
      expect(results.map((res) => res.status).toSorted()).toEqual([
        204,
        ...Array.from({ length: 11 }, () => 503),
      ]);
      await calls.flush();
      let held = 0;
      for (const t of pending) {
        held += (await seats(t.id)).filter((seat) => seat.releasedAt === null).length;
      }
      expect(held).toBe(2);
    });

    it('ends a room finished with fewer than two ever joined as FAILED, and with both as DROPPED', async () => {
      const lonely = await active();
      const mine = claims(
        (await post(lonely.a, `/calls/${lonely.id}/token`).expect(200)).body.media.token,
      ).sub;
      await webhook(sfuEvent('participant_joined', roomOf(lonely.id), mine));
      await webhook(sfuEvent('room_finished', roomOf(lonely.id)));
      await calls.flush();
      expect((await row(lonely.id)).endReason).toBe('FAILED');

      const both = await active();
      for (const who of [both.a, both.b]) {
        const identity = claims(
          (await post(who, `/calls/${both.id}/token`).expect(200)).body.media.token,
        ).sub;
        await webhook(sfuEvent('participant_joined', roomOf(both.id), identity));
      }
      await webhook(sfuEvent('room_finished', roomOf(both.id)));
      await calls.flush();
      expect((await row(both.id)).endReason).toBe('DROPPED');
    });
  });

  describe('a start and a block at the same time', () => {
    it('does not ring the callee for a call that a block ended between its commit and its ring', async () => {
      type Internals = { afterStart: (...args: unknown[]) => Promise<void> };
      const internals = calls as unknown as Internals;
      const original = internals.afterStart.bind(calls);
      const a = await member();
      const b = await member();
      const matchId = await swipeTie(a, b);
      const calleeStream = await open(b);
      await sleep(100);
      const spy = vi.spyOn(internals, 'afterStart').mockImplementation(async (...args) => {
        // The block lands after the start committed and before its ring is sent.
        await prisma.swipeBlock.create({ data: { blockerId: b.id, blockedId: a.id } });
        await calls.onBlocked({ a: b.id, b: a.id, sourceApp: 'SWIPE' });
        await original(...args);
      });
      try {
        await startSwipe(a, matchId).expect(201);
        await sleep(300);
        await calls.flush();
      } finally {
        spy.mockRestore();
      }
      expect(calleeStream.text()).not.toContain('call.ringing');
      expect(pushed).toEqual([]);
      expect(
        await prisma.notification.count({ where: { userId: b.id, kind: 'INCOMING_CALL' } }),
      ).toBe(0);
      calleeStream.close();
    });

    it('leaves no open call and no incoming entry, whichever wins', async () => {
      const safety = app.get(AdultSafetyService);
      for (let round = 0; round < 8; round += 1) {
        const a = await member();
        const b = await member();
        const matchId = await swipeTie(a, b);
        const calleeStream = await open(b);
        await sleep(100);
        const results = await Promise.allSettled([
          startSwipe(a, matchId),
          safety.block(b.id, a.id, 'SWIPE'),
        ]);
        expect(results.every((result) => result.status === 'fulfilled')).toBe(true);
        await sleep(300);
        await calls.flush();
        const stillOpen = await prisma.adultCall.findMany({
          where: { callerId: a.id, state: { in: ['RINGING', 'ACTIVE'] } },
        });
        expect(stillOpen).toEqual([]);
        expect(
          await prisma.notification.count({ where: { userId: b.id, kind: 'INCOMING_CALL' } }),
        ).toBe(0);
        calleeStream.close();
      }
    });
  });

  describe('a call is rung in its own app, to the devices of its app', () => {
    it('never rings a Cruising call in Swipe', async () => {
      const a = await member();
      const b = await member();
      await subscribe(b, 'SWIPE');
      const conversationId = await cruisingTie(a, b);
      const swipeStream = await open(b);
      const cruisingStream = await open(b, '/v1/calls/events?app=CRUISING');
      await sleep(150);
      await post(a, '/calls', { app: 'CRUISING', conversationId }).expect(201);
      await sleep(300);
      await calls.flush();
      expect(cruisingStream.text()).toContain('event: call.ringing');
      expect(swipeStream.text()).not.toContain('call.ringing');
      expect((await get(b, '/calls/current?app=SWIPE').expect(200)).body.call).toBeNull();
      expect(pushed).toEqual([]);
      swipeStream.close();
      cruisingStream.close();
    });

    it('sends nothing to the callee of a call that is not rung: no event, no push, no entry', async () => {
      const a = await member();
      const b = await member({ callsOn: false });
      const matchId = await swipeTie(a, b);
      const stream = await open(b);
      await subscribe(b, 'SWIPE');
      await sleep(150);
      await startSwipe(a, matchId).expect(201);
      await sleep(300);
      await calls.flush();
      expect(stream.text()).not.toContain('call.ringing');
      expect(pushed).toEqual([]);
      expect(await prisma.notification.count({ where: { userId: b.id } })).toBe(0);
      stream.close();
    });
  });

  describe('the gate of the app on the routes that hand something out', () => {
    it('refuses an accept from a callee with old rules with the gate answer, and the call keeps ringing', async () => {
      const t = await ringing();
      await prisma.swipeProfile.update({
        where: { userId: t.b.id },
        data: { termsVersion: 'old' },
      });
      await post(t.b, `/calls/${t.id}/accept`).expect(409);
      expect((await row(t.id)).state).toBe('RINGING');
      // A decline needs no gate: the person may always say no.
      await post(t.b, `/calls/${t.id}/decline`).expect(204);
    });

    it('refuses a token to a party with old rules, and the call keeps running', async () => {
      const t = await active();
      await prisma.swipeProfile.update({
        where: { userId: t.a.id },
        data: { termsVersion: 'old' },
      });
      await post(t.a, `/calls/${t.id}/token`).expect(409);
      expect((await row(t.id)).state).toBe('ACTIVE');
      // Hanging up and blocking need no gate either.
      await post(t.a, `/calls/${t.id}/end`).expect(204);
    });
  });
});

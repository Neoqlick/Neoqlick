import { createHash, randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { JwtService } from '@nestjs/jwt';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { AccessToken } from 'livekit-server-sdk';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/app.setup.js';
import { Role } from '../src/generated/prisma/client.js';
import { AdultEvents } from '../src/modules/adult/adult-events.js';
import { LIVEKIT_ROOMS } from '../src/common/sfu/sfu.providers.js';
import { SWIPE_TERMS_VERSION } from '../src/modules/swipe/swipe.schemas.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

/**
 * Guests of a Swipe Live against a real database with a fake room API: the stage's messages over
 * the WebSocket (protocol 3), the rows and seats they leave, and what a block, a kick, the end, the
 * export and a report do to a turn. Case tables: swipe-live-guest.rules.ts.
 */

const { KEY, SECRET } = vi.hoisted(() => {
  const values = { KEY: 'e2e-guest-key', SECRET: 'e2e-guest-secret-e2e-guest-secret' };
  process.env.LIVEKIT_URL = 'http://livekit.test:7880';
  process.env.LIVEKIT_PUBLIC_URL = 'wss://rtc.test';
  process.env.LIVEKIT_API_KEY = values.KEY;
  process.env.LIVEKIT_API_SECRET = values.SECRET;
  process.env.SFU_IDENTITY_KEY = 'e2e-sfu-identity-key-e2e-sfu-identity-key';
  process.env.SFU_BUDGET_UNITS = '60';
  return values;
});

type Member = { id: string; nickname: string; auth: { Authorization: string } };
type Msg = Record<string, unknown>;

interface Page {
  ws: WebSocket;
  member: Member;
  identity: string;
  next: (predicate?: (msg: Msg) => boolean) => Promise<Msg>;
  send: (msg: Msg) => void;
  ready: Msg;
}

function claims(jwt: string) {
  return JSON.parse(Buffer.from(jwt.split('.')[1]!, 'base64url').toString()) as {
    sub: string;
    video: Record<string, unknown>;
  };
}

function openWs(url: string): Promise<{
  ws: WebSocket;
  next: (predicate?: (msg: Msg) => boolean) => Promise<Msg>;
}> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, { headers: { Origin: 'http://localhost:3000' } });
    const queue: Msg[] = [];
    const waiters: { predicate: (msg: Msg) => boolean; resolve: (msg: Msg) => void }[] = [];
    ws.on('message', (raw) => {
      const msg = JSON.parse(String(raw)) as Msg;
      const idx = waiters.findIndex((w) => w.predicate(msg));
      if (idx >= 0) waiters.splice(idx, 1)[0]!.resolve(msg);
      else queue.push(msg);
    });
    ws.once('open', () =>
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
      }),
    );
    ws.once('error', reject);
  });
}

/** What a page that just said "go live" hears first: the place, or that it is full. */
const outcome = (person: Page) =>
  person.next(
    (m) =>
      (m.type === 'guest-you' && m.state === 'guest') ||
      (m.type === 'error' && m.code === 'GUEST_FULL'),
  );

describe('Guests of a Swipe Live (e2e)', () => {
  const tag = randomUUID().slice(0, 8);
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let jwt: JwtService;
  let baseWsUrl: string;
  let seq = 0;
  let eventSeq = 0;
  let clock = 2_000;
  const pages: Page[] = [];

  const rooms = {
    createRoom: vi.fn(),
    deleteRoom: vi.fn(),
    removeParticipant: vi.fn(),
    updateParticipant: vi.fn(),
    listRooms: vi.fn(),
    listParticipants: vi.fn(),
  };
  const server = () => app.getHttpServer();

  async function makeMember(role: Role = Role.CLIENT): Promise<Member> {
    seq += 1;
    const nickname = `gu_${tag}_${seq}`;
    const user = await prisma.user.create({
      data: {
        email: `e2e-guest-${seq}-${tag}@neoqlick.test`,
        name: `Guest ${seq}`,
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
    return { id: user.id, nickname, auth: { Authorization: `Bearer ${token}` } };
  }

  async function startSfu(host: Member): Promise<string> {
    const res = await request(server())
      .post('/v1/swipe/live')
      .set(host.auth)
      .send({
        title: 'With guests',
        audience: 'DECK',
        consent: true,
        ackScreenshots: true,
        sfu: true,
      })
      .expect(201);
    return res.body.id as string;
  }

  function webhook(event: Record<string, unknown>) {
    return (async () => {
      const body = JSON.stringify(event);
      const at = new AccessToken(KEY, SECRET);
      at.sha256 = createHash('sha256').update(body).digest('base64');
      const res = await request(server())
        .post('/v1/internal/livekit/webhook')
        .set('Content-Type', 'application/webhook+json')
        .set('Authorization', await at.toJwt())
        .send(body);
      expect(res.status).toBe(204);
    })();
  }
  const evt = (kind: string, room: string, identity: string, canPublish = false) => ({
    event: kind,
    id: `EV_${tag}_${(eventSeq += 1)}`,
    createdAt: String((clock += 1)),
    room: { sid: 'RM_1', name: room, creationTime: '1000' },
    participant: { identity, permission: { canPublish } },
  });

  /** Takes a ticket (`stage` when recovering a turn) and joins the room as a page of protocol 3. */
  async function enter(member: Member, id: string, stage = false): Promise<Page> {
    const res = await request(server())
      .post(`/v1/swipe/live/${id}/ticket`)
      .set(member.auth)
      .send(stage ? { stage: true } : {})
      .expect(200);
    const socket = await openWs(baseWsUrl);
    socket.ws.send(JSON.stringify({ type: 'auth', ticket: res.body.ticket, v: 3 }));
    const ready = await socket.next((m) => m.type === 'ready');
    const page = {
      ...socket,
      member,
      identity: claims(res.body.livekit.token).sub,
      ready,
      send: (m: Msg) => socket.ws.send(JSON.stringify(m)),
    };
    pages.push(page);
    return page;
  }

  /** A Live with its host on air (the host's track was published) and the page of the host. */
  async function onAir() {
    const hostMember = await makeMember();
    const id = await startSfu(hostMember);
    const host = await enter(hostMember, id);
    await webhook(evt('participant_joined', id, host.identity));
    await webhook(evt('track_published', id, host.identity));
    return { id, host, hostMember };
  }

  /** A viewer who is in the room and whose media is connected. */
  async function watcher(id: string, member?: Member) {
    const person = await enter(member ?? (await makeMember()), id);
    await webhook(evt('participant_joined', id, person.identity));
    return person;
  }

  /** Ask, be accepted and go live: the page ends up as a guest. */
  async function goLive(host: Page, person: Page) {
    person.send({ type: 'guest-ask' });
    const asks = await host.next(
      (m) =>
        m.type === 'guest-asks' &&
        (m.asks as { nickname: string }[]).some((a) => a.nickname === person.member.nickname),
    );
    const viewerId = (asks.asks as { viewerId: string; nickname: string }[]).find(
      (a) => a.nickname === person.member.nickname,
    )!.viewerId;
    host.send({ type: 'guest-accept', viewerId });
    await person.next((m) => m.type === 'guest-you' && m.state === 'offered');
    person.send({ type: 'guest-go' });
    await person.next((m) => m.type === 'guest-you' && m.state === 'guest');
  }

  const openRows = (streamId: string) =>
    prisma.swipeLiveGuest.findMany({
      where: { streamId, endedAt: null },
      orderBy: { slot: 'asc' },
    });
  const rowOf = (streamId: string, userId: string) =>
    prisma.swipeLiveGuest.findFirstOrThrow({ where: { streamId, userId } });
  const seat = (room: string, identity: string) =>
    prisma.sfuSeat.findFirst({ where: { room, identity, releasedAt: null } });
  const role = async (streamId: string, userId: string) =>
    (
      await prisma.swipeLiveAttendance.findUniqueOrThrow({
        where: { streamId_userId: { streamId, userId } },
      })
    ).role;
  const removed = () =>
    rooms.removeParticipant.mock.calls.map((call) => `${String(call[0])}:${String(call[1])}`);

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(LIVEKIT_ROOMS)
      .useValue(rooms)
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
    for (const page of pages.splice(0)) page.ws.terminate();
    const mine = await prisma.user.findMany({
      where: { email: { endsWith: `${tag}@neoqlick.test` } },
      select: { id: true },
    });
    await prisma.swipeLiveStream.updateMany({
      where: { hostId: { in: mine.map((u) => u.id) }, status: 'LIVE' },
      data: { status: 'ENDED', endedAt: new Date() },
    });
    await prisma.sfuSeat.deleteMany({});
    for (const fn of Object.values(rooms)) fn.mockReset();
    rooms.createRoom.mockResolvedValue({ sid: 'RM_1', creationTime: 1_000n });
    rooms.deleteRoom.mockResolvedValue(undefined);
    rooms.removeParticipant.mockResolvedValue(undefined);
    rooms.updateParticipant.mockResolvedValue(undefined);
    rooms.listRooms.mockResolvedValue([]);
    rooms.listParticipants.mockResolvedValue([]);
  });

  afterAll(async () => {
    for (const page of pages.splice(0)) page.ws.terminate();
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
      await prisma.sfuSeat.deleteMany({});
      await prisma.swipeLiveSfuEvent.deleteMany({ where: { id: { startsWith: `EV_${tag}` } } });
    }
    await app?.close();
  });

  it('a promotion and a demotion leave their rows, roles, seats and permissions', async () => {
    const { id, host } = await onAir();
    const ana = await watcher(id);
    expect((await seat(id, ana.identity))?.kind).toBe('LIVE_VIEWER');

    await goLive(host, ana);
    const row = await rowOf(id, ana.member.id);
    expect(row).toMatchObject({ slot: 1, endedAt: null, endCause: null });
    expect(await role(id, ana.member.id)).toBe('GUEST');
    expect((await seat(id, ana.identity))?.kind).toBe('LIVE_PUBLISHER');
    expect(rooms.updateParticipant).toHaveBeenCalledWith(
      id,
      ana.identity,
      expect.objectContaining({
        permission: expect.objectContaining({ canPublish: true }),
        name: ana.member.nickname,
      }),
    );
    // The host hears the guests from now on.
    expect(rooms.updateParticipant).toHaveBeenCalledWith(
      id,
      expect.stringMatching(/^h_/),
      expect.objectContaining({ permission: expect.objectContaining({ canSubscribe: true }) }),
    );
    const list = await host.next((m) => m.type === 'guests' && (m.on as unknown[]).length === 1);
    expect((list.on as { id: string; viewerId: string }[])[0]).toMatchObject({ id: row.id });

    ana.send({ type: 'guest-back' });
    await ana.next((m) => m.type === 'guest-you' && m.state === 'viewer' && m.why === 'left');
    const closed = await rowOf(id, ana.member.id);
    expect(closed.endCause).toBe('LEFT');
    expect(closed.endedAt).not.toBeNull();
    expect(await role(id, ana.member.id)).toBe('VIEWER');
    expect((await seat(id, ana.identity))?.kind).toBe('LIVE_VIEWER');
    expect(rooms.updateParticipant).toHaveBeenLastCalledWith(
      id,
      ana.identity,
      expect.objectContaining({ permission: expect.objectContaining({ canPublish: false }) }),
    );
    expect(await openRows(id)).toEqual([]);
  });

  it('two people going for the last place: one gets it, the other is told it is full, the table says 3', async () => {
    const { id, host } = await onAir();
    for (let i = 0; i < 2; i += 1) await goLive(host, await watcher(id));
    const cleo = await watcher(id);
    const dan = await watcher(id);
    for (const person of [cleo, dan]) {
      person.send({ type: 'guest-ask' });
      const asks = await host.next(
        (m) =>
          m.type === 'guest-asks' &&
          (m.asks as { nickname: string }[]).some((a) => a.nickname === person.member.nickname),
      );
      const viewerId = (asks.asks as { viewerId: string; nickname: string }[]).find(
        (a) => a.nickname === person.member.nickname,
      )!.viewerId;
      host.send({ type: 'guest-accept', viewerId });
      await person.next((m) => m.type === 'guest-you' && m.state === 'offered');
    }
    const answers = Promise.all([outcome(cleo), outcome(dan)]);
    cleo.send({ type: 'guest-go' });
    dan.send({ type: 'guest-go' });
    const results = await answers;
    expect(results.filter((m) => m.type === 'guest-you')).toHaveLength(1);
    expect(results.filter((m) => m.type === 'error')).toHaveLength(1);

    const rows = await openRows(id);
    expect(rows.map((r) => r.slot)).toEqual([1, 2, 3]);
    const publishers = await prisma.sfuSeat.count({
      where: { room: id, releasedAt: null, kind: 'LIVE_PUBLISHER' },
    });
    // The host and three guests.
    expect(publishers).toBe(4);
  });

  it('a block between the host and a guest, made during the turn, ends it and removes the guest', async () => {
    const { id, host, hostMember } = await onAir();
    const ana = await watcher(id);
    await goLive(host, ana);
    // The block exists, as it does when its event is sent.
    await prisma.swipeBlock.create({
      data: { blockerId: hostMember.id, blockedId: ana.member.id },
    });
    app.get(AdultEvents).blocked.next({ a: hostMember.id, b: ana.member.id, sourceApp: 'SWIPE' });
    await vi.waitFor(async () => {
      expect((await rowOf(id, ana.member.id)).endCause).toBe('BLOCKED');
    });
    expect(await seat(id, ana.identity)).toBeNull();
    await vi.waitFor(() => expect(removed()).toContain(`${id}:${ana.identity}`));
    expect(await role(id, ana.member.id)).toBe('VIEWER');
    // It happened once: one closed row, no open one.
    expect(await prisma.swipeLiveGuest.count({ where: { streamId: id } })).toBe(1);
  });

  it('a block between a guest and a viewer removes the viewer; the guest stays on camera', async () => {
    const { id, host } = await onAir();
    const ana = await watcher(id);
    const bob = await watcher(id);
    await goLive(host, ana);
    await prisma.swipeBlock.create({
      data: { blockerId: bob.member.id, blockedId: ana.member.id },
    });
    app.get(AdultEvents).blocked.next({ a: bob.member.id, b: ana.member.id, sourceApp: 'SWIPE' });
    await vi.waitFor(() => expect(removed()).toContain(`${id}:${bob.identity}`));
    expect((await rowOf(id, ana.member.id)).endedAt).toBeNull();
    expect((await seat(id, ana.identity))?.kind).toBe('LIVE_PUBLISHER');
  });

  it('a person with a block with a guest gets a 404 for a ticket', async () => {
    const { id, host } = await onAir();
    const ana = await watcher(id);
    await goLive(host, ana);
    const cleo = await makeMember();
    await prisma.swipeBlock.create({ data: { blockerId: cleo.id, blockedId: ana.member.id } });
    const refused = await request(server()).post(`/v1/swipe/live/${id}/ticket`).set(cleo.auth);
    expect(refused.status).toBe(404);
    // Whoever has none gets in.
    await request(server())
      .post(`/v1/swipe/live/${id}/ticket`)
      .set((await makeMember()).auth)
      .expect(200);
  });

  it('a kick of a guest closes the turn "removed", frees the seat and removes them from the SFU', async () => {
    const { id, host } = await onAir();
    const ana = await watcher(id);
    await goLive(host, ana);
    const viewerId = (
      await host.next((m) => m.type === 'viewer-joined' && m.nickname === ana.member.nickname)
    ).viewerId;
    host.send({ type: 'kick', viewerId });
    await ana.next((m) => m.type === 'kicked');
    await vi.waitFor(async () => {
      expect((await rowOf(id, ana.member.id)).endCause).toBe('REMOVED');
    });
    expect(await seat(id, ana.identity)).toBeNull();
    await vi.waitFor(() => expect(removed()).toContain(`${id}:${ana.identity}`));
  });

  it('the host takes a guest off camera by the row, also when their chat socket is gone', async () => {
    const { id, host } = await onAir();
    const ana = await watcher(id);
    await goLive(host, ana);
    const row = await rowOf(id, ana.member.id);
    ana.ws.terminate();
    host.send({ type: 'guest-off', id: row.id });
    await vi.waitFor(async () => {
      expect((await rowOf(id, ana.member.id)).endCause).toBe('OFF');
    });
    expect((await seat(id, ana.identity))?.kind).toBe('LIVE_VIEWER');
    // The same row again changes nothing and is refused.
    host.send({ type: 'guest-off', id: row.id });
    await host.next((m) => m.type === 'error' && m.code === 'GUEST_REFUSED');
  });

  it('recovering with stage:true keeps the turn and the permission; any other ticket ends it and takes the old session out', async () => {
    const { id, host } = await onAir();
    const ana = await watcher(id);
    await goLive(host, ana);

    const recovered = await request(server())
      .post(`/v1/swipe/live/${id}/ticket`)
      .set(ana.member.auth)
      .send({ stage: true })
      .expect(200);
    expect(claims(recovered.body.livekit.token).video).toMatchObject({ canPublish: true });
    expect((await rowOf(id, ana.member.id)).endedAt).toBeNull();
    rooms.removeParticipant.mockClear();

    const plain = await request(server())
      .post(`/v1/swipe/live/${id}/ticket`)
      .set(ana.member.auth)
      .send({})
      .expect(200);
    expect(claims(plain.body.livekit.token).video).toMatchObject({ canPublish: false });
    expect((await rowOf(id, ana.member.id)).endCause).toBe('GONE');
    expect(removed()).toContain(`${id}:${ana.identity}`);
    expect(await role(id, ana.member.id)).toBe('VIEWER');
  });

  it('nobody publishes without an open turn: a guest token used after "back" is demoted and removed', async () => {
    const { id, host } = await onAir();
    const ana = await watcher(id);
    await goLive(host, ana);
    ana.send({ type: 'guest-back' });
    await ana.next((m) => m.type === 'guest-you' && m.state === 'viewer' && m.why === 'left');
    rooms.removeParticipant.mockClear();
    rooms.updateParticipant.mockClear();

    // The old guest token joins again, able to publish.
    await webhook(evt('participant_joined', id, ana.identity, true));
    await vi.waitFor(() => expect(removed()).toContain(`${id}:${ana.identity}`));
    expect(rooms.updateParticipant).toHaveBeenCalledWith(
      id,
      ana.identity,
      expect.objectContaining({ permission: expect.objectContaining({ canPublish: false }) }),
    );

    // And a track published by somebody with no turn.
    rooms.removeParticipant.mockClear();
    await webhook(evt('track_published', id, ana.identity));
    await vi.waitFor(() => expect(removed()).toContain(`${id}:${ana.identity}`));
    // The host's own phase was not touched by any of it.
    expect((await prisma.swipeLiveStream.findUniqueOrThrow({ where: { id } })).sfuPhase).toBe(
      'ON_AIR',
    );
  });

  it('the end of the Live closes every open row with the cause "ended"', async () => {
    const { id, host } = await onAir();
    const ana = await watcher(id);
    const bob = await watcher(id);
    await goLive(host, ana);
    await goLive(host, bob);
    await request(server()).post(`/v1/swipe/live/${id}/end`).set(host.member.auth).expect(204);
    const rows = await prisma.swipeLiveGuest.findMany({ where: { streamId: id } });
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.endCause === 'ENDED' && r.endedAt !== null)).toBe(true);
    expect(await role(id, ana.member.id)).toBe('VIEWER');
    expect(await openRows(id)).toEqual([]);
  });

  it('shows in the export, the admin list and the snapshot of a report', async () => {
    const admin = await makeMember(Role.ADMIN);
    const { id, host } = await onAir();
    const ana = await watcher(id);
    await goLive(host, ana);

    const adminList = await request(server())
      .get('/v1/admin/swipe/live')
      .set(admin.auth)
      .expect(200);
    const mine = adminList.body.items.find((s: { id: string }) => s.id === id);
    expect(mine.guests).toEqual([ana.member.nickname]);

    const watching = await watcher(id);
    await request(server())
      .post('/v1/swipe/reports')
      .set(watching.member.auth)
      .send({ liveId: id, reason: 'ILLEGAL', details: 'Something wrong' })
      .expect(204);
    const report = await prisma.swipeReport.findFirstOrThrow({
      where: { about: 'LIVE', reportedId: host.member.id },
      orderBy: { createdAt: 'desc' },
    });
    expect(report.liveSnapshot).toMatchObject({
      streamId: id,
      guests: [expect.objectContaining({ userId: ana.member.id, nickname: ana.member.nickname })],
    });

    // The turn under way is in the export too, with no end yet.
    const during = await request(server())
      .get('/v1/auth/me/export')
      .set(ana.member.auth)
      .expect(200);
    expect(during.body.swipe.liveGuestTurns).toEqual([
      expect.objectContaining({ liveId: id, cause: null, end: null }),
    ]);

    ana.send({ type: 'guest-back' });
    await vi.waitFor(async () => expect((await rowOf(id, ana.member.id)).endCause).toBe('LEFT'));
    const exported = await request(server())
      .get('/v1/auth/me/export')
      .set(ana.member.auth)
      .expect(200);
    expect(exported.body.swipe.liveGuestTurns).toEqual([
      expect.objectContaining({ liveId: id, cause: 'left', end: expect.any(String) }),
    ]);
    // The viewers' own export has none.
    const other = await request(server())
      .get('/v1/auth/me/export')
      .set(watching.member.auth)
      .expect(200);
    expect(other.body.swipe?.liveGuestTurns ?? []).toEqual([]);
  });
});

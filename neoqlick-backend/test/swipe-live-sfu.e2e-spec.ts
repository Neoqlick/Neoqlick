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
import { SWIPE_TERMS_VERSION } from '../src/modules/swipe/swipe.schemas.js';
import { SwipeLiveService } from '../src/modules/swipe/swipe-live.service.js';
import { SfuCapacityService } from '../src/common/sfu/sfu-capacity.service.js';
import { LIVEKIT_ROOMS } from '../src/common/sfu/sfu.providers.js';
import { SwipeLiveSfuRepository } from '../src/modules/swipe/swipe-live-sfu.repository.js';
import { SwipeLiveSfuService } from '../src/modules/swipe/swipe-live-sfu.service.js';
import { SwipeLiveStartService } from '../src/modules/swipe/swipe-live-start.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

/**
 * Swipe Live on the SFU against a real database with a fake room API (`RoomServiceClient`). The
 * webhook goes through the real `WebhookReceiver`, signed the way LiveKit signs it, so the raw body
 * and the `application/webhook+json` type are covered too. Case table: swipe-live-sfu.rules.ts.
 */

// The environment is validated when the application module is imported, so it is set before.
const { KEY, SECRET, LIVE_UNITS } = vi.hoisted(() => {
  const values = {
    KEY: 'e2e-livekit-key',
    SECRET: 'e2e-livekit-secret-e2e-livekit-secret',
    // Live's 60% of the 40 units below: a host takes 4, a viewer 1.
    LIVE_UNITS: 24,
  };
  process.env.LIVEKIT_URL = 'http://livekit.test:7880';
  process.env.LIVEKIT_PUBLIC_URL = 'wss://rtc.test';
  process.env.LIVEKIT_API_KEY = values.KEY;
  process.env.LIVEKIT_API_SECRET = values.SECRET;
  process.env.SFU_IDENTITY_KEY = 'e2e-sfu-identity-key-e2e-sfu-identity-key';
  process.env.SFU_BUDGET_UNITS = '40';
  return values;
});

const startBody = (sfu?: boolean) => ({
  title: 'On the SFU',
  audience: 'DECK',
  consent: true,
  ackScreenshots: true,
  ...(sfu === undefined ? {} : { sfu }),
});

type Member = { id: string; nickname: string; auth: { Authorization: string } };

function claims(jwt: string) {
  return JSON.parse(Buffer.from(jwt.split('.')[1]!, 'base64url').toString()) as {
    sub: string;
    exp: number;
    nbf: number;
    video: Record<string, unknown>;
  };
}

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

describe('Swipe Live on the SFU (e2e)', () => {
  const tag = randomUUID().slice(0, 8);
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let jwt: JwtService;
  let live: SwipeLiveService;
  let baseWsUrl: string;
  let seq = 0;
  let eventSeq = 0;

  const rooms = {
    createRoom: vi.fn(),
    deleteRoom: vi.fn(),
    removeParticipant: vi.fn(),
    updateParticipant: vi.fn(),
    listRooms: vi.fn(),
    listParticipants: vi.fn(),
  };
  const server = () => app.getHttpServer();
  const eventId = () => `EV_${tag}_${(eventSeq += 1)}`;

  async function makeMember(role: Role = Role.CLIENT): Promise<Member> {
    seq += 1;
    const nickname = `sf_${tag}_${seq}`;
    const user = await prisma.user.create({
      data: {
        email: `e2e-sfu-${seq}-${tag}@neoqlick.test`,
        name: `Sfu ${seq}`,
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
      .send(startBody(true))
      .expect(201);
    expect(res.body.sfu).toBe(true);
    return res.body.id as string;
  }

  function ticket(member: Member, streamId: string) {
    return request(server()).post(`/v1/swipe/live/${streamId}/ticket`).set(member.auth);
  }

  /**
   * Posts a webhook signed like LiveKit signs it (the JWT carries the body's SHA-256). Returns
   * something to `.expect(status)` on, as supertest does.
   */
  function webhook(
    event: Record<string, unknown>,
    over: { tamper?: boolean; sign?: boolean; type?: string } = {},
  ) {
    const send = async () => {
      const body = JSON.stringify(event);
      const at = new AccessToken(KEY, SECRET);
      at.sha256 = createHash('sha256').update(body).digest('base64');
      const auth = over.sign === false ? 'not-a-token' : await at.toJwt();
      return request(server())
        .post('/v1/internal/livekit/webhook')
        .set('Content-Type', over.type ?? 'application/webhook+json')
        .set('Authorization', auth)
        .send(over.tamper ? body.replace('participant', 'participan7') : body);
    };
    return {
      expect: async (status: number) => {
        const res = await send();
        expect(res.status).toBe(status);
        return res;
      },
    };
  }

  const evt = (
    kind: string,
    room: string,
    over: {
      identity?: string;
      sid?: string;
      created?: number;
      at?: number;
      id?: string;
      replaced?: boolean;
    } = {},
  ) => ({
    event: kind,
    id: over.id ?? eventId(),
    createdAt: String(over.at ?? 2_000),
    room: { sid: over.sid ?? 'RM_1', name: room, creationTime: String(over.created ?? 1_000) },
    ...(over.identity
      ? {
          participant: {
            identity: over.identity,
            ...(over.replaced ? { disconnectReason: 'DUPLICATE_IDENTITY' } : {}),
          },
        }
      : {}),
  });

  const row = (id: string) => prisma.swipeLiveStream.findUniqueOrThrow({ where: { id } });
  const makeMatch = async (a: Member, b: Member) => {
    const [userAId, userBId] = a.id < b.id ? [a.id, b.id] : [b.id, a.id];
    await prisma.swipeMatch.create({ data: { userAId, userBId } });
  };
  const entries = (userId: string, liveId: string) =>
    prisma.notification.findMany({
      where: {
        userId,
        app: 'SWIPE',
        kind: 'LIVE_STARTED',
        data: { path: ['liveId'], equals: liveId },
      },
    });
  const attendance = (streamId: string, userId: string) =>
    prisma.swipeLiveAttendance.findUnique({ where: { streamId_userId: { streamId, userId } } });
  const seat = (room: string, identity: string) =>
    prisma.sfuSeat.findFirst({ where: { room, identity, releasedAt: null } });
  /** Takes Live's units that are free, but for `left` of them. */
  async function leaveUnits(left: number): Promise<void> {
    const held = await prisma.sfuSeat.aggregate({
      _sum: { units: true },
      where: { releasedAt: null },
    });
    const take = LIVE_UNITS - (held._sum.units ?? 0) - left;
    const people = Array.from({ length: take }, (_, i) => `v_filler_${i}`);
    expect(
      await app
        .get(SfuCapacityService)
        .reserveAll(`filler_${tag}`, people, 'LIVE_VIEWER', new Date()),
    ).toBe(true);
  }
  const removed = () =>
    rooms.removeParticipant.mock.calls.map((call) => `${String(call[0])}:${String(call[1])}`);
  /**
   * The producer works in the background: wait until `expected` have their entry, then a moment
   * more for whoever must not get one (they are told in the same rounds).
   */
  const settled = async (id: string, expected: Member[]) => {
    const until = Date.now() + 8_000;
    for (;;) {
      const counts = await Promise.all(expected.map((person) => entries(person.id, id)));
      if (counts.every((found) => found.length > 0) || Date.now() > until) break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    await new Promise((resolve) => setTimeout(resolve, 400));
  };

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
    live = app.get(SwipeLiveService);
  });

  beforeEach(async () => {
    // Capacity is global: the Lives of the tests before this one must not hold slots.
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

  // ---- Start (K1 to K3) ------------------------------------------------------------------------

  it('K3 and K2: a start without the SFU is a mesh row; a failing room ends the row sfu-error with 503', async () => {
    const mesh = await makeMember();
    const meshStart = await request(server())
      .post('/v1/swipe/live')
      .set(mesh.auth)
      .send(startBody())
      .expect(201);
    expect(meshStart.body.sfu).toBe(false);
    expect((await row(meshStart.body.id)).sfuRoom).toBeNull();
    expect(rooms.createRoom).not.toHaveBeenCalled();
    // A mesh row's ticket carries no SFU token and keeps its ICE servers' shape.
    const meshTicket = await ticket(mesh, meshStart.body.id).expect(200);
    expect(meshTicket.body.livekit).toBeUndefined();
    await request(server())
      .post(`/v1/swipe/live/${meshStart.body.id}/end`)
      .set(mesh.auth)
      .expect(204);
    expect(rooms.deleteRoom).not.toHaveBeenCalled();

    const host = await makeMember();
    rooms.createRoom.mockRejectedValue(new Error('livekit down'));
    const failed = await request(server())
      .post('/v1/swipe/live')
      .set(host.auth)
      .send(startBody(true))
      .expect(503);
    expect(failed.body.code).toBe('LIVE_UNAVAILABLE');
    const ended = await prisma.swipeLiveStream.findFirstOrThrow({ where: { hostId: host.id } });
    expect(ended.status).toBe('ENDED');
    expect(ended.endReason).toBe('sfu-error');
    // The host is not stuck: they can start again.
    rooms.createRoom.mockResolvedValue({ sid: 'RM_1', creationTime: 1_000n });
    await startSfu(host);
  });

  it('an SFU start names the room with the Live, is STARTING and keeps the sid it got', async () => {
    const host = await makeMember();
    const id = await startSfu(host);
    expect(rooms.createRoom).toHaveBeenCalledWith(expect.objectContaining({ name: id }));
    const stored = await row(id);
    expect(stored.sfuRoom).toBe(id);
    expect(stored.sfuPhase).toBe('STARTING');
    expect(stored.sfuSid).toBe('RM_1');
  });

  // ---- Tokens (K4 to K8) ------------------------------------------------------------------------

  it('K4: the host ticket returns the WebSocket ticket and an SFU token; a new one has the same identity', async () => {
    const host = await makeMember();
    const id = await startSfu(host);

    const first = await ticket(host, id).expect(200);
    expect(first.body.role).toBe('host');
    expect(first.body.ticket).toEqual(expect.any(String));
    expect(first.body.iceServers).toBeUndefined();
    expect(first.body.iceTransportPolicy).toBeUndefined();
    expect(first.body.livekit.url).toBe('wss://rtc.test');
    const a = claims(first.body.livekit.token);
    expect(a.sub).toMatch(/^h_/);
    expect(a.exp - a.nbf).toBe(120);
    expect(a.video).toMatchObject({ canPublish: true, canPublishData: false, canSubscribe: false });
    expect((await row(id)).hostIdentity).toBe(a.sub);
    expect(removed()).toEqual([]);

    const second = await ticket(host, id).expect(200);
    const b = claims(second.body.livekit.token);
    expect(b.sub).toBe(a.sub);
    expect((await row(id)).hostIdentity).toBe(a.sub);
    expect(removed()).toEqual([]);
    expect(await prisma.sfuSeat.count({ where: { room: id, releasedAt: null } })).toBe(1);
    expect((await seat(id, a.sub))?.kind).toBe('LIVE_PUBLISHER');
  });

  it('K8: a viewer token subscribes only and is hidden; a second token is of the same identity and seat', async () => {
    const host = await makeMember();
    const viewer = await makeMember();
    const id = await startSfu(host);

    const first = await ticket(viewer, id).expect(200);
    const a = claims(first.body.livekit.token);
    expect(a.sub).toMatch(/^v_/);
    expect(a.video).toMatchObject({
      canPublish: false,
      canSubscribe: true,
      canPublishData: false,
      hidden: true,
    });
    expect((await attendance(id, viewer.id))?.identity).toBe(a.sub);

    const second = await ticket(viewer, id).expect(200);
    const b = claims(second.body.livekit.token);
    expect(b.sub).toBe(a.sub);
    expect((await attendance(id, viewer.id))?.identity).toBe(a.sub);
    expect(removed()).toEqual([]);
    expect(await prisma.sfuSeat.count({ where: { room: id, identity: a.sub } })).toBe(1);
  });

  it('K7: watching another Live removes the person from the first and moves the seat', async () => {
    const hostA = await makeMember();
    const hostB = await makeMember();
    const viewer = await makeMember();
    const a = await startSfu(hostA);
    const b = await startSfu(hostB);
    const inA = claims((await ticket(viewer, a).expect(200)).body.livekit.token).sub;
    const inB = claims((await ticket(viewer, b).expect(200)).body.livekit.token).sub;
    expect(removed()).toEqual([`${a}:${inA}`]);
    expect(await seat(a, inA)).toBeNull();
    expect((await seat(b, inB))?.units).toBe(1);

    // The last unit of the budget is theirs: they can still go back, and a full move changes nothing.
    await leaveUnits(0);
    await ticket(viewer, a).expect(200);
    expect(await seat(b, inB)).toBeNull();
  });

  it('K5: not visible is 404', async () => {
    const host = await makeMember();
    const viewer = await makeMember();
    const id = await startSfu(host);
    await prisma.swipeBlock.create({ data: { blockerId: host.id, blockedId: viewer.id } });
    expect((await ticket(viewer, id)).status).toBe(404);
  });

  it('K6: a Live has no viewer cap of its own: only the budget says 503 LIVE_CAPACITY', async () => {
    const host = await makeMember();
    const id = await startSfu(host);
    // More viewers than the mesh ever let in, all in one Live, asking at once.
    const viewers = await Promise.all(Array.from({ length: 15 }, () => makeMember()));
    await leaveUnits(12);
    await ticket(viewers[0]!, id).expect(200);
    const results = await Promise.all(viewers.slice(1).map((viewer) => ticket(viewer, id)));
    const busy = results.filter((res) => res.status === 503);
    expect(results.filter((res) => res.status === 200)).toHaveLength(11);
    expect(busy).toHaveLength(3);
    expect(busy.every((res) => res.body.code === 'LIVE_CAPACITY')).toBe(true);
    // A refusal leaves nothing behind.
    expect(await prisma.swipeLiveAttendance.count({ where: { streamId: id } })).toBe(12);

    // A person who already has a seat is not counted twice when they ask again.
    await ticket(viewers[0]!, id).expect(200);
    await request(server()).post(`/v1/swipe/live/${id}/end`).set(host.auth).expect(204);
    // The end frees every seat of the Live.
    await vi.waitFor(async () =>
      expect(await prisma.sfuSeat.count({ where: { room: id, releasedAt: null } })).toBe(0),
    );
  });

  it('K6 and K7: a viewer who finds the budget full stays in the Live they were in', async () => {
    const [first, second] = [
      await startSfu(await makeMember()),
      await startSfu(await makeMember()),
    ];
    const viewer = await makeMember();
    const identity = claims((await ticket(viewer, first).expect(200)).body.livekit.token).sub;
    // Someone else holds more than Live's share: even the person's own unit does not fit elsewhere.
    await prisma.sfuSeat.create({
      data: {
        room: `filler_${tag}`,
        identity: 'v_whale',
        kind: 'LIVE_VIEWER',
        units: 40,
        expiresAt: new Date(Date.now() + 60_000),
      },
    });
    const refused = await ticket(viewer, second);
    expect(refused.status).toBe(503);
    expect(refused.body.code).toBe('LIVE_CAPACITY');
    expect(await seat(first, identity)).not.toBeNull();
    expect(await attendance(second, viewer.id)).toBeNull();
    expect(removed()).toEqual([]);
  });

  it('K14: no seat for the host ends the row sfu-error with 503 LIVE_CAPACITY, and they can try again', async () => {
    const host = await makeMember();
    await leaveUnits(3);
    const res = await request(server()).post('/v1/swipe/live').set(host.auth).send(startBody(true));
    expect(res.status).toBe(503);
    expect(res.body.code).toBe('LIVE_CAPACITY');
    expect(rooms.createRoom).not.toHaveBeenCalled();
    const stored = await prisma.swipeLiveStream.findFirstOrThrow({ where: { hostId: host.id } });
    expect(stored.status).toBe('ENDED');
    expect(stored.endReason).toBe('sfu-error');

    await prisma.sfuSeat.deleteMany({});
    await startSfu(host);
  });

  // ---- Webhook (W1 to W25) ----------------------------------------------------------------------

  it('rejects an unsigned call, a wrong signature and a tampered body with 401, and writes nothing', async () => {
    const host = await makeMember();
    const id = await startSfu(host);
    const joined = evt('participant_joined', id, { identity: 'v_x' });
    await webhook(joined, { sign: false }).expect(401);
    await webhook(joined, { tamper: true }).expect(401);
    await request(server())
      .post('/v1/internal/livekit/webhook')
      .set('Content-Type', 'application/webhook+json')
      .send(JSON.stringify(joined))
      .expect(401);
    expect(await prisma.swipeLiveSfuEvent.count({ where: { id: joined.id } })).toBe(0);
    expect(rooms.removeParticipant).not.toHaveBeenCalled();
  });

  it('accepts the signed call as application/webhook+json and as application/json', async () => {
    const host = await makeMember();
    const id = await startSfu(host);
    expect(
      (await webhook(evt('room_started', id), { type: 'application/webhook+json' }).expect(204))
        .status,
    ).toBe(204);
    await webhook(evt('room_started', id), { type: 'application/json' }).expect(204);
  });

  it('a signed event of a room that is not a Live (vc_, vg_, ac_) is answered 204 and touches no Live', async () => {
    for (const room of ['vc_pair', 'vg_group', 'ac_call']) {
      const event = evt('participant_joined', room, { identity: 'p_stranger' });
      await webhook(event).expect(204);
      expect(await prisma.swipeLiveSfuEvent.count({ where: { id: event.id } })).toBe(0);
    }
    expect(rooms.removeParticipant).not.toHaveBeenCalled();
    expect(rooms.deleteRoom).not.toHaveBeenCalled();
  });

  it('W3, W8 to W9, W15, W19: the host joins, publishes, leaves and comes back', async () => {
    const host = await makeMember();
    const id = await startSfu(host);
    const hostIdentity = claims((await ticket(host, id).expect(200)).body.livekit.token).sub;
    expect((await row(id)).sfuPhase).toBe('STARTING');

    await webhook(evt('participant_joined', id, { identity: hostIdentity, at: 2_001 })).expect(204);
    expect((await row(id)).sfuPhase).toBe('STARTING');
    await webhook(evt('track_published', id, { identity: hostIdentity, at: 2_002 })).expect(204);
    expect((await row(id)).sfuPhase).toBe('ON_AIR');
    await webhook(evt('participant_left', id, { identity: hostIdentity, at: 2_003 })).expect(204);
    expect((await row(id)).sfuPhase).toBe('HOST_AWAY');
    // Away, the host keeps the seat for the grace.
    expect((await seat(id, hostIdentity))?.joinedAt).not.toBeNull();
    await webhook(evt('participant_joined', id, { identity: hostIdentity, at: 2_004 })).expect(204);
    expect((await row(id)).sfuPhase).toBe('ON_AIR');
    expect(rooms.removeParticipant).not.toHaveBeenCalled();
  });

  it('W14, W17, W7: a viewer joins and leaves, and an older event does not undo a newer one', async () => {
    const host = await makeMember();
    const viewer = await makeMember();
    const id = await startSfu(host);
    const identity = claims((await ticket(viewer, id).expect(200)).body.livekit.token).sub;

    await webhook(evt('participant_joined', id, { identity, at: 2_010 })).expect(204);
    expect((await attendance(id, viewer.id))?.connected).toBe(true);
    expect((await seat(id, identity))?.joinedAt).not.toBeNull();
    await webhook(evt('participant_left', id, { identity, at: 2_020 })).expect(204);
    expect((await attendance(id, viewer.id))?.connected).toBe(false);
    expect(await seat(id, identity)).toBeNull();
    // A join of second 2_015 arrives late: it is older than the leave of 2_020.
    await webhook(evt('participant_joined', id, { identity, at: 2_015 })).expect(204);
    expect((await attendance(id, viewer.id))?.connected).toBe(false);
    expect(rooms.removeParticipant).not.toHaveBeenCalled();
  });

  it('W25: a session replaced by a newer one of the same person changes nothing', async () => {
    const host = await makeMember();
    const viewer = await makeMember();
    const id = await startSfu(host);
    const hostIdentity = claims((await ticket(host, id).expect(200)).body.livekit.token).sub;
    const identity = claims((await ticket(viewer, id).expect(200)).body.livekit.token).sub;
    await webhook(evt('track_published', id, { identity: hostIdentity, at: 2_021 })).expect(204);
    await webhook(evt('participant_joined', id, { identity, at: 2_021 })).expect(204);
    for (const who of [hostIdentity, identity]) {
      await webhook(
        evt('participant_left', id, { identity: who, at: 2_022, replaced: true }),
      ).expect(204);
    }
    expect((await row(id)).sfuPhase).toBe('ON_AIR');
    expect((await attendance(id, viewer.id))?.connected).toBe(true);
    expect(await seat(id, identity)).not.toBeNull();
  });

  it('is idempotent by event id: a repeated join is applied (and its removal made) once', async () => {
    const host = await makeMember();
    const id = await startSfu(host);
    const stranger = evt('participant_joined', id, { identity: 'v_stranger', at: 2_030 });
    await webhook(stranger).expect(204);
    await webhook(stranger).expect(204);
    await webhook(stranger).expect(204);
    expect(removed()).toEqual([`${id}:v_stranger`]);
    expect(await prisma.swipeLiveSfuEvent.count({ where: { id: stranger.id } })).toBe(1);
  });

  it('W10, W11: an unknown identity, and an old host identity, are removed', async () => {
    const host = await makeMember();
    const id = await startSfu(host);
    await ticket(host, id).expect(200);
    await webhook(evt('participant_joined', id, { identity: 'v_unknown', at: 2_040 })).expect(204);
    await webhook(evt('participant_joined', id, { identity: 'h_old', at: 2_041 })).expect(204);
    expect(removed()).toEqual([`${id}:v_unknown`, `${id}:h_old`]);
  });

  it('W12, W13: a kicked identity and one blocked by the host are removed when they join', async () => {
    const host = await makeMember();
    const kicked = await makeMember();
    const blocked = await makeMember();
    const id = await startSfu(host);
    const kickedIdentity = claims((await ticket(kicked, id).expect(200)).body.livekit.token).sub;
    const blockedIdentity = claims((await ticket(blocked, id).expect(200)).body.livekit.token).sub;
    await prisma.swipeLiveAttendance.update({
      where: { streamId_userId: { streamId: id, userId: kicked.id } },
      data: { kickedAt: new Date() },
    });
    await prisma.swipeBlock.create({ data: { blockerId: blocked.id, blockedId: host.id } });

    await webhook(evt('participant_joined', id, { identity: kickedIdentity, at: 2_050 })).expect(
      204,
    );
    await webhook(evt('participant_joined', id, { identity: blockedIdentity, at: 2_051 })).expect(
      204,
    );
    expect(removed()).toEqual([`${id}:${kickedIdentity}`, `${id}:${blockedIdentity}`]);
    expect((await attendance(id, kicked.id))?.connected).toBe(false);
    expect((await attendance(id, blocked.id))?.connected).toBe(false);
  });

  it('W2 and W3: an event of an older room is ignored, a newer room is adopted and clears the connected', async () => {
    const host = await makeMember();
    const viewer = await makeMember();
    const id = await startSfu(host);
    const identity = claims((await ticket(viewer, id).expect(200)).body.livekit.token).sub;
    await webhook(evt('participant_joined', id, { identity, at: 2_060 })).expect(204);
    expect((await attendance(id, viewer.id))?.connected).toBe(true);

    // An event of an older room (created before the stored one) changes nothing.
    await webhook(
      evt('participant_left', id, { identity, sid: 'RM_old', created: 500, at: 2_061 }),
    ).expect(204);
    expect((await attendance(id, viewer.id))?.connected).toBe(true);
    expect((await row(id)).sfuSid).toBe('RM_1');

    // The room was recreated: a newer sid is adopted and nobody is connected until they join again.
    await webhook(evt('room_started', id, { sid: 'RM_2', created: 3_000, at: 3_000 })).expect(204);
    const adopted = await row(id);
    expect(adopted.sfuSid).toBe('RM_2');
    expect((await attendance(id, viewer.id))?.connected).toBe(false);
  });

  it('W22: room_finished while LIVE sends the host away, and the host token recreates the room', async () => {
    const host = await makeMember();
    const id = await startSfu(host);
    await ticket(host, id).expect(200);
    const hostIdentity = (await row(id)).hostIdentity!;
    await webhook(evt('track_published', id, { identity: hostIdentity, at: 2_071 })).expect(204);
    expect((await row(id)).sfuPhase).toBe('ON_AIR');
    await webhook(evt('room_finished', id, { at: 2_080 })).expect(204);
    expect((await row(id)).sfuPhase).toBe('HOST_AWAY');
    expect((await row(id)).status).toBe('LIVE');

    rooms.createRoom.mockClear();
    await ticket(host, id).expect(200);
    expect(rooms.createRoom).toHaveBeenCalledWith(expect.objectContaining({ name: id }));
  });

  it('W4, W5, W6: events for an ended row remove a late join and delete a reborn room', async () => {
    const host = await makeMember();
    const id = await startSfu(host);
    await request(server()).post(`/v1/swipe/live/${id}/end`).set(host.auth).expect(204);
    await webhook(evt('participant_joined', id, { identity: 'v_late', at: 2_090 })).expect(204);
    expect(removed()).toEqual([`${id}:v_late`]);
    rooms.deleteRoom.mockClear();
    await webhook(evt('room_started', id, { at: 2_091 })).expect(204);
    expect(rooms.deleteRoom).toHaveBeenCalledWith(id);
    const before = removed().length;
    await webhook(evt('participant_left', id, { identity: 'v_late', at: 2_092 })).expect(204);
    expect(removed()).toHaveLength(before);
    expect((await row(id)).status).toBe('ENDED');
  });

  it('W1: a room that is not a Live of ours, or a Live without sfuRoom, is ignored', async () => {
    const mesh = await makeMember();
    const meshId = (
      await request(server()).post('/v1/swipe/live').set(mesh.auth).send(startBody()).expect(201)
    ).body.id as string;
    await webhook(evt('participant_joined', meshId, { identity: 'v_a' })).expect(204);
    await webhook(evt('participant_joined', 'someone-elses-room', { identity: 'v_a' })).expect(204);
    await webhook(evt('participant_joined', randomUUID(), { identity: 'v_a' })).expect(204);
    expect(rooms.removeParticipant).not.toHaveBeenCalled();
    await request(server()).post(`/v1/swipe/live/${meshId}/end`).set(mesh.auth).expect(204);
  });

  // ---- The room (protocol 2) -------------------------------------------------------------------

  /** Takes a ticket and joins the room as a page of the new protocol. */
  async function enter(member: Member, id: string) {
    const t = await ticket(member, id).expect(200);
    const socket = await openWs(baseWsUrl);
    socket.ws.send(JSON.stringify({ type: 'auth', ticket: t.body.ticket, v: 2 }));
    const ready = await socket.next((m) => m.type === 'ready');
    return {
      ...socket,
      ready,
      send: (m: Record<string, unknown>) => socket.ws.send(JSON.stringify(m)),
    };
  }

  it('starts with no title: missing or blank is stored as an empty string, and the card has it', async () => {
    const host = await makeMember();
    const body = { audience: 'DECK', consent: true, ackScreenshots: true, sfu: true };
    const started = await request(server())
      .post('/v1/swipe/live')
      .set(host.auth)
      .send(body)
      .expect(201);
    expect(started.body.title).toBe('');
    expect((await row(started.body.id as string)).title).toBe('');
    await request(server())
      .post(`/v1/swipe/live/${started.body.id as string}/end`)
      .set(host.auth)
      .expect(204);

    const blank = await request(server())
      .post('/v1/swipe/live')
      .set(host.auth)
      .send({ ...body, title: '   ' })
      .expect(201);
    expect(blank.body.title).toBe('');
    const list = await request(server()).get('/v1/swipe/live').set(host.auth).expect(200);
    expect(list.body.items.find((item: { id: string }) => item.id === blank.body.id).title).toBe(
      '',
    );
  });

  it('a block between two viewers keeps comments, hearts and the pin apart; the pin, hearts and the switch work', async () => {
    const host = await makeMember();
    const a = await makeMember();
    const b = await makeMember();
    const c = await makeMember();
    await prisma.swipeBlock.create({ data: { blockerId: a.id, blockedId: b.id } });
    const id = await startSfu(host);
    const hostWs = await enter(host, id);
    expect(hostWs.ready).toMatchObject({ v: 2, pinned: null, commentsOn: true });
    const aWs = await enter(a, id);
    const bWs = await enter(b, id);
    const cWs = await enter(c, id);
    try {
      // Comments: b never gets a's, but gets c's, which came later.
      aWs.send({ type: 'comment', text: 'hello from a' });
      cWs.send({ type: 'comment', text: 'hello from c' });
      const fromA = await hostWs.next((m) => m.type === 'comment' && m.text === 'hello from a');
      expect((await bWs.next((m) => m.type === 'comment')).text).toBe('hello from c');

      // Hearts carry no name or id; the sender's own and the blocked person's are not counted.
      aWs.send({ type: 'hearts', n: 3 });
      expect(await hostWs.next((m) => m.type === 'hearts')).toEqual({ type: 'hearts', n: 3 });
      expect(await cWs.next((m) => m.type === 'hearts')).toEqual({ type: 'hearts', n: 3 });
      cWs.send({ type: 'hearts', n: 1 });
      expect(await bWs.next((m) => m.type === 'hearts')).toEqual({ type: 'hearts', n: 1 });
      expect(await aWs.next((m) => m.type === 'hearts')).toEqual({ type: 'hearts', n: 1 });

      // The pin: for everybody but whoever has a block with its author.
      hostWs.send({ type: 'pin', commentId: fromA.id });
      expect((await cWs.next((m) => m.type === 'pinned')).comment).toMatchObject({
        id: fromA.id,
        text: 'hello from a',
        from: { nickname: a.nickname, isHost: false },
      });
      expect(await bWs.next((m) => m.type === 'pinned')).toEqual({ type: 'pinned', comment: null });
      hostWs.send({ type: 'pin', commentId: randomUUID() });
      expect((await hostWs.next((m) => m.type === 'error')).code).toBe('COMMENT_GONE');
      const late = await enter(await makeMember(), id);
      expect((late.ready.pinned as { text: string }).text).toBe('hello from a');
      late.ws.close();

      // The switch: stored, told to everybody, and a comment is refused for anyone.
      hostWs.send({ type: 'comments', on: false });
      expect(await cWs.next((m) => m.type === 'comments')).toEqual({ type: 'comments', on: false });
      cWs.send({ type: 'comment', text: 'too late' });
      expect((await cWs.next((m) => m.type === 'error')).code).toBe('COMMENTS_OFF');
      await vi.waitFor(async () => expect((await row(id)).commentsOn).toBe(false));
      const again = await enter(c, id);
      expect(again.ready).toMatchObject({ commentsOn: false });
      expect((again.ready.pinned as { text: string }).text).toBe('hello from a');
      again.ws.close();
    } finally {
      for (const socket of [hostWs, aWs, bWs, cWs]) socket.ws.close();
    }
  });

  it('announces a join once per person: not for a second tab or a return, and one gathered line for a crowd', async () => {
    const host = await makeMember();
    const a = await makeMember();
    const b = await makeMember();
    const id = await startSfu(host);
    const hostWs = await enter(host, id);
    const sockets = [hostWs];
    try {
      sockets.push(await enter(a, id));
      expect(await hostWs.next((m) => m.type === 'joined')).toEqual({
        type: 'joined',
        names: [a.nickname],
        others: 0,
      });
      // A second tab of a, then b: only b is new, and his line is the next one.
      sockets.push(await enter(a, id));
      sockets.push(await enter(b, id));
      expect(await hostWs.next((m) => m.type === 'joined')).toEqual({
        type: 'joined',
        names: [b.nickname],
        others: 0,
      });
      // A return after leaving is no join either: nobody is told while we wait out a window.
      sockets.pop()?.ws.close();
      sockets.push(await enter(b, id));
      await new Promise((resolve) => setTimeout(resolve, 1_200));
      const c = await makeMember();
      sockets.push(await enter(c, id));
      expect(await hostWs.next((m) => m.type === 'joined')).toEqual({
        type: 'joined',
        names: [c.nickname],
        others: 0,
      });
      expect(await prisma.swipeLiveAttendance.count({ where: { streamId: id } })).toBe(3);
    } finally {
      for (const socket of sockets) socket.ws.close();
    }
  });

  // ---- Moderation (K9 to K11) -------------------------------------------------------------------

  it('K9: the host kicks over the WebSocket: removed and revoked, stored, and 403 on a new ticket', async () => {
    const host = await makeMember();
    const viewer = await makeMember();
    const id = await startSfu(host);
    const hostTicket = await ticket(host, id).expect(200);
    const viewerTicket = await ticket(viewer, id).expect(200);
    const viewerIdentity = claims(viewerTicket.body.livekit.token).sub;

    const hostWs = await openWs(baseWsUrl);
    const viewerWs = await openWs(baseWsUrl);
    try {
      hostWs.ws.send(JSON.stringify({ type: 'auth', ticket: hostTicket.body.ticket }));
      await hostWs.next((m) => m.type === 'ready');
      viewerWs.ws.send(JSON.stringify({ type: 'auth', ticket: viewerTicket.body.ticket }));
      const joined = await hostWs.next((m) => m.type === 'viewer-joined');
      await viewerWs.next((m) => m.type === 'ready');

      hostWs.ws.send(JSON.stringify({ type: 'kick', viewerId: joined.viewerId }));
      await viewerWs.next((m) => m.type === 'kicked');
      const until = Date.now() + 4_000;
      while (Date.now() < until && !removed().includes(`${id}:${viewerIdentity}`)) {
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      expect(removed()).toContain(`${id}:${viewerIdentity}`);
      expect((await attendance(id, viewer.id))?.kickedAt).not.toBeNull();
      await vi.waitFor(async () => expect(await seat(id, viewerIdentity)).toBeNull());
      // The host's own session does not close the room: the SFU is not told to delete it.
      expect(rooms.deleteRoom).not.toHaveBeenCalled();
    } finally {
      hostWs.ws.close();
      viewerWs.ws.close();
    }
    await ticket(viewer, id).expect(403);
  });

  it('K10: a block between host and viewer removes the viewer from the room', async () => {
    const host = await makeMember();
    const viewer = await makeMember();
    const id = await startSfu(host);
    const identity = claims((await ticket(viewer, id).expect(200)).body.livekit.token).sub;
    app.get(AdultEvents).blocked.next({ a: viewer.id, b: host.id, sourceApp: 'SWIPE' });
    const until = Date.now() + 4_000;
    while (Date.now() < until && !removed().includes(`${id}:${identity}`)) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    expect(removed()).toContain(`${id}:${identity}`);
  });

  it('K10: a viewer who loses standing leaves every room they are in', async () => {
    const host = await makeMember();
    const viewer = await makeMember();
    const id = await startSfu(host);
    const identity = claims((await ticket(viewer, id).expect(200)).body.livekit.token).sub;
    app.get(AdultEvents).standing.next({ userId: viewer.id, scope: 'ALL', cause: 'SUSPENDED' });
    const until = Date.now() + 4_000;
    while (Date.now() < until && !removed().includes(`${id}:${identity}`)) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    expect(removed()).toContain(`${id}:${identity}`);
  });

  it('K11: the host, the team and a report each end the Live and delete its room', async () => {
    const admin = await makeMember(Role.ADMIN);
    const host = await makeMember();
    const viewer = await makeMember();

    const byHost = await startSfu(host);
    await request(server()).post(`/v1/swipe/live/${byHost}/end`).set(host.auth).expect(204);
    await vi.waitFor(() => expect(rooms.deleteRoom).toHaveBeenCalledWith(byHost));

    const byTeam = await startSfu(host);
    await request(server())
      .post(`/v1/admin/swipe/live/${byTeam}/end`)
      .set(admin.auth)
      .send({ reason: 'Rule breach' })
      .expect(204);
    await vi.waitFor(() => expect(rooms.deleteRoom).toHaveBeenCalledWith(byTeam));
    expect((await row(byTeam)).status).toBe('ENDED_BY_TEAM');

    // A report ends it too, and the attendance that makes it possible is the database's.
    const byReport = await startSfu(host);
    await request(server())
      .post('/v1/swipe/reports')
      .set(viewer.auth)
      .send({ liveId: byReport, reason: 'MINOR', details: 'Suspected minor' })
      .expect(404);
    await ticket(viewer, byReport).expect(200);
    await request(server())
      .post('/v1/swipe/reports')
      .set(viewer.auth)
      .send({ liveId: byReport, reason: 'MINOR', details: 'Suspected minor' })
      .expect(204);
    expect((await row(byReport)).status).toBe('ENDED_BY_TEAM');
    await vi.waitFor(() => expect(rooms.deleteRoom).toHaveBeenCalledWith(byReport));
  });

  // ---- Reconcile and the clock (K12, K13, T1, T2, T4) ------------------------------------------

  it('K12 and T2: a Live on air without a room goes HOST_AWAY and, after 60 s, ends host-left', async () => {
    const host = await makeMember();
    const id = await startSfu(host);
    await prisma.swipeLiveStream.update({ where: { id }, data: { sfuPhase: 'ON_AIR' } });
    const now = new Date();
    rooms.listRooms.mockResolvedValue([]);
    await live.sweep(now);
    const away = await row(id);
    expect(away.sfuPhase).toBe('HOST_AWAY');
    expect(away.status).toBe('LIVE');

    await live.sweep(new Date(now.getTime() + 30_000));
    expect((await row(id)).status).toBe('LIVE');
    await live.sweep(new Date(now.getTime() + 61_000));
    const ended = await row(id);
    expect(ended.status).toBe('ENDED');
    expect(ended.endReason).toBe('host-left');
  });

  it('T1: a Live whose host never published ends host-never-connected after 60 s', async () => {
    const host = await makeMember();
    const id = await startSfu(host);
    rooms.listRooms.mockResolvedValue([{ name: id, sid: 'RM_1', creationTime: 1_000n }]);
    await live.sweep(new Date(Date.now() + 30_000));
    expect((await row(id)).status).toBe('LIVE');
    await live.sweep(new Date(Date.now() + 61_000));
    expect((await row(id)).endReason).toBe('host-never-connected');
  });

  it('K13: a room with no Live behind it is deleted, and one that is not ours is left alone', async () => {
    const orphan = randomUUID();
    rooms.listRooms.mockResolvedValue([
      { name: orphan, sid: 'RM_9', creationTime: 1_000n },
      { name: 'someone-elses-room', sid: 'RM_8', creationTime: 1_000n },
    ]);
    await live.sweep(new Date());
    expect(rooms.deleteRoom).toHaveBeenCalledWith(orphan);
    expect(rooms.deleteRoom).not.toHaveBeenCalledWith('someone-elses-room');
  });

  it('the reconcile removes who must not be there and syncs attendance with the room', async () => {
    const host = await makeMember();
    const viewer = await makeMember();
    const id = await startSfu(host);
    const hostIdentity = claims((await ticket(host, id).expect(200)).body.livekit.token).sub;
    const identity = claims((await ticket(viewer, id).expect(200)).body.livekit.token).sub;
    rooms.listRooms.mockResolvedValue([{ name: id, sid: 'RM_1', creationTime: 1_000n }]);
    rooms.listParticipants.mockResolvedValue([
      { identity: hostIdentity, tracks: [{}] },
      { identity, tracks: [] },
      { identity: 'v_ghost', tracks: [] },
    ]);
    await live.sweep(new Date());
    expect(removed()).toEqual([`${id}:v_ghost`]);
    expect((await attendance(id, viewer.id))?.connected).toBe(true);
    expect((await row(id)).sfuPhase).toBe('ON_AIR');
    expect((await seat(id, identity))?.joinedAt).not.toBeNull();

    // K15: the leave never arrived; the next reconcile frees the seat.
    rooms.listParticipants.mockResolvedValue([{ identity: hostIdentity, tracks: [{}] }]);
    await live.sweep(new Date());
    expect(await seat(id, identity)).toBeNull();
    expect((await attendance(id, viewer.id))?.connected).toBe(false);
  });

  it('T4: an SFU Live has no limit of duration, and whoever is in the room keeps their seat', async () => {
    const host = await makeMember();
    const viewer = await makeMember();
    const id = await startSfu(host);
    const identity = claims((await ticket(viewer, id).expect(200)).body.livekit.token).sub;
    // The row has the host's identity from their first ticket on.
    const hostIdentity = claims((await ticket(host, id).expect(200)).body.livekit.token).sub;
    await prisma.swipeLiveStream.update({
      where: { id },
      data: { startedAt: new Date(Date.now() - 30 * 3_600_000), sfuPhase: 'ON_AIR' },
    });
    rooms.listRooms.mockResolvedValue([{ name: id, sid: 'RM_1', creationTime: 1_000n }]);
    rooms.listParticipants.mockResolvedValue([
      { identity: hostIdentity, tracks: [{}] },
      { identity, tracks: [] },
    ]);
    await live.sweep(new Date());
    // Seats about to run out, as after hours in the room.
    const soon = new Date(Date.now() + 60_000);
    await prisma.sfuSeat.updateMany({ where: { room: id }, data: { expiresAt: soon } });
    await live.sweep(new Date());
    expect((await row(id)).status).toBe('LIVE');
    const seats = await prisma.sfuSeat.findMany({ where: { room: id, releasedAt: null } });
    expect(seats.map((s) => s.identity).toSorted()).toEqual([hostIdentity, identity].toSorted());
    for (const s of seats) expect(s.expiresAt.getTime()).toBeGreaterThan(Date.now() + 3_600_000);
  });

  it('K16: a seat written after the end is freed by the next round, and one of a Live on air stays', async () => {
    const [host, gone, viewer] = [await makeMember(), await makeMember(), await makeMember()];
    const id = await startSfu(host);
    const over = await startSfu(gone);
    await ticket(viewer, id).expect(200);
    await request(server()).post(`/v1/swipe/live/${over}/end`).set(gone.auth).expect(204);
    const issuedAt = new Date();
    await prisma.sfuSeat.create({
      data: {
        room: over,
        identity: 'v_late',
        kind: 'LIVE_VIEWER',
        units: 1,
        issuedAt,
        joinedAt: issuedAt,
        expiresAt: new Date(issuedAt.getTime() + 4 * 3_600_000),
      },
    });
    const held = () => prisma.sfuSeat.count({ where: { room: id, releasedAt: null } });
    const before = await held();
    expect(before).toBeGreaterThan(0);
    rooms.listRooms.mockRejectedValue(new Error('down'));
    await live.sweep(new Date());
    expect(await prisma.sfuSeat.count({ where: { room: over, releasedAt: null } })).toBe(0);
    expect(await held()).toBe(before);
  });

  it('attendance is kept 30 minutes after the end and then deleted', async () => {
    const host = await makeMember();
    const viewer = await makeMember();
    const id = await startSfu(host);
    await ticket(viewer, id).expect(200);
    await request(server()).post(`/v1/swipe/live/${id}/end`).set(host.auth).expect(204);
    await live.sweep(new Date());
    expect(await attendance(id, viewer.id)).not.toBeNull();
    await live.sweep(new Date(Date.now() + 31 * 60_000));
    expect(await attendance(id, viewer.id)).toBeNull();
  });

  it('attendance is deleted after 30 minutes even while the SFU is down', async () => {
    const host = await makeMember();
    const viewer = await makeMember();
    const id = await startSfu(host);
    await ticket(viewer, id).expect(200);
    await request(server()).post(`/v1/swipe/live/${id}/end`).set(host.auth).expect(204);
    rooms.listRooms.mockRejectedValue(new Error('livekit down'));
    await live.sweep(new Date(Date.now() + 31 * 60_000));
    expect(await attendance(id, viewer.id)).toBeNull();
  });

  it('a host who published after the reconcile read the row keeps the Live (the end is conditional)', async () => {
    const host = await makeMember();
    const id = await startSfu(host);
    const hostIdentity = claims((await ticket(host, id).expect(200)).body.livekit.token).sub;
    await prisma.swipeLiveStream.update({
      where: { id },
      data: { sfuPhaseAt: new Date(Date.now() - 61_000) },
    });
    rooms.listRooms.mockResolvedValue([{ name: id, sid: 'RM_1', creationTime: 1_000n }]);
    // The host's track lands after the row was read, before the clock would end the Live.
    const repository = app.get(SwipeLiveSfuRepository);
    const original = repository.attendanceOfStream.bind(repository);
    const spy = vi.spyOn(repository, 'attendanceOfStream').mockImplementation(async (streamId) => {
      if (streamId === id) {
        await webhook(evt('track_published', id, { identity: hostIdentity, at: 2_100 })).expect(
          204,
        );
      }
      return original(streamId);
    });
    try {
      await live.sweep(new Date());
    } finally {
      spy.mockRestore();
    }
    const after = await row(id);
    expect(after.status).toBe('LIVE');
    expect(after.sfuPhase).toBe('ON_AIR');
    expect(rooms.deleteRoom).not.toHaveBeenCalledWith(id);
  });

  it('a host token issued while the SFU lists the room is not removed as a stranger', async () => {
    const host = await makeMember();
    const id = await startSfu(host);
    await ticket(host, id).expect(200);
    rooms.listRooms.mockResolvedValue([{ name: id, sid: 'RM_1', creationTime: 1_000n }]);
    let fresh = '';
    rooms.listParticipants.mockImplementation(async () => {
      fresh = claims((await ticket(host, id).expect(200)).body.livekit.token).sub;
      return [{ identity: fresh, tracks: [{}] }];
    });
    await live.sweep(new Date());
    expect(fresh).toMatch(/^h_/);
    expect(removed().filter((entry) => entry.endsWith(`:${fresh}`))).toEqual([]);
    expect((await row(id)).hostIdentity).toBe(fresh);
  });

  it('one account hopping across Lives holds one seat, not one per Live', async () => {
    const sfu = app.get(SwipeLiveSfuService);
    const hopper = await makeMember();
    const ids: string[] = [];
    for (let i = 0; i < 3; i += 1) ids.push(await startSfu(await makeMember()));
    // At once and again: the seats are the budget's, so what is left must be exactly one.
    await Promise.all(ids.map((id) => sfu.viewerAccess(id, hopper.id)));
    for (const id of ids) await sfu.viewerAccess(id, hopper.id);
    const seats = await prisma.sfuSeat.findMany({
      where: { room: { in: ids }, kind: 'LIVE_VIEWER', releasedAt: null },
    });
    expect(seats.map((held) => held.room)).toEqual([ids[2]]);
  });

  // ---- The start notification to the host's matches ---------------------------------------------

  describe("the start of a Live is told to the host's matches", () => {
    it('tells each match who may see it once, and nobody else, however often the host comes back', async () => {
      const host = await makeMember();
      const [friend, blocked, suspended, stranger] = [
        await makeMember(),
        await makeMember(),
        await makeMember(),
        await makeMember(),
      ];
      for (const person of [friend, blocked, suspended]) await makeMatch(host, person);
      await prisma.swipeBlock.create({ data: { blockerId: blocked.id, blockedId: host.id } });
      await prisma.swipeProfile.update({
        where: { userId: suspended.id },
        data: { suspendedAt: new Date(), suspendedUntil: new Date(Date.now() + 3_600_000) },
      });
      const id = await startSfu(host);
      const hostIdentity = claims((await ticket(host, id).expect(200)).body.livekit.token).sub;

      // Starting is not being on air: nothing is told, and nothing is claimed.
      await webhook(evt('participant_joined', id, { identity: hostIdentity, at: 2_001 })).expect(
        204,
      );
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect((await row(id)).startNotifiedAt).toBeNull();
      expect(await entries(friend.id, id)).toHaveLength(0);

      await webhook(evt('track_published', id, { identity: hostIdentity, at: 2_002 })).expect(204);
      await settled(id, [friend]);
      const claimed = (await row(id)).startNotifiedAt;
      expect(claimed).not.toBeNull();
      const told = await entries(friend.id, id);
      expect(told).toHaveLength(1);
      expect(told[0]).toMatchObject({
        actorId: host.id,
        data: { liveId: id },
        groupKey: `live:${id}`,
      });
      for (const person of [blocked, suspended, stranger, host]) {
        expect(await entries(person.id, id)).toHaveLength(0);
      }

      // A second track, a drop and a return, and a repeated event: still one entry, same claim.
      await webhook(evt('track_published', id, { identity: hostIdentity, at: 2_003 })).expect(204);
      await webhook(evt('participant_left', id, { identity: hostIdentity, at: 2_004 })).expect(204);
      await webhook(evt('participant_joined', id, { identity: hostIdentity, at: 2_005 })).expect(
        204,
      );
      await webhook(evt('track_published', id, { identity: hostIdentity, at: 2_006 })).expect(204);
      const repeated = evt('track_published', id, { identity: hostIdentity, at: 2_007 });
      await webhook(repeated).expect(204);
      await webhook(repeated).expect(204);
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(await entries(friend.id, id)).toHaveLength(1);
      expect((await row(id)).startNotifiedAt).toEqual(claimed);
    });

    it("tells the matches of a MATCHES Live, and a host's second Live is told again", async () => {
      const host = await makeMember();
      const friend = await makeMember();
      await makeMatch(host, friend);
      const first = await request(server())
        .post('/v1/swipe/live')
        .set(host.auth)
        .send({ ...startBody(true), audience: 'MATCHES' })
        .expect(201);
      const firstId = first.body.id as string;
      const identity = claims((await ticket(host, firstId).expect(200)).body.livekit.token).sub;
      await webhook(evt('track_published', firstId, { identity, at: 2_002 })).expect(204);
      await settled(firstId, [friend]);
      expect(await entries(friend.id, firstId)).toHaveLength(1);

      await request(server()).post(`/v1/swipe/live/${firstId}/end`).set(host.auth).expect(204);
      const secondId = await startSfu(host);
      const secondIdentity = claims(
        (await ticket(host, secondId).expect(200)).body.livekit.token,
      ).sub;
      await webhook(
        evt('track_published', secondId, { identity: secondIdentity, at: 2_002 }),
      ).expect(204);
      await settled(secondId, [friend]);
      expect(await entries(friend.id, secondId)).toHaveLength(1);
      // The first entry stays (it opens the ended page); each Live has its own.
      expect(await entries(friend.id, firstId)).toHaveLength(1);
    });

    it('tells nobody for a Live that never went on air, that ended first, or a mesh row', async () => {
      const host = await makeMember();
      const friend = await makeMember();
      await makeMatch(host, friend);

      // Ended before its track: the late event finds an ended row and does nothing.
      const early = await startSfu(host);
      const identity = claims((await ticket(host, early).expect(200)).body.livekit.token).sub;
      await request(server()).post(`/v1/swipe/live/${early}/end`).set(host.auth).expect(204);
      await webhook(evt('track_published', early, { identity, at: 2_002 })).expect(204);
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect((await row(early)).startNotifiedAt).toBeNull();
      expect(await entries(friend.id, early)).toHaveLength(0);

      // Never connected: the sweep ends it after the grace, with no claim.
      const never = await startSfu(host);
      rooms.listRooms.mockResolvedValue([{ name: never, sid: 'RM_1', creationTime: 1_000n }]);
      await live.sweep(new Date(Date.now() + 61_000));
      expect((await row(never)).endReason).toBe('host-never-connected');
      expect((await row(never)).startNotifiedAt).toBeNull();
      expect(await entries(friend.id, never)).toHaveLength(0);

      // A mesh row (an old page) is never announced, whatever arrives for it.
      const mesh = await request(server())
        .post('/v1/swipe/live')
        .set(host.auth)
        .send(startBody())
        .expect(201);
      await webhook(evt('track_published', mesh.body.id, { identity: 'h_x', at: 2_002 })).expect(
        204,
      );
      await app.get(SwipeLiveStartService).onAir(mesh.body.id as string);
      expect((await row(mesh.body.id)).startNotifiedAt).toBeNull();
      expect(await entries(friend.id, mesh.body.id)).toHaveLength(0);
    });

    it('claims once even when two processes ask at the same time', async () => {
      const host = await makeMember();
      const friend = await makeMember();
      await makeMatch(host, friend);
      const id = await startSfu(host);
      const start = app.get(SwipeLiveStartService);
      await Promise.all([start.onAir(id), start.onAir(id), start.onAir(id)]);
      expect(await entries(friend.id, id)).toHaveLength(1);
    });

    it('is told to a match whose push for the kind is off in the centre, and not when the centre is off', async () => {
      const host = await makeMember();
      const quiet = await makeMember();
      const off = await makeMember();
      await makeMatch(host, quiet);
      await makeMatch(host, off);
      // No push is configured here: the person's own switches decide the entry.
      await prisma.notificationPreference.create({
        data: { userId: quiet.id, app: 'SWIPE', kind: 'LIVE_STARTED', centre: true, push: false },
      });
      await prisma.notificationPreference.create({
        data: { userId: off.id, app: 'SWIPE', kind: 'LIVE_STARTED', centre: false, push: false },
      });
      const id = await startSfu(host);
      await app.get(SwipeLiveStartService).onAir(id);
      expect(await entries(quiet.id, id)).toHaveLength(1);
      expect(await entries(off.id, id)).toHaveLength(0);
    });
  });

  // ---- The ring on avatars ------------------------------------------------------------------------

  it('gives the ring and the list the same Lives, for a match, a stranger and a blocked host', async () => {
    const viewer = await makeMember();
    const deckHost = await makeMember();
    const matchesHost = await makeMember();
    const closedHost = await makeMember();
    const blockedHost = await makeMember();
    const deckLive = await startSfu(deckHost);
    const matchesLive = (
      await request(server())
        .post('/v1/swipe/live')
        .set(matchesHost.auth)
        .send({ ...startBody(true), audience: 'MATCHES' })
        .expect(201)
    ).body.id as string;
    const closedLive = (
      await request(server())
        .post('/v1/swipe/live')
        .set(closedHost.auth)
        .send({ ...startBody(true), audience: 'MATCHES' })
        .expect(201)
    ).body.id as string;
    const blockedLive = await startSfu(blockedHost);
    const [a, b] =
      viewer.id < matchesHost.id ? [viewer.id, matchesHost.id] : [matchesHost.id, viewer.id];
    await prisma.swipeMatch.create({ data: { userAId: a, userBId: b } });
    await prisma.swipeBlock.create({ data: { blockerId: viewer.id, blockedId: blockedHost.id } });

    const everyone = [deckHost, matchesHost, closedHost, blockedHost].map((host) => host.id);
    const rings = await live.liveIdsFor(viewer.id, everyone);
    const list = await request(server()).get('/v1/swipe/live').set(viewer.auth).expect(200);
    const listed = new Set((list.body.items as { id: string }[]).map((item) => item.id));
    // The ring is there exactly for the Lives the list shows this person.
    expect([...rings.values()].toSorted()).toEqual([deckLive, matchesLive].toSorted());
    expect(listed.has(deckLive)).toBe(true);
    expect(listed.has(matchesLive)).toBe(true);
    expect(rings.get(deckHost.id)).toBe(deckLive);
    expect(rings.get(matchesHost.id)).toBe(matchesLive);
    expect(rings.has(closedHost.id)).toBe(false);
    expect(rings.has(blockedHost.id)).toBe(false);
    expect(listed.has(closedLive)).toBe(false);
    expect(listed.has(blockedLive)).toBe(false);
  });
});

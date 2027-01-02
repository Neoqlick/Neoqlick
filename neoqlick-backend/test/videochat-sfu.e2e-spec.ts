import 'reflect-metadata';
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
import { LIVEKIT_ROOMS } from '../src/common/sfu/sfu.providers.js';
import { VideochatGateway } from '../src/modules/videochat/videochat.gateway.js';
import { VIDEOCHAT_TERMS_VERSION } from '../src/modules/videochat/videochat.schemas.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

/**
 * Videochat on the SFU against a real database and a fake room API: a pairing makes a `vc_` room
 * and its seats, the tokens are the participant grant, leaving deletes the room and releases the
 * seats, the webhook removes a stranger, and the reconcile deletes a room nobody owns. The rules
 * are unit-tested in videochat-media.rules.spec.ts and the gateway in videochat.gateway.media.spec.ts.
 */

const { KEY, SECRET } = await vi.hoisted(async () => {
  const values = { KEY: 'e2e-vc-key', SECRET: 'e2e-vc-secret-e2e-vc-secret-e2e-vc-0123' };
  process.env.LIVEKIT_URL = 'http://livekit.test:7880';
  process.env.LIVEKIT_PUBLIC_URL = 'wss://rtc.test';
  process.env.LIVEKIT_API_KEY = values.KEY;
  process.env.LIVEKIT_API_SECRET = values.SECRET;
  process.env.SFU_IDENTITY_KEY = 'e2e-vc-identity-key-e2e-vc-identity-key-0123';
  return values;
});

type Msg = { type: string; [key: string]: unknown };

class Tab {
  readonly inbox: Msg[] = [];
  private constructor(readonly socket: WebSocket) {
    socket.on('message', (data) => this.inbox.push(JSON.parse(String(data)) as Msg));
  }
  static open(url: string): Promise<Tab> {
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(url, { origin: 'http://localhost:3000' });
      const tab = new Tab(socket);
      socket.once('open', () => resolve(tab));
      socket.once('error', reject);
    });
  }
  send(message: Msg): void {
    this.socket.send(JSON.stringify(message));
  }
  async next(type: string): Promise<Msg> {
    let found: Msg | undefined;
    await vi.waitFor(
      () => {
        const index = this.inbox.findIndex((m) => m.type === type);
        if (index === -1) throw new Error(`no ${type}; got ${JSON.stringify(this.inbox)}`);
        found = this.inbox.splice(index, 1)[0];
      },
      { timeout: 3_000, interval: 20 },
    );
    return found as Msg;
  }
}

function claims(token: string) {
  return JSON.parse(Buffer.from(token.split('.')[1]!, 'base64url').toString()) as {
    sub: string;
    video: Record<string, unknown>;
  };
}

describe('Videochat on the SFU (e2e)', () => {
  const tag = randomUUID().slice(0, 8);
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let wsUrl: string;
  const users: Record<string, { id: string; auth: { Authorization: string } }> = {};
  const tabs: Tab[] = [];
  const rooms = {
    createRoom: vi.fn(),
    deleteRoom: vi.fn(),
    removeParticipant: vi.fn(),
    listRooms: vi.fn(),
    listParticipants: vi.fn(),
  };
  const server = () => app.getHttpServer();

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(LIVEKIT_ROOMS)
      .useValue(rooms)
      .compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({ bufferLogs: true });
    configureApp(app);
    await app.listen(0, '127.0.0.1');
    const { port } = app.getHttpServer().address() as AddressInfo;
    wsUrl = `ws://127.0.0.1:${port}/v1/videochat/ws`;
    prisma = app.get(PrismaService);
    const jwt = app.get(JwtService);
    let n = 0;
    for (const key of ['ana', 'ben', 'cai', 'dan']) {
      n += 1;
      const email = `e2e-vcsfu-${key}-${tag}@neoqlick.test`;
      const user = await prisma.user.create({
        data: {
          email,
          name: key,
          role: 'CLIENT',
          passwordHash: 'x',
          username: `${key}_${tag}`,
          birthYear: 1995,
          adultConfirmedAt: new Date(),
        },
      });
      const token = await jwt.signAsync({ sub: user.id, email, name: key, role: 'CLIENT' });
      users[key] = { id: user.id, auth: { Authorization: `Bearer ${token}` } };
      await request(server())
        .put('/v1/videochat/me')
        .set(users[key].auth)
        .set('X-Forwarded-For', `10.9.0.${n}`)
        .send({
          acceptTerms: true,
          consentSpecialData: true,
          termsVersion: VIDEOCHAT_TERMS_VERSION,
        })
        .expect(200);
    }
  });

  afterAll(async () => {
    for (const tab of tabs) tab.socket.terminate();
    if (prisma) {
      const ids = Object.values(users).map((user) => user.id);
      await prisma.sfuSeat.deleteMany({ where: { room: { startsWith: 'vc_' } } });
      await prisma.activityLog.deleteMany({ where: { targetId: { in: ids } } });
      await prisma.user.deleteMany({ where: { email: { contains: `-${tag}@neoqlick.test` } } });
    }
    await app?.close();
  });

  beforeEach(() => {
    for (const fn of Object.values(rooms)) fn.mockReset();
    rooms.createRoom.mockResolvedValue({ sid: 'RM_1', creationTime: 1_000n });
    rooms.deleteRoom.mockResolvedValue(undefined);
    rooms.removeParticipant.mockResolvedValue(undefined);
    rooms.listRooms.mockResolvedValue([]);
    rooms.listParticipants.mockResolvedValue([]);
  });

  const connect = async (key: string, sfu: boolean): Promise<Tab> => {
    const { body } = await request(server())
      .post('/v1/videochat/ticket')
      .set(users[key]!.auth)
      .expect(200);
    const tab = await Tab.open(wsUrl);
    tabs.push(tab);
    tab.send({ type: 'auth', ticket: body.ticket as string, ...(sfu ? { media: 'sfu' } : {}) });
    await tab.next('ready');
    return tab;
  };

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
  let seq = 0;
  const sfuEvent = (kind: string, room: string, identity: string) => ({
    event: kind,
    id: `EV_${tag}_${(seq += 1)}`,
    createdAt: String(Math.floor(Date.now() / 1000)),
    room: { sid: 'RM_1', name: room, creationTime: String(Math.floor(Date.now() / 1000)) },
    participant: { identity },
  });

  it('a pairing makes a vc_ room, two seats and two tokens, and leaving removes them', async () => {
    const ana = await connect('ana', true);
    const ben = await connect('ben', true);
    ana.send({ type: 'join' });
    ben.send({ type: 'join' });
    const [a, b] = [await ana.next('matched'), await ben.next('matched')];
    expect(rooms.createRoom).toHaveBeenCalledTimes(1);
    const room = rooms.createRoom.mock.calls[0]![0].name as string;
    expect(room).toMatch(/^vc_[0-9a-f-]{36}$/);
    expect(rooms.createRoom.mock.calls[0]![0]).toMatchObject({
      maxParticipants: 2,
      emptyTimeout: 30,
    });

    const media = [a.media, b.media] as Array<{ url: string; token: string }>;
    expect(media.map((m) => m.url)).toEqual(['wss://rtc.test', 'wss://rtc.test']);
    const parsed = media.map((m) => claims(m.token));
    expect(new Set(parsed.map((c) => c.sub)).size).toBe(2);
    for (const c of parsed) {
      expect(c.sub).toMatch(/^p_[A-Za-z0-9_-]{16}$/);
      expect(c.video).toMatchObject({
        room,
        roomJoin: true,
        canPublish: true,
        canSubscribe: true,
        canPublishData: false,
      });
      expect(c.video.roomRecord).toBeUndefined();
      // No account id or nickname in the identity or the token.
      for (const id of Object.values(users).map((u) => u.id)) {
        expect(JSON.stringify(c)).not.toContain(id);
      }
    }
    const seats = await prisma.sfuSeat.findMany({ where: { room } });
    expect(seats).toHaveLength(2);
    expect(seats.every((s) => s.kind === 'VIDEOCHAT' && s.releasedAt === null)).toBe(true);

    // A stranger's join is removed; one of ours is confirmed.
    expect(
      (await webhook(sfuEvent('participant_joined', room, 'p_notours0000000000'))).status,
    ).toBe(204);
    await vi.waitFor(() =>
      expect(rooms.removeParticipant).toHaveBeenCalledWith(
        room,
        'p_notours0000000000',
        expect.anything(),
      ),
    );
    expect((await webhook(sfuEvent('participant_joined', room, parsed[0]!.sub))).status).toBe(204);
    await vi.waitFor(async () => {
      const joined = await prisma.sfuSeat.findFirst({ where: { room, identity: parsed[0]!.sub } });
      expect(joined?.joinedAt).not.toBeNull();
    });

    // A new token on request.
    ana.send({ type: 'media-token' });
    const again = await ana.next('media-token');
    expect(claims((again.media as { token: string }).token).video).toMatchObject({ room });

    ana.send({ type: 'leave' });
    await ben.next('partner-left');
    await vi.waitFor(() => expect(rooms.deleteRoom).toHaveBeenCalledWith(room));
    await vi.waitFor(async () => {
      const left = await prisma.sfuSeat.findMany({ where: { room } });
      expect(left.every((s) => s.releasedAt !== null)).toBe(true);
    });
  });

  it('two older pages are paired as before: no media, no room', async () => {
    const cai = await connect('cai', false);
    const dan = await connect('dan', false);
    cai.send({ type: 'join' });
    dan.send({ type: 'join' });
    const matched = await cai.next('matched');
    await dan.next('matched');
    expect(matched.media).toBeUndefined();
    expect(rooms.createRoom).not.toHaveBeenCalled();
    cai.send({ type: 'leave' });
    await dan.next('partner-left');
    expect(rooms.deleteRoom).not.toHaveBeenCalled();
  });

  it('the reconcile deletes a vc_ room nobody owns, once the boot grace is over', async () => {
    const gateway = app.get(VideochatGateway) as unknown as {
      bootedAt: number;
      reconcileMedia(now?: Date): Promise<void>;
    };
    const orphan = `vc_${randomUUID()}`;
    rooms.listRooms.mockResolvedValue([{ name: orphan, creationTime: 1n }]);
    await gateway.reconcileMedia(new Date(gateway.bootedAt + 10_000));
    expect(rooms.deleteRoom).not.toHaveBeenCalled();
    await gateway.reconcileMedia(new Date(gateway.bootedAt + 60_000));
    expect(rooms.deleteRoom).toHaveBeenCalledWith(orphan);
  });
});

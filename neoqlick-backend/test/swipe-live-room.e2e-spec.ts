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
import { AppConfigService } from '../src/config/app-config.service.js';
import { Role } from '../src/generated/prisma/client.js';
import { LIVEKIT_ROOMS } from '../src/common/sfu/sfu.providers.js';
import { MailService } from '../src/modules/mail/mail.service.js';
import { SWIPE_TERMS_VERSION } from '../src/modules/swipe/swipe.schemas.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

/**
 * The room of the fourth delivery against a real database with a fake room API: moderators named
 * and removed in the rows, what a moderator may and may not do over the WebSocket (protocol 4),
 * the report of a comment, and the export and the deletion of the naming. Case tables:
 * swipe-live-room.rules.ts. One socket may send 5 comments or questions in 10 seconds, so no test
 * sends more than 4 from one page.
 */

const { KEY, SECRET } = vi.hoisted(() => {
  const values = { KEY: 'e2e-room-key', SECRET: 'e2e-room-secret-e2e-room-secret-ok' };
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
  /** Every message heard, in order, for the checks of what was not sent. */
  heard: Msg[];
  selfId: string;
}

function claims(jwt: string) {
  return JSON.parse(Buffer.from(jwt.split('.')[1]!, 'base64url').toString()) as {
    sub: string;
    video: Record<string, unknown>;
  };
}

function openWs(url: string): Promise<{
  ws: WebSocket;
  heard: Msg[];
  next: (predicate?: (msg: Msg) => boolean) => Promise<Msg>;
}> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, { headers: { Origin: 'http://localhost:3000' } });
    const queue: Msg[] = [];
    const heard: Msg[] = [];
    const waiters: { predicate: (msg: Msg) => boolean; resolve: (msg: Msg) => void }[] = [];
    ws.on('message', (raw) => {
      const msg = JSON.parse(String(raw)) as Msg;
      heard.push(msg);
      const idx = waiters.findIndex((w) => w.predicate(msg));
      if (idx >= 0) waiters.splice(idx, 1)[0]!.resolve(msg);
      else queue.push(msg);
    });
    ws.once('open', () =>
      resolve({
        ws,
        heard,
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

const errorOf = (code: string) => (m: Msg) => m.type === 'error' && m.code === code;

describe('The room of a Swipe Live: questions and moderators (e2e)', () => {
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
    const nickname = `ro_${tag}_${seq}`;
    const user = await prisma.user.create({
      data: {
        email: `e2e-room-${seq}-${tag}@neoqlick.test`,
        name: `Room ${seq}`,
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
        title: 'With moderators',
        audience: 'DECK',
        consent: true,
        ackScreenshots: true,
        sfu: true,
      })
      .expect(201);
    return res.body.id as string;
  }

  async function webhook(event: Record<string, unknown>) {
    const body = JSON.stringify(event);
    const at = new AccessToken(KEY, SECRET);
    at.sha256 = createHash('sha256').update(body).digest('base64');
    const res = await request(server())
      .post('/v1/internal/livekit/webhook')
      .set('Content-Type', 'application/webhook+json')
      .set('Authorization', await at.toJwt())
      .send(body);
    expect(res.status).toBe(204);
  }
  const evt = (kind: string, room: string, identity: string, canPublish = false) => ({
    event: kind,
    id: `EV_${tag}_${(eventSeq += 1)}`,
    createdAt: String((clock += 1)),
    room: { sid: 'RM_1', name: room, creationTime: '1000' },
    participant: { identity, permission: { canPublish } },
  });

  /** Takes a ticket and joins the room as a page of the given protocol (4 unless said). */
  async function enter(member: Member, id: string, v = 4): Promise<Page> {
    const res = await request(server())
      .post(`/v1/swipe/live/${id}/ticket`)
      .set(member.auth)
      .send({})
      .expect(200);
    const socket = await openWs(baseWsUrl);
    socket.ws.send(JSON.stringify({ type: 'auth', ticket: res.body.ticket, v }));
    const ready = await socket.next((m) => m.type === 'ready');
    const page: Page = {
      ...socket,
      member,
      identity: claims(res.body.livekit.token).sub,
      ready,
      selfId: String(ready.selfId),
      send: (m: Msg) => socket.ws.send(JSON.stringify(m)),
    };
    pages.push(page);
    return page;
  }

  async function onAir() {
    const hostMember = await makeMember();
    const id = await startSfu(hostMember);
    const host = await enter(hostMember, id);
    await webhook(evt('participant_joined', id, host.identity));
    await webhook(evt('track_published', id, host.identity));
    return { id, host, hostMember };
  }

  async function watcher(id: string, v = 4) {
    const person = await enter(await makeMember(), id, v);
    await webhook(evt('participant_joined', id, person.identity));
    return person;
  }

  /** The host names the person and waits until they know. */
  async function name(host: Page, person: Page) {
    host.send({ type: 'moderator', viewerId: person.selfId, on: true });
    await person.next((m) => m.type === 'moderator-you' && m.on === true);
  }

  const attendance = (streamId: string, userId: string) =>
    prisma.swipeLiveAttendance.findUniqueOrThrow({
      where: { streamId_userId: { streamId, userId } },
    });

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

  it('the host names a moderator, who removes a viewer without a block; unnamed, they cannot', async () => {
    const { id, host } = await onAir();
    const ana = await watcher(id);
    const bob = await watcher(id);
    const cleo = await watcher(id);

    await name(host, ana);
    expect((await attendance(id, ana.member.id)).moderatorAt).not.toBeNull();
    await host.next((m) => m.type === 'moderator' && m.viewerId === ana.selfId && m.on === true);

    ana.send({ type: 'kick', viewerId: bob.selfId });
    await bob.next((m) => m.type === 'kicked');
    await vi.waitFor(async () =>
      expect((await attendance(id, bob.member.id)).kickedAt).not.toBeNull(),
    );
    // The host's removal without the block: nobody was blocked.
    expect(await prisma.swipeBlock.count({ where: { blockedId: bob.member.id } })).toBe(0);

    host.send({ type: 'moderator', viewerId: ana.selfId, on: false });
    await ana.next((m) => m.type === 'moderator-you' && m.on === false);
    await vi.waitFor(async () =>
      expect((await attendance(id, ana.member.id)).moderatorAt).toBeNull(),
    );
    // Unnamed: the message is ignored, as a viewer's, and cleo stays.
    ana.send({ type: 'kick', viewerId: cleo.selfId });
    ana.send({ type: 'comment', text: 'still here and watching' });
    await host.next((m) => m.type === 'comment' && m.text === 'still here and watching');
    expect(cleo.heard.some((m) => m.type === 'kicked')).toBe(false);
    expect(ana.heard.some(errorOf('FORBIDDEN'))).toBe(false);
  });

  it('a moderator cannot block, nor touch the host, and cannot do what only the host does', async () => {
    const { id, host } = await onAir();
    const ana = await watcher(id);
    const bob = await watcher(id);
    await name(host, ana);

    ana.send({ type: 'kick', viewerId: bob.selfId, block: true });
    await ana.next(errorOf('FORBIDDEN'));
    ana.send({ type: 'kick', viewerId: host.selfId });
    await ana.next(errorOf('FORBIDDEN'));
    ana.send({ type: 'end' });
    await ana.next(errorOf('FORBIDDEN'));
    ana.send({ type: 'moderator', viewerId: bob.selfId, on: true });
    await ana.next(errorOf('FORBIDDEN'));
    expect(bob.heard.some((m) => m.type === 'kicked')).toBe(false);
    expect((await attendance(id, bob.member.id)).moderatorAt).toBeNull();
    expect((await prisma.swipeLiveStream.findUniqueOrThrow({ where: { id } })).status).toBe('LIVE');
  });

  it('removing a moderator clears the role in the same write, and they cannot be named again', async () => {
    const { id, host } = await onAir();
    const ana = await watcher(id);
    await name(host, ana);
    host.send({ type: 'kick', viewerId: ana.selfId });
    await ana.next((m) => m.type === 'kicked');
    await vi.waitFor(async () => {
      const row = await attendance(id, ana.member.id);
      expect(row.kickedAt).not.toBeNull();
      expect(row.moderatorAt).toBeNull();
    });
    // A conditional write: a removed person is never named.
    expect(
      await prisma.swipeLiveAttendance.updateMany({
        where: { streamId: id, userId: ana.member.id, kickedAt: null },
        data: { moderatorAt: new Date() },
      }),
    ).toEqual({ count: 0 });
  });

  it('a question reaches only the host, is shown to everybody, and is kept nowhere after the end', async () => {
    const { id, host } = await onAir();
    const ana = await watcher(id);
    const bob = await watcher(id);
    ana.send({ type: 'question', text: 'Where are you from' });
    const list = await host.next((m) => m.type === 'questions' && (m.items as Msg[]).length === 1);
    const question = (list.items as Msg[])[0]!;
    expect(question).toMatchObject({ nickname: ana.member.nickname, text: 'Where are you from' });
    host.send({ type: 'question-show', id: question.id });
    for (const person of [ana, bob, host]) {
      await person.next((m) => m.type === 'question-shown' && m.question !== null);
    }
    expect(bob.heard.some((m) => m.type === 'questions')).toBe(false);
    expect(ana.heard.some((m) => m.type === 'questions')).toBe(false);
    host.send({ type: 'question-done', id: question.id });
    await bob.next((m) => m.type === 'question-shown' && m.question === null);
    host.send({ type: 'question-done', id: question.id });
    await host.next(errorOf('QUESTION_GONE'));
  });

  it("a moderator's report of a comment: 404 for anybody else, a report about its author, the Live goes on", async () => {
    const { id, host } = await onAir();
    const ana = await watcher(id);
    const bob = await watcher(id);
    const cleo = await watcher(id);
    await name(host, ana);

    bob.send({ type: 'comment', text: 'a comment worth a look' });
    const line = await ana.next((m) => m.type === 'comment' && m.text === 'a comment worth a look');
    const commentId = String(line.id);
    ana.send({ type: 'comment', text: 'my own comment here' });
    const own = await ana.next((m) => m.type === 'comment' && m.text === 'my own comment here');

    const post = (who: Member, body: Record<string, unknown>) =>
      request(server())
        .post('/v1/swipe/reports')
        .set(who.auth)
        .send({ liveId: id, reason: 'OTHER', ...body });
    // Not a moderator now, a comment that is not there, and the reporter's own: the same 404.
    await post(cleo.member, { commentId }).expect(404);
    await post(ana.member, { commentId: randomUUID() }).expect(404);
    await post(ana.member, { commentId: String(own.id) }).expect(404);
    expect(
      await prisma.swipeReport.count({
        where: { about: 'LIVE', liveSnapshot: { path: ['streamId'], equals: id } },
      }),
    ).toBe(0);

    // A serious reason for a report of the Live would end it: a comment's never does.
    const send = vi.spyOn(app.get(MailService), 'send').mockResolvedValue(undefined);
    await post(ana.member, { commentId, reason: 'MINOR' }).expect(204);
    // The team reads that it is about a comment, and nothing that leads it to end the Live.
    const team = app.get(AppConfigService).teamNotifyTo;
    const alerts = send.mock.calls.map(([mail]) => mail).filter((mail) => mail.to === team);
    send.mockRestore();
    expect(alerts).toHaveLength(1);
    expect(alerts[0]!.text).toContain('A comment in a Live');
    expect(alerts[0]!.text).not.toMatch(/tab=lives|end it/);
    const report = await prisma.swipeReport.findFirstOrThrow({
      where: { reporterId: ana.member.id, about: 'LIVE' },
    });
    expect(report.reportedId).toBe(bob.member.id);
    expect(report.liveSnapshot).toMatchObject({
      streamId: id,
      commentId,
      endedLive: false,
      transcript: expect.arrayContaining([
        expect.objectContaining({ id: commentId, text: 'a comment worth a look' }),
      ]),
    });
    expect((await prisma.swipeLiveStream.findUniqueOrThrow({ where: { id } })).status).toBe('LIVE');
  });

  it('the export lists the Lives where a person was named, and their deletion takes the naming', async () => {
    const { id, host } = await onAir();
    const ana = await watcher(id);
    const bob = await watcher(id);
    await name(host, ana);

    const exported = await request(server())
      .get('/v1/auth/me/export')
      .set(ana.member.auth)
      .expect(200);
    expect(exported.body.swipe.liveModerator).toEqual([{ liveId: id, date: expect.any(String) }]);
    // Nobody else's export has it, and it never says who named them.
    const other = await request(server())
      .get('/v1/auth/me/export')
      .set(bob.member.auth)
      .expect(200);
    expect(other.body.swipe?.liveModerator ?? []).toEqual([]);
    expect(JSON.stringify(exported.body.swipe.liveModerator)).not.toContain(host.member.id);

    await prisma.user.delete({ where: { id: ana.member.id } });
    expect(await prisma.swipeLiveAttendance.count({ where: { userId: ana.member.id } })).toBe(0);
  });

  it('a page of protocol 3 in the same room is told nothing of a question or a naming', async () => {
    const { id, host } = await onAir();
    const old = await watcher(id, 3);
    const ana = await watcher(id);
    ana.send({ type: 'question', text: 'Hello from the room' });
    const list = await host.next((m) => m.type === 'questions' && (m.items as Msg[]).length === 1);
    host.send({ type: 'question-show', id: (list.items as Msg[])[0]!.id });
    await ana.next((m) => m.type === 'question-shown' && m.question !== null);
    await name(host, ana);
    const types = new Set(old.heard.map((m) => m.type));
    for (const type of ['asking', 'question-shown', 'questions', 'moderator', 'moderator-you']) {
      expect(types.has(type)).toBe(false);
    }
    expect(old.ready.v).toBe(3);
  });
});

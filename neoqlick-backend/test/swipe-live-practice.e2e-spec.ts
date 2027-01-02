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
import { LIVEKIT_ROOMS } from '../src/common/sfu/sfu.providers.js';
import { AdultEvents } from '../src/modules/adult/adult-events.js';
import { SwipeLiveService } from '../src/modules/swipe/swipe-live.service.js';
import { SWIPE_TERMS_VERSION } from '../src/modules/swipe/swipe.schemas.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

/**
 * A practice Live against a real database with a fake room API: a status of the row that every
 * reader of Lives on air leaves out, its start (which replaces the open practice and leaves it alone
 * when refused), `go` (one write, the same room), every way it ends (each deletes its room, the row
 * being gone), the technical cap, and the counters. One socket may send 5 comments in 10 seconds:
 * no test here sends any.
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

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const practiceBody = { practice: true, sfu: true, title: 'Trying my light' };

describe('A practice Live (e2e)', () => {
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
    const nickname = `pr_${tag}_${seq}`;
    const user = await prisma.user.create({
      data: {
        email: `e2e-practice-${seq}-${tag}@neoqlick.test`,
        name: `Practice ${seq}`,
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

  const startPractice = (host: Member, body: Record<string, unknown> = practiceBody) =>
    request(server()).post('/v1/swipe/live').set(host.auth).send(body);
  const startReal = (host: Member) =>
    request(server()).post('/v1/swipe/live').set(host.auth).send({
      title: 'For real',
      audience: 'DECK',
      consent: true,
      ackScreenshots: true,
      sfu: true,
    });
  const declared = { consent: true, ackScreenshots: true };
  const go = (host: Member, id: string, body: Record<string, unknown> = declared) =>
    request(server()).post(`/v1/swipe/live/${id}/go`).set(host.auth).send(body);
  const row = (id: string) => prisma.swipeLiveStream.findUnique({ where: { id } });
  const closedRooms = () => rooms.deleteRoom.mock.calls.map((call) => String(call[0]));
  const counter = async (key: string): Promise<number> =>
    (await prisma.swipeSocialDay.aggregate({ _sum: { count: true }, where: { key } }))._sum.count ??
    0;
  const entries = (userId: string, liveId: string) =>
    prisma.notification.findMany({
      where: {
        userId,
        app: 'SWIPE',
        kind: 'LIVE_STARTED',
        data: { path: ['liveId'], equals: liveId },
      },
    });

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

  /** Takes a ticket and joins the room as a page of protocol 4. */
  async function enter(member: Member, id: string): Promise<Page> {
    const res = await request(server())
      .post(`/v1/swipe/live/${id}/ticket`)
      .set(member.auth)
      .send({})
      .expect(200);
    const socket = await openWs(baseWsUrl);
    socket.ws.send(JSON.stringify({ type: 'auth', ticket: res.body.ticket, v: 4 }));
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

  /** A practice with its host in the room and publishing: the state a host is in while they try. */
  async function practiceOnAir(host?: Member) {
    const hostMember = host ?? (await makeMember());
    const started = await startPractice(hostMember).expect(201);
    const id = started.body.id as string;
    const page = await enter(hostMember, id);
    await webhook(evt('participant_joined', id, page.identity));
    await webhook(evt('track_published', id, page.identity));
    return { id, host: page, hostMember };
  }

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
    const ids = mine.map((u) => u.id);
    await prisma.swipeLiveStream.deleteMany({ where: { hostId: { in: ids }, status: 'PRACTICE' } });
    await prisma.swipeLiveStream.updateMany({
      where: { hostId: { in: ids }, status: 'LIVE' },
      data: { status: 'ENDED', endedAt: new Date() },
    });
    await prisma.swipeReport.deleteMany({ where: { reportedId: { in: ids } } });
    await prisma.swipeProfile.updateMany({
      where: { userId: { in: ids } },
      data: { suspendedAt: null, suspendedUntil: null },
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
        await prisma.swipeMatch.deleteMany({
          where: { OR: [{ userAId: { in: ids } }, { userBId: { in: ids } }] },
        });
        await prisma.notification.deleteMany({ where: { userId: { in: ids } } });
        await prisma.swipeModerationNotice.deleteMany({ where: { userId: { in: ids } } });
        await prisma.user.deleteMany({ where: { id: { in: ids } } });
      }
      await prisma.sfuSeat.deleteMany({});
      await prisma.swipeLiveSfuEvent.deleteMany({ where: { id: { startsWith: `EV_${tag}` } } });
    }
    await app?.close();
  });

  it('starts a practice with no declaration: its card says practice, and the list says this API has them', async () => {
    const host = await makeMember();
    const started = await startPractice(host).expect(201);
    expect(started.body).toMatchObject({
      practice: true,
      mine: true,
      title: 'Trying my light',
    });
    expect((await row(started.body.id))?.status).toBe('PRACTICE');
    expect((await row(started.body.id))?.sfuRoom).toBe(started.body.id);
    const list = await request(server()).get('/v1/swipe/live').set(host.auth).expect(200);
    expect(list.body.can).toMatchObject({ practice: true, schedule: true });
    // An old page's body is still valid, and a Live that is no practice still needs the declaration.
    await request(server())
      .post('/v1/swipe/live')
      .set(host.auth)
      .send({ sfu: true, audience: 'DECK' })
      .expect(400);
    // `sfu` changes nothing: a practice without it is valid, and replaces the one before.
    const again = await startPractice(host, { practice: true }).expect(201);
    expect((await row(again.body.id))?.sfuRoom).toBe(again.body.id);
  });

  it("is the host's alone: not in any list, not a card, a ticket, a report or a team page for anyone else", async () => {
    const host = await makeMember();
    const viewer = await makeMember();
    const admin = await makeMember(Role.ADMIN);
    await prisma.swipeMatch.create({
      data: {
        userAId: host.id < viewer.id ? host.id : viewer.id,
        userBId: host.id < viewer.id ? viewer.id : host.id,
      },
    });
    const id = (await startPractice(host).expect(201)).body.id as string;

    for (const member of [host, viewer]) {
      const list = await request(server()).get('/v1/swipe/live').set(member.auth).expect(200);
      expect(list.body.items.some((item: { id: string }) => item.id === id)).toBe(false);
    }
    expect(
      (await request(server()).get(`/v1/swipe/live/${id}`).set(host.auth).expect(200)).body,
    ).toMatchObject({ id, practice: true });
    await request(server()).get(`/v1/swipe/live/${id}`).set(viewer.auth).expect(404);
    await request(server()).post(`/v1/swipe/live/${id}/ticket`).set(viewer.auth).expect(404);
    await request(server()).post(`/v1/swipe/live/${id}/ticket`).set(host.auth).expect(200);
    await request(server())
      .post('/v1/swipe/reports')
      .set(viewer.auth)
      .send({ liveId: id, reason: 'OTHER' })
      .expect(404);

    const team = await request(server()).get('/v1/admin/swipe/live').set(admin.auth).expect(200);
    expect(team.body.items.some((item: { id: string }) => item.id === id)).toBe(false);
    await request(server())
      .post(`/v1/admin/swipe/live/${id}/end`)
      .set(admin.auth)
      .send({})
      .expect(404);
    await request(server()).post(`/v1/admin/swipe/live/${id}/reviewed`).set(admin.auth).expect(404);
    expect((await row(id))?.status).toBe('PRACTICE');

    // Nothing of it is in the export, the running one included.
    const exported = await request(server()).get('/v1/auth/me/export').set(host.auth).expect(200);
    expect(exported.body.swipe?.liveStreams ?? []).toEqual([]);
  });

  it("the host's `ready` says practice, and is told when it goes live", async () => {
    const { id, host, hostMember } = await practiceOnAir();
    expect(host.ready.practice).toBe(true);
    // A reload during the practice: a new page reads the same, and the old tab is replaced.
    const again = await enter(hostMember, id);
    expect(again.ready.practice).toBe(true);
    await go(hostMember, id).expect(200);
    await again.next((m) => m.type === 'live');
    const reloaded = await enter(hostMember, id);
    expect(reloaded.ready.practice).toBe(false);
  });

  it('a reload meets no LIVE_ACTIVE: the new practice replaces the open one and closes its room', async () => {
    const host = await makeMember();
    const first = (await startPractice(host).expect(201)).body.id as string;
    const second = (await startPractice(host).expect(201)).body.id as string;
    expect(second).not.toBe(first);
    expect(await row(first)).toBeNull();
    expect((await row(second))?.status).toBe('PRACTICE');
    await vi.waitFor(() => expect(closedRooms()).toContain(first));
    expect(closedRooms()).not.toContain(second);
    expect(await prisma.sfuSeat.count({ where: { room: first, releasedAt: null } })).toBe(0);
  });

  it('a real start replaces the practice and a practice never counts as the Live on air', async () => {
    const host = await makeMember();
    const practice = (await startPractice(host).expect(201)).body.id as string;
    const live = (await startReal(host).expect(201)).body;
    expect(live).not.toHaveProperty('practice');
    expect(await row(practice)).toBeNull();
    await vi.waitFor(() => expect(closedRooms()).toContain(practice));
    expect((await row(live.id))?.status).toBe('LIVE');
    // The Live on air is the host's active Live: a practice cannot start next to it, and it stays.
    const refused = await startPractice(host);
    expect([refused.status, refused.body.code]).toEqual([409, 'LIVE_ACTIVE']);
    expect((await row(live.id))?.status).toBe('LIVE');
    expect(closedRooms()).not.toContain(live.id);
  });

  it('a refused start leaves the practice alone, and a go that came first makes it LIVE_ACTIVE', async () => {
    const host = await makeMember();
    const other = await makeMember();
    const id = (await startPractice(host).expect(201)).body.id as string;

    // A title with a link is refused before anything is written.
    await startPractice(host, { ...practiceBody, title: 'call me at https://example.com' }).expect(
      400,
    );
    // The held case: a report that ended one of their Lives and that the team has not decided.
    await prisma.swipeReport.create({
      data: {
        reporterId: other.id,
        reportedId: host.id,
        reason: 'NON_CONSENSUAL',
        about: 'LIVE',
        liveSnapshot: { streamId: randomUUID(), endedLive: true },
      },
    });
    for (const attempt of [startPractice(host), startReal(host)]) {
      const refused = await attempt;
      expect([refused.status, refused.body.detail]).toEqual([403, 'Publishing is not available']);
    }
    // `go` is held too, and leaves the practice.
    expect((await go(host, id)).status).toBe(403);
    expect((await row(id))?.status).toBe('PRACTICE');
    expect(closedRooms()).not.toContain(id);
    await prisma.swipeReport.deleteMany({ where: { reportedId: host.id } });

    await go(host, id).expect(200);
    const late = await startPractice(host);
    expect([late.status, late.body.code]).toEqual([409, 'LIVE_ACTIVE']);
    expect((await row(id))?.status).toBe('LIVE');
  });

  it('go: the same row and room become the Live, the matches are told once, and twice is the same answer', async () => {
    const host = await makeMember();
    const friend = await makeMember();
    await prisma.swipeMatch.create({
      data: {
        userAId: host.id < friend.id ? host.id : friend.id,
        userBId: host.id < friend.id ? friend.id : host.id,
      },
    });
    const { id, host: page } = await practiceOnAir(host);
    // On air as a practice: nobody is told, and nothing is claimed.
    await pause(300);
    expect((await row(id))?.startNotifiedAt).toBeNull();
    expect(await entries(friend.id, id)).toHaveLength(0);
    const started = await counter('live.started');

    // The setup's declaration is required.
    await go(host, id, {}).expect(400);
    await go(host, id, { consent: true }).expect(400);
    expect((await row(id))?.status).toBe('PRACTICE');

    const first = await go(host, id).expect(200);
    expect(first.body).toMatchObject({ id, mine: true });
    expect(first.body).not.toHaveProperty('practice');
    await page.next((m) => m.type === 'live');
    const after = await row(id);
    expect(after).toMatchObject({ status: 'LIVE', viewerCount: 0, sfuRoom: id });
    await vi.waitFor(async () => expect((await row(id))?.startNotifiedAt).not.toBeNull());
    await vi.waitFor(async () => expect(await entries(friend.id, id)).toHaveLength(1));
    // The same camera and room: nothing was closed, restarted or released.
    expect(closedRooms()).toEqual([]);
    expect(rooms.removeParticipant).not.toHaveBeenCalled();

    const second = await go(host, id).expect(200);
    expect(second.body).toEqual(first.body);
    await pause(300);
    expect(await entries(friend.id, id)).toHaveLength(1);
    expect(await counter('live.started')).toBe(started + 1);
    // Now it is in the list, for the friend.
    const list = await request(server()).get('/v1/swipe/live').set(friend.auth).expect(200);
    expect(list.body.items.some((item: { id: string }) => item.id === id)).toBe(true);
  });

  it("go is the host's: anybody else, and a row that is gone, are a 404", async () => {
    const { id, hostMember } = await practiceOnAir();
    const other = await makeMember();
    await go(other, id).expect(404);
    await go(other, randomUUID()).expect(404);
    expect((await row(id))?.status).toBe('PRACTICE');
    await request(server()).post(`/v1/swipe/live/${id}/end`).set(hostMember.auth).expect(204);
    await go(hostMember, id).expect(404);
  });

  it("go with a standing that changed since the practice is the start's own refusal, and leaves it", async () => {
    const { id, hostMember } = await practiceOnAir();
    await prisma.swipeProfile.update({
      where: { userId: hostMember.id },
      data: { suspendedAt: new Date(), suspendedUntil: new Date(Date.now() + 3_600_000) },
    });
    const refused = await go(hostMember, id);
    expect([refused.status, refused.body.code]).toEqual([403, 'ACCOUNT_SUSPENDED']);
    expect((await row(id))?.status).toBe('PRACTICE');
  });

  it('go racing the end: whichever wins, there is one row and one answer, and a room that fits it', async () => {
    for (let round = 0; round < 3; round += 1) {
      rooms.deleteRoom.mockClear();
      const { id, hostMember } = await practiceOnAir();
      const [went, ended] = await Promise.all([
        go(hostMember, id),
        request(server()).post(`/v1/swipe/live/${id}/end`).set(hostMember.auth),
      ]);
      const after = await row(id);
      // Go won (the end then wrote the Live, which is theirs to end), or the end won (the practice
      // is gone and go found nothing): never a mix. Go may also win and find its Live already ended
      // when it reads the card: a 404 over an ended row.
      const outcome =
        went.status === 200
          ? { winner: 'go', row: after?.status, end: ended.status }
          : { winner: after ? 'both' : 'end', row: after?.status ?? null, go: went.status };
      expect([
        { winner: 'both', row: 'ENDED', go: 404 },
        { winner: 'go', row: 'ENDED', end: 204 },
        { winner: 'end', row: null, go: 404 },
      ]).toContainEqual(outcome);
      await vi.waitFor(() => expect(closedRooms()).toContain(id));
      await prisma.swipeLiveStream.deleteMany({ where: { id } });
    }
  });

  it('go racing the cap: the write that lost has nothing to write', async () => {
    const { id, hostMember } = await practiceOnAir();
    await prisma.swipeLiveStream.update({
      where: { id },
      data: { startedAt: new Date(Date.now() - 31 * 60_000) },
    });
    const service = app.get(SwipeLiveService);
    const [went] = await Promise.all([go(hostMember, id), service.sweep(new Date())]);
    const after = await row(id);
    // Go won before the sweep read the row (it is a Live with a start of now, which the cap never
    // touches), or the sweep deleted it and closed its room first: never a mix.
    const outcome =
      went.status === 200
        ? { winner: 'go', row: after?.status, closed: closedRooms().includes(id) }
        : { winner: 'cap', row: after, go: went.status, closed: closedRooms().includes(id) };
    expect([
      { winner: 'go', row: 'LIVE', closed: false },
      { winner: 'cap', row: null, go: 404, closed: true },
    ]).toContainEqual(outcome);
  });

  it('the host ends a practice by REST and by the socket: the row and the room are gone, a second end is a 404, nothing is counted', async () => {
    const started = await counter('live.started');
    const ended = await counter('live.ended');
    const first = await practiceOnAir();
    await request(server())
      .post(`/v1/swipe/live/${first.id}/end`)
      .set(first.hostMember.auth)
      .expect(204);
    expect(await row(first.id)).toBeNull();
    await vi.waitFor(() => expect(closedRooms()).toContain(first.id));
    await request(server())
      .post(`/v1/swipe/live/${first.id}/end`)
      .set(first.hostMember.auth)
      .expect(404);
    await first.host.next((m) => m.type === 'ended');

    const second = await practiceOnAir();
    second.host.send({ type: 'end' });
    await second.host.next((m) => m.type === 'ended');
    await vi.waitFor(async () => expect(await row(second.id)).toBeNull());
    await vi.waitFor(() => expect(closedRooms()).toContain(second.id));
    expect(await prisma.sfuSeat.count({ where: { room: second.id, releasedAt: null } })).toBe(0);

    // A real Live next to them is the only thing counted.
    const realHost = await makeMember();
    const live = (await startReal(realHost).expect(201)).body.id as string;
    await request(server()).post(`/v1/swipe/live/${live}/end`).set(realHost.auth).expect(204);
    await vi.waitFor(async () => expect(await counter('live.ended')).toBe(ended + 1));
    await pause(300);
    expect(await counter('live.started')).toBe(started + 1);
    expect(await counter('live.ended')).toBe(ended + 1);
  });

  it('the cap: after 30 minutes the sweep deletes a practice and closes its room; a younger one stays', async () => {
    const old = await practiceOnAir();
    const young = await practiceOnAir();
    await prisma.swipeLiveStream.update({
      where: { id: old.id },
      data: { startedAt: new Date(Date.now() - 31 * 60_000) },
    });
    await app.get(SwipeLiveService).sweep(new Date());
    expect(await row(old.id)).toBeNull();
    expect((await row(young.id))?.status).toBe('PRACTICE');
    expect(closedRooms()).toContain(old.id);
    expect(closedRooms()).not.toContain(young.id);
    await old.host.next((m) => m.type === 'ended');
  });

  it('a host who never connected: the practice goes with its room, as a Live would', async () => {
    const host = await makeMember();
    const id = (await startPractice(host).expect(201)).body.id as string;
    await prisma.swipeLiveStream.update({
      where: { id },
      data: { sfuPhase: 'STARTING', sfuPhaseAt: new Date(Date.now() - 5 * 60_000) },
    });
    rooms.listRooms.mockResolvedValue([{ name: id, sid: 'RM_1', creationTime: 1_000n }]);
    rooms.listParticipants.mockResolvedValue([]);
    await app.get(SwipeLiveService).sweep(new Date());
    expect(await row(id)).toBeNull();
    await vi.waitFor(() => expect(closedRooms()).toContain(id));
    expect(await prisma.sfuSeat.count({ where: { room: id, releasedAt: null } })).toBe(0);
  });

  it.each([
    ['while the media server does not answer', () => Promise.reject(new Error('down'))],
    [
      'while nobody is in its room yet',
      (id: string) => Promise.resolve([{ name: id, sid: 'RM_1', creationTime: 1_000n }]),
    ],
  ])('the minute round leaves the seat of an open practice alone %s', async (_when, listed) => {
    const host = await makeMember();
    const id = (await startPractice(host).expect(201)).body.id as string;
    const held = () =>
      prisma.sfuSeat.findMany({
        where: { room: id, releasedAt: null },
        select: { identity: true, kind: true, units: true },
      });
    const before = await held();
    expect(before).toHaveLength(1);
    rooms.listRooms.mockImplementation(() => listed(id));
    await app.get(SwipeLiveService).sweep(new Date());
    expect((await row(id))?.status).toBe('PRACTICE');
    expect(await held()).toEqual(before);
  });

  it('a lost standing deletes the practice and its room', async () => {
    const { id, hostMember } = await practiceOnAir();
    app
      .get(AdultEvents)
      .standing.next({ userId: hostMember.id, scope: 'SWIPE', cause: 'SUSPENDED' });
    await vi.waitFor(async () => expect(await row(id)).toBeNull());
    await vi.waitFor(() => expect(closedRooms()).toContain(id));
  });

  it('a practice is never shared: its card is unavailable, for the host too', async () => {
    const host = await makeMember();
    const friend = await makeMember();
    await prisma.swipeMatch.create({
      data: {
        userAId: host.id < friend.id ? host.id : friend.id,
        userBId: host.id < friend.id ? friend.id : host.id,
      },
    });
    const id = (await startPractice(host).expect(201)).body.id as string;
    const service = app.get(SwipeLiveService);
    expect((await service.shareCards(host.id, [id])).get(id)).toEqual({ state: 'unavailable' });
    expect((await service.shareCards(friend.id, [id])).get(id)).toEqual({ state: 'unavailable' });
    expect(await service.mayShare(host.id, id)).toBe(false);
  });
});

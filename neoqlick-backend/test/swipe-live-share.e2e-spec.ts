import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { JwtService } from '@nestjs/jwt';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
// Before the application module: it sets the environment that module validates.
import { liveRooms } from './live-rooms-harness.js';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/app.setup.js';
import { LIVEKIT_ROOMS } from '../src/common/sfu/sfu.providers.js';
import { Role } from '../src/generated/prisma/client.js';
import { SWIPE_TERMS_VERSION } from '../src/modules/swipe/swipe.schemas.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

/**
 * Sharing a Live in a chat against a real database: the message, the cards a reader gets (computed
 * for them at the time of the read), what a share does not count for, the export and the reports,
 * and the end of the Live and of the accounts. Case tables: swipe-live-share.rules.ts.
 * No text here has a run of digits: the chat's contact guard would refuse it.
 */

type Member = { id: string; nickname: string; auth: { Authorization: string } };
type Msg = Record<string, unknown>;

interface Page {
  ws: WebSocket;
  next: (predicate: (msg: Msg) => boolean) => Promise<Msg>;
}

function open(url: string): Promise<Page> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, { headers: { Origin: 'http://localhost:3000' } });
    const seen: Msg[] = [];
    const waiters: { predicate: (msg: Msg) => boolean; resolve: (msg: Msg) => void }[] = [];
    ws.on('message', (raw) => {
      const msg = JSON.parse(String(raw)) as Msg;
      seen.push(msg);
      const idx = waiters.findIndex((w) => w.predicate(msg));
      if (idx >= 0) waiters.splice(idx, 1)[0]!.resolve(msg);
    });
    ws.once('open', () =>
      resolve({
        ws,
        next: (predicate) => {
          const known = seen.find(predicate);
          if (known) return Promise.resolve(known);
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

describe('Sharing a Swipe Live in a chat (e2e)', () => {
  const tag = randomUUID().slice(0, 8);
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let jwt: JwtService;
  let baseWsUrl: string;
  let seq = 0;
  const pages: Page[] = [];

  const server = () => app.getHttpServer();

  async function makeMember(role: Role = Role.CLIENT): Promise<Member> {
    seq += 1;
    const nickname = `sh_${tag}_${seq}`;
    const user = await prisma.user.create({
      data: {
        email: `e2e-share-${seq}-${tag}@neoqlick.test`,
        name: `Share ${seq}`,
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

  async function match(a: Member, b: Member): Promise<string> {
    const [userAId, userBId] = a.id < b.id ? [a.id, b.id] : [b.id, a.id];
    return (await prisma.swipeMatch.create({ data: { userAId, userBId } })).id;
  }

  async function startLive(
    host: Member,
    audience: 'DECK' | 'MATCHES' = 'DECK',
  ): Promise<{ id: string; body: { share?: boolean } }> {
    const res = await request(server())
      .post('/v1/swipe/live')
      .set(host.auth)
      .send({ title: 'Sharing words', audience, consent: true, ackScreenshots: true })
      .expect(201);
    return { id: res.body.id as string, body: res.body as { share?: boolean } };
  }

  const share = (member: Member, matchId: string, liveId: string) =>
    request(server())
      .post(`/v1/swipe/matches/${matchId}/messages`)
      .set(member.auth)
      .send({ liveId });
  const read = (member: Member, matchId: string, after?: string) =>
    request(server())
      .get(`/v1/swipe/matches/${matchId}/messages`)
      .query(after ? { after } : {})
      .set(member.auth)
      .expect(200);
  const end = (host: Member, liveId: string) =>
    request(server()).post(`/v1/swipe/live/${liveId}/end`).set(host.auth).expect(204);

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(LIVEKIT_ROOMS)
      .useValue(liveRooms)
      .compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({ bufferLogs: true });
    configureApp(app);
    await app.listen(0, '127.0.0.1');
    const addr = app.getHttpServer().address() as AddressInfo;
    baseWsUrl = `ws://127.0.0.1:${addr.port}/v1/swipe/ws`;
    prisma = app.get(PrismaService);
    jwt = app.get(JwtService);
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
        await prisma.swipeReport.deleteMany({ where: { reporterId: { in: ids } } });
        await prisma.swipeLiveStream.deleteMany({ where: { hostId: { in: ids } } });
        await prisma.user.deleteMany({ where: { id: { in: ids } } });
      }
    }
    await app?.close();
  });

  it('a Live card says it can be shared, in the start, the list and the one', async () => {
    const host = await makeMember();
    const viewer = await makeMember();
    const { id, body: started } = await startLive(host);
    expect(started.share).toBe(true);
    const one = await request(server()).get(`/v1/swipe/live/${id}`).set(viewer.auth).expect(200);
    expect(one.body.share).toBe(true);
    const list = await request(server()).get('/v1/swipe/live').set(viewer.auth).expect(200);
    const card = list.body.items.find((item: { id: string }) => item.id === id);
    expect(card.share).toBe(true);
  });

  it('shares a Live, and the partner reads a live card, then an ended one that still arrives in a poll', async () => {
    const host = await makeMember();
    const ana = await makeMember();
    const ben = await makeMember();
    const matchId = await match(ana, ben);
    const { id } = await startLive(host);

    const sent = await share(ana, matchId, id).expect(201);
    expect(sent.body).toEqual({
      id: expect.any(String),
      mine: true,
      text: '',
      createdAt: expect.any(String),
      flashReply: false,
      liveShare: true,
    });
    expect(JSON.stringify(sent.body)).not.toContain(id);
    const row = await prisma.swipeMessage.findUniqueOrThrow({ where: { id: sent.body.id } });
    expect(row).toMatchObject({ liveId: id, liveShare: true, text: '' });

    const first = (await read(ben, matchId)).body;
    expect(first.items).toEqual([
      {
        id: sent.body.id,
        mine: false,
        text: '',
        createdAt: expect.any(String),
        flashReply: false,
        liveShare: true,
      },
    ]);
    expect(first.cards).toEqual([
      {
        messageId: sent.body.id,
        state: 'live',
        live: {
          id,
          title: 'Sharing words',
          host: { nickname: host.nickname, verified: false, photoId: null },
        },
      },
    ]);

    // The matches list says the last message was a share.
    const matches = await request(server()).get('/v1/swipe/matches').set(ben.auth).expect(200);
    expect(matches.body.items[0].lastMessage).toMatchObject({
      text: '',
      mine: false,
      liveShare: true,
    });
    expect(matches.body.items[0].unread).toBe(0);

    await end(host, id);
    // A poll that only asks for what is new still carries the card, now ended, with a name only.
    const poll = (await read(ben, matchId, sent.body.createdAt)).body;
    expect(poll.items).toEqual([]);
    expect(poll.cards).toEqual([
      { messageId: sent.body.id, state: 'ended', live: { host: { nickname: host.nickname } } },
    ]);
    // The row is kept: a share shows no viewer's name and no count, in any state.
    expect(JSON.stringify(poll)).not.toMatch(/viewer/i);
  });

  it('refuses a body that mixes a share with text or a Flash, and one with nothing', async () => {
    const host = await makeMember();
    const ana = await makeMember();
    const ben = await makeMember();
    const matchId = await match(ana, ben);
    const { id } = await startLive(host);
    const post = (body: Record<string, unknown>) =>
      request(server()).post(`/v1/swipe/matches/${matchId}/messages`).set(ana.auth).send(body);
    await post({ liveId: id, text: 'look' }).expect(400);
    await post({ liveId: id, flashId: randomUUID() }).expect(400);
    await post({}).expect(400);
    await post({ liveId: 'nope' }).expect(400);
    await post({ text: 'plain words' }).expect(201);
    expect(await prisma.swipeMessage.count({ where: { matchId } })).toBe(1);
  });

  it('answers the one 404 for a Live that cannot be shared, whatever the reason', async () => {
    const host = await makeMember();
    const ana = await makeMember();
    const ben = await makeMember();
    const matchId = await match(ana, ben);
    const bodies: unknown[] = [];
    const expectGone = async (liveId: string, sender = ana, chat = matchId) => {
      const res = await share(sender, chat, liveId).expect(404);
      // The problem body names the request and its id: what must not differ is what it says.
      const { title, detail, status } = res.body as Record<string, unknown>;
      bodies.push({ title, detail, status });
    };

    // No such Live.
    await expectGone(randomUUID());

    // A Live for matches only, and the sender is not one.
    const closed = await startLive(host, 'MATCHES');
    await expectGone(closed.id);
    await end(host, closed.id);

    // A block with the host.
    const second = await startLive(host);
    await prisma.swipeBlock.create({ data: { blockerId: host.id, blockedId: ana.id } });
    await expectGone(second.id);
    await prisma.swipeBlock.deleteMany({ where: { blockerId: host.id } });

    // The host out of standing.
    await prisma.swipeProfile.update({
      where: { userId: host.id },
      data: { suspendedAt: new Date(), suspendedUntil: null },
    });
    await expectGone(second.id);
    await prisma.swipeProfile.update({
      where: { userId: host.id },
      data: { suspendedAt: null },
    });

    // Not on air any more.
    await end(host, second.id);
    await expectGone(second.id);

    // Whatever the cause, the answer says the same: nothing names it.
    expect(new Set(bodies.map((body) => JSON.stringify(body))).size).toBe(1);
    expect(await prisma.swipeMessage.count({ where: { matchId } })).toBe(0);

    // The chat's own checks: a match that is not the sender's.
    const stranger = await makeMember();
    const live = await startLive(await makeMember());
    await share(stranger, matchId, live.id).expect(404);
  });

  it('a person the host removed cannot share that Live, and reads its card as unavailable', async () => {
    const host = await makeMember();
    const ana = await makeMember();
    const ben = await makeMember();
    const matchId = await match(ana, ben);
    const { id } = await startLive(host);
    // Ben shares first, then Ana is removed from the Live by the host.
    const sent = await share(ben, matchId, id).expect(201);
    expect((await read(ana, matchId)).body.cards[0].state).toBe('live');

    const tickets = await Promise.all(
      [host, ana].map((member) =>
        request(server()).post(`/v1/swipe/live/${id}/ticket`).set(member.auth).expect(200),
      ),
    );
    const hostPage = await open(baseWsUrl);
    const anaPage = await open(baseWsUrl);
    pages.push(hostPage, anaPage);
    hostPage.ws.send(JSON.stringify({ type: 'auth', ticket: tickets[0]!.body.ticket }));
    await hostPage.next((msg) => msg.type === 'ready');
    anaPage.ws.send(JSON.stringify({ type: 'auth', ticket: tickets[1]!.body.ticket }));
    await anaPage.next((msg) => msg.type === 'ready');
    const joined = await hostPage.next((msg) => msg.type === 'viewer-joined');
    hostPage.ws.send(JSON.stringify({ type: 'kick', viewerId: joined.viewerId }));
    await anaPage.next((msg) => msg.type === 'kicked');

    const cards = (await read(ana, matchId)).body.cards;
    expect(cards).toEqual([{ messageId: sent.body.id, state: 'unavailable' }]);
    await share(ana, matchId, id).expect(404);
    // The partner who was not removed still sees it.
    expect((await read(ben, matchId)).body.cards[0].state).toBe('live');
  });

  it('computes each card for its reader: an audience, a block, a host out of standing, a gone row', async () => {
    const host = await makeMember();
    const ana = await makeMember();
    const ben = await makeMember();
    const matchId = await match(ana, ben);
    // The host is a match of Ana only: a Live for matches is hers to share and not Ben's to open.
    await match(host, ana);
    const { id } = await startLive(host, 'MATCHES');
    const sent = await share(ana, matchId, id).expect(201);
    const state = async (member: Member) => (await read(member, matchId)).body.cards[0];

    expect(await state(ana)).toMatchObject({ state: 'live' });
    expect(await state(ben)).toEqual({ messageId: sent.body.id, state: 'unavailable' });
    // The same read once Ben is a match of the host's.
    await match(host, ben);
    expect(await state(ben)).toMatchObject({ state: 'live', live: { id } });

    // A block either way with the host.
    await prisma.swipeBlock.create({ data: { blockerId: ben.id, blockedId: host.id } });
    expect(await state(ben)).toEqual({ messageId: sent.body.id, state: 'unavailable' });
    await prisma.swipeBlock.deleteMany({ where: { blockerId: ben.id } });
    expect(await state(ben)).toMatchObject({ state: 'live' });

    // The host loses their standing: on air or ended, nobody else can read the card.
    await prisma.swipeProfile.update({
      where: { userId: host.id },
      data: { suspendedAt: new Date(), suspendedUntil: null },
    });
    expect(await state(ben)).toEqual({ messageId: sent.body.id, state: 'unavailable' });
    expect(await state(ana)).toEqual({ messageId: sent.body.id, state: 'unavailable' });
    await prisma.swipeProfile.update({ where: { userId: host.id }, data: { suspendedAt: null } });

    // Ended: the card is `ended`, with the host's name only.
    await end(host, id);
    expect(await state(ben)).toEqual({
      messageId: sent.body.id,
      state: 'ended',
      live: { host: { nickname: host.nickname } },
    });
  });

  it('a share whose Live row is gone is unavailable and stays a share', async () => {
    const host = await makeMember();
    const ana = await makeMember();
    const ben = await makeMember();
    const matchId = await match(ana, ben);
    const { id } = await startLive(host);
    const sent = await share(ana, matchId, id).expect(201);
    await end(host, id);
    await prisma.swipeLiveStream.delete({ where: { id } });

    const row = await prisma.swipeMessage.findUniqueOrThrow({ where: { id: sent.body.id } });
    expect(row).toMatchObject({ liveId: null, liveShare: true });
    const page = (await read(ben, matchId)).body;
    expect(page.items[0]).toMatchObject({ liveShare: true, text: '' });
    expect(page.cards).toEqual([{ messageId: sent.body.id, state: 'unavailable' }]);
  });

  it('a host’s deleted account leaves the chat with an unavailable card, the sender’s takes the message', async () => {
    const admin = await makeMember(Role.ADMIN);
    const host = await makeMember();
    const ana = await makeMember();
    const ben = await makeMember();
    const matchId = await match(ana, ben);
    const { id } = await startLive(host);
    const sent = await share(ana, matchId, id).expect(201);

    await request(server()).delete(`/v1/admin/users/${host.id}`).set(admin.auth).expect(204);
    const page = (await read(ben, matchId)).body;
    expect(page.cards).toEqual([{ messageId: sent.body.id, state: 'unavailable' }]);

    await request(server()).delete(`/v1/admin/users/${ana.id}`).set(admin.auth).expect(204);
    expect(await prisma.swipeMessage.count({ where: { id: sent.body.id } })).toBe(0);
  });

  it('shares count for nothing: five of each do not open the chat to contact details, five written do', async () => {
    const host = await makeMember();
    const ana = await makeMember();
    const ben = await makeMember();
    const matchId = await match(ana, ben);
    const { id } = await startLive(host);
    for (let turn = 0; turn < 5; turn += 1) {
      await share(ana, matchId, id).expect(201);
      await share(ben, matchId, id).expect(201);
    }
    const contact = (member: Member) =>
      request(server())
        .post(`/v1/swipe/matches/${matchId}/messages`)
        .set(member.auth)
        .send({ text: 'write to me at someone@example.com' });
    const refused = await contact(ana);
    expect(refused.status).toBe(400);
    // Written messages do count: five written by each open it.
    for (let turn = 0; turn < 5; turn += 1) {
      for (const member of [ana, ben]) {
        await request(server())
          .post(`/v1/swipe/matches/${matchId}/messages`)
          .set(member.auth)
          .send({ text: 'plain words' })
          .expect(201);
      }
    }
    const allowed = await contact(ana);
    expect(allowed.status).toBe(201);
  });

  it('the export lists a share as a share with an empty text and never its Live', async () => {
    const host = await makeMember();
    const ana = await makeMember();
    const ben = await makeMember();
    const matchId = await match(ana, ben);
    const { id } = await startLive(host);
    await share(ana, matchId, id).expect(201);
    const res = await request(server()).get('/v1/auth/me/export').set(ana.auth).expect(200);
    expect(res.body.swipe.messagesSent).toEqual([
      { text: '', createdAt: expect.any(String), flashReply: false, liveShare: true },
    ]);
    expect(JSON.stringify(res.body)).not.toContain(id);
  });

  it('a chat report marks the share in its transcript and names no Live', async () => {
    const host = await makeMember();
    const ana = await makeMember();
    const ben = await makeMember();
    const matchId = await match(ana, ben);
    const { id } = await startLive(host);
    await share(ana, matchId, id).expect(201);
    await request(server())
      .post(`/v1/swipe/matches/${matchId}/messages`)
      .set(ana.auth)
      .send({ text: 'plain words' })
      .expect(201);
    await request(server())
      .post('/v1/swipe/reports')
      .set(ben.auth)
      .send({ matchId, reason: 'SPAM' })
      .expect(204);
    const report = await prisma.swipeReport.findFirstOrThrow({ where: { reporterId: ben.id } });
    expect(report.transcript).toEqual([
      { from: 'reported', text: '', at: expect.any(String), liveShare: true },
      { from: 'reported', text: 'plain words', at: expect.any(String) },
    ]);
    expect(JSON.stringify(report.transcript)).not.toContain(id);
  });
});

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
 * The hidden words of a host against a real database: the three routes (pages, duplicates, whose
 * words they are, the gate), the filter in a room with two sockets, the export and the account's
 * deletion. Case tables: swipe-live-hidden-words.rules.ts.
 */

type Member = { id: string; nickname: string; auth: { Authorization: string } };
type Msg = Record<string, unknown>;

interface Page {
  ws: WebSocket;
  /** Everything the socket heard, in order. */
  seen: Msg[];
  send: (msg: Msg) => void;
  next: (predicate: (msg: Msg) => boolean) => Promise<Msg>;
  texts: () => unknown[];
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
        seen,
        send: (msg) => ws.send(JSON.stringify(msg)),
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
        texts: () => seen.filter((msg) => msg.type === 'comment').map((msg) => msg.text),
      }),
    );
    ws.once('error', reject);
  });
}

describe('Hidden words of a Swipe Live (e2e)', () => {
  const tag = randomUUID().slice(0, 8);
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let jwt: JwtService;
  let baseWsUrl: string;
  let seq = 0;
  let markers = 0;
  const pages: Page[] = [];

  const server = () => app.getHttpServer();

  async function makeMember(options: { profile?: boolean; role?: Role } = {}): Promise<Member> {
    seq += 1;
    const nickname = `hw_${tag}_${seq}`;
    const user = await prisma.user.create({
      data: {
        email: `e2e-hidden-${seq}-${tag}@neoqlick.test`,
        name: `Hidden ${seq}`,
        username: nickname,
        passwordHash: 'test-hash',
        role: options.role ?? Role.CLIENT,
        isActive: true,
        birthYear: 1994,
        gender: 'MAN',
        country: 'ES',
        adultConfirmedAt: new Date(),
      },
    });
    if (options.profile !== false) {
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
    }
    const token = jwt.sign({ sub: user.id, email: user.email, role: user.role });
    return { id: user.id, nickname, auth: { Authorization: `Bearer ${token}` } };
  }

  const add = (member: Member, words: unknown) =>
    request(server()).post('/v1/swipe/hidden-words').set(member.auth).send({ words });
  const list = (member: Member, after?: string) =>
    request(server())
      .get('/v1/swipe/hidden-words')
      .query(after ? { after } : {})
      .set(member.auth);
  const wordsOf = async (member: Member) =>
    (await list(member).expect(200)).body.items.map((item: { word: string }) => item.word);

  async function startLive(host: Member): Promise<string> {
    const res = await request(server())
      .post('/v1/swipe/live')
      .set(host.auth)
      .send({ title: 'Words', audience: 'DECK', consent: true, ackScreenshots: true })
      .expect(201);
    return res.body.id as string;
  }

  /** Takes a ticket and joins the room as a page of protocol 2. */
  async function enter(member: Member, streamId: string): Promise<Page> {
    const res = await request(server())
      .post(`/v1/swipe/live/${streamId}/ticket`)
      .set(member.auth)
      .expect(200);
    const page = await open(baseWsUrl);
    pages.push(page);
    page.send({ type: 'auth', ticket: res.body.ticket, v: 2 });
    await page.next((msg) => msg.type === 'ready');
    return page;
  }

  /**
   * What a viewer says, in order, then a plain comment after them: the viewer's comments keep their
   * order, so once the host has the last one, every earlier one was settled (at most 4 texts: a
   * socket may send 5 comments in 10 seconds).
   */
  async function say(viewer: Page, host: Page, ...texts: string[]): Promise<void> {
    // Letters only: a run of digits reads as a phone number, and the room refuses it.
    markers += 1;
    const marker = `marker ${String.fromCharCode(96 + markers)}`;
    for (const text of [...texts, marker]) viewer.send({ type: 'comment', text });
    await host.next((msg) => msg.type === 'comment' && msg.text === marker);
  }
  const hears = (page: Page, text: string) =>
    page.next((msg) => msg.type === 'comment' && msg.text === text);
  const visible = (page: Page) =>
    page.texts().filter((text) => !String(text).startsWith('marker '));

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
        await prisma.swipeLiveStream.deleteMany({ where: { hostId: { in: ids } } });
        await prisma.user.deleteMany({ where: { id: { in: ids } } });
      }
    }
    await app?.close();
  });

  describe('the routes', () => {
    it('need a signed-in member in good standing', async () => {
      await request(server()).get('/v1/swipe/hidden-words').expect(401);
      await request(server())
        .post('/v1/swipe/hidden-words')
        .send({ words: ['a'] })
        .expect(401);
      await request(server()).delete(`/v1/swipe/hidden-words/${randomUUID()}`).expect(401);

      // An account that never entered Swipe (terms not accepted) has no gate open.
      const outsider = await makeMember({ profile: false });
      await list(outsider).expect(409);
      await add(outsider, ['word']).expect(409);
      await request(server())
        .delete(`/v1/swipe/hidden-words/${randomUUID()}`)
        .set(outsider.auth)
        .expect(409);

      const suspended = await makeMember();
      await prisma.swipeProfile.update({
        where: { userId: suspended.id },
        data: { suspendedAt: new Date(), suspendedUntil: null },
      });
      await list(suspended).expect(403);
      await add(suspended, ['word']).expect(403);
      expect(await prisma.swipeLiveHiddenWord.count({ where: { userId: suspended.id } })).toBe(0);
    });

    it('add words once per normalised key and list them as { id, word }', async () => {
      const ana = await makeMember();
      const first = await add(ana, ['Café', 'red flag']).expect(200);
      expect((first.body.items as { word: string }[]).map((item) => item.word).toSorted()).toEqual([
        'Café',
        'red flag',
      ]);
      // The same word again, in other letters and in other requests, changes nothing.
      await add(ana, ['cafe', 'CAFÉ', 'Red-Flag']).expect(200);
      const again = await add(ana, ['CAFE']).expect(200);
      expect(again.body.items).toEqual([{ id: expect.any(String) as string, word: 'Café' }]);
      const page = (await list(ana).expect(200)).body as {
        items: { id: string; word: string }[];
        next: string | null;
      };
      expect(page.items.map((item) => item.word).toSorted()).toEqual(['Café', 'red flag']);
      expect(page.next).toBeNull();
      expect(Object.keys(page.items[0]!).toSorted()).toEqual(['id', 'word']);
      const rows = await prisma.swipeLiveHiddenWord.findMany({ where: { userId: ana.id } });
      expect(rows.map((row) => row.key).toSorted()).toEqual(['cafe', 'red flag']);
    });

    it('refuse what cannot be a word with a 400 that does not repeat it', async () => {
      const ana = await makeMember();
      for (const body of [
        [],
        Array.from({ length: 51 }, (_, i) => `w${i}`),
        ['$$'],
        ['x'.repeat(41)],
        ['ﬃ'.repeat(14)],
        ['fine', '   '],
        ['a\u0000b'],
        ['a\ud800'],
        [7],
      ]) {
        await add(ana, body).expect(400);
      }
      const secret = await add(ana, ['private-text-here', '$$']).expect(400);
      expect(JSON.stringify(secret.body)).not.toContain('private-text-here');
      await request(server()).post('/v1/swipe/hidden-words').set(ana.auth).send({}).expect(400);
      expect(await wordsOf(ana)).toEqual([]);
      await request(server()).get('/v1/swipe/hidden-words?after=nope').set(ana.auth).expect(400);
    });

    it('page by 50, with no limit on how many a person keeps', async () => {
      const ana = await makeMember();
      await add(
        ana,
        Array.from({ length: 50 }, (_, i) => `first${i}`),
      ).expect(200);
      await add(
        ana,
        Array.from({ length: 50 }, (_, i) => `second${i}`),
      ).expect(200);
      await add(
        ana,
        Array.from({ length: 7 }, (_, i) => `third${i}`),
      ).expect(200);

      const first = (await list(ana).expect(200)).body as {
        items: { id: string }[];
        next: string | null;
      };
      expect(first.items).toHaveLength(50);
      expect(first.next).toBe(first.items[49]!.id);
      const second = (await list(ana, first.next!).expect(200)).body as typeof first;
      expect(second.items).toHaveLength(50);
      expect(second.next).toBe(second.items[49]!.id);
      const third = (await list(ana, second.next!).expect(200)).body as typeof first;
      expect(third.items).toHaveLength(7);
      expect(third.next).toBeNull();
      // The latest first: the last words added open the list, and the first ones close it.
      const words = (page: typeof first) =>
        (page.items as { id: string; word: string }[]).map((item) => item.word);
      expect(
        words(first)
          .slice(0, 7)
          .every((word) => word.startsWith('third')),
      ).toBe(true);
      expect(words(third).every((word) => word.startsWith('first'))).toBe(true);
      const ids = [...first.items, ...second.items, ...third.items].map((item) => item.id);
      expect(new Set(ids).size).toBe(107);
    });

    it('a page survives the deletion of the word it ended at', async () => {
      const ana = await makeMember();
      await add(
        ana,
        Array.from({ length: 50 }, (_, i) => `w${i}`),
      ).expect(200);
      await add(ana, ['more1', 'more2']).expect(200);
      const first = (await list(ana).expect(200)).body as {
        items: { id: string }[];
        next: string;
      };
      await request(server())
        .delete(`/v1/swipe/hidden-words/${first.next}`)
        .set(ana.auth)
        .expect(204);
      const rest = (await list(ana, first.next).expect(200)).body as { items: unknown[] };
      expect(rest.items).toHaveLength(2);
    });

    it("never show or delete another person's word", async () => {
      const ana = await makeMember();
      const ben = await makeMember();
      await add(ana, ['mine']).expect(200);
      await add(ben, ['mine', 'his']).expect(200);
      expect(await wordsOf(ana)).toEqual(['mine']);
      const anaWord = await prisma.swipeLiveHiddenWord.findFirstOrThrow({
        where: { userId: ana.id },
      });

      // Ben never reads her id; his delete of it is a 204 that does nothing.
      expect(JSON.stringify((await list(ben).expect(200)).body)).not.toContain(anaWord.id);
      await request(server())
        .delete(`/v1/swipe/hidden-words/${anaWord.id}`)
        .set(ben.auth)
        .expect(204);
      expect(await wordsOf(ana)).toEqual(['mine']);
      expect((await wordsOf(ben)).toSorted()).toEqual(['his', 'mine']);
    });

    it('delete a word, 204 also when it is gone or never was, 400 for a bad id', async () => {
      const ana = await makeMember();
      await add(ana, ['one', 'two']).expect(200);
      const [one] = (await list(ana).expect(200)).body.items as { id: string; word: string }[];
      await request(server()).delete(`/v1/swipe/hidden-words/${one!.id}`).set(ana.auth).expect(204);
      await request(server()).delete(`/v1/swipe/hidden-words/${one!.id}`).set(ana.auth).expect(204);
      await request(server())
        .delete(`/v1/swipe/hidden-words/${randomUUID()}`)
        .set(ana.auth)
        .expect(204);
      await request(server()).delete('/v1/swipe/hidden-words/nope').set(ana.auth).expect(400);
      expect(await wordsOf(ana)).toHaveLength(1);
      // Typing the removed word again keeps it again.
      await add(ana, [one!.word]).expect(200);
      expect(await wordsOf(ana)).toHaveLength(2);
    });
  });

  describe('the room', () => {
    it('a comment with a hidden word reaches only its author, and is not kept', async () => {
      const host = await makeMember();
      const viewer = await makeMember();
      const second = await makeMember();
      const other = await makeMember();
      await add(host, ['secret', 'red flag', '🍑', 'año']).expect(200);
      const streamId = await startLive(host);
      const hostPage = await enter(host, streamId);
      const viewerPage = await enter(viewer, streamId);
      const secondPage = await enter(second, streamId);
      const otherPage = await enter(other, streamId);

      const hidden = ['a SECRET here', 'what a Red-Flag', 'peach 🍑', 'este AÑO'];
      await say(viewerPage, hostPage, ...hidden);
      // Not whole words, a different order, a different letter: these pass.
      const passing = ['secrets and classy', 'flag red', 'este ano'];
      await say(secondPage, hostPage, ...passing);
      await hears(otherPage, 'este ano');
      await hears(viewerPage, 'este ano');

      expect(visible(viewerPage)).toEqual([...hidden, ...passing]);
      expect(visible(secondPage)).toEqual(passing);
      expect(visible(hostPage)).toEqual(passing);
      expect(visible(otherPage)).toEqual(passing);

      // It was not kept: the host cannot pin it, with the id its author's page was sent.
      const hiddenId = viewerPage.seen.find((msg) => msg.text === 'a SECRET here')!.id;
      hostPage.send({ type: 'pin', commentId: hiddenId });
      expect((await hostPage.next((msg) => msg.type === 'error')).code).toBe('COMMENT_GONE');
      const kept = hostPage.seen.find((msg) => msg.text === 'este ano')!.id;
      hostPage.send({ type: 'pin', commentId: kept });
      await hostPage.next((msg) => msg.type === 'pinned' && msg.comment !== null);
    });

    it("the host's own comments are never hidden, and a word added in a room that had none works at once", async () => {
      const host = await makeMember();
      const viewer = await makeMember();
      const streamId = await startLive(host);
      const hostPage = await enter(host, streamId);
      const viewerPage = await enter(viewer, streamId);

      viewerPage.send({ type: 'comment', text: 'later is fine now' });
      await hears(hostPage, 'later is fine now');

      await add(host, ['later']).expect(200);
      await say(viewerPage, hostPage, 'later is hidden now');
      expect(hostPage.texts()).not.toContain('later is hidden now');
      expect(viewerPage.texts()).toContain('later is hidden now');

      hostPage.send({ type: 'comment', text: 'later, says the host' });
      await viewerPage.next((msg) => msg.type === 'comment' && msg.text === 'later, says the host');

      // Removing the word works from the next comment, and the room keeps looking meanwhile.
      const word = await prisma.swipeLiveHiddenWord.findFirstOrThrow({
        where: { userId: host.id },
      });
      await request(server())
        .delete(`/v1/swipe/hidden-words/${word.id}`)
        .set(host.auth)
        .expect(204);
      viewerPage.send({ type: 'comment', text: 'later again' });
      await hears(hostPage, 'later again');
    });

    it('works for a page of protocol 1 and a viewer who has the word hidden for another host only', async () => {
      const host = await makeMember();
      const otherHost = await makeMember();
      const viewer = await makeMember();
      await add(otherHost, ['secret']).expect(200);
      await add(host, ['hidden']).expect(200);
      const streamId = await startLive(host);
      const hostPage = await enter(host, streamId);
      const ticket = await request(server())
        .post(`/v1/swipe/live/${streamId}/ticket`)
        .set(viewer.auth)
        .expect(200);
      const old = await open(baseWsUrl);
      pages.push(old);
      old.send({ type: 'auth', ticket: ticket.body.ticket });
      await old.next((msg) => msg.type === 'ready');

      // The words are the host's: another member's list is nothing to this room.
      old.send({ type: 'comment', text: 'secret is fine here' });
      await hears(hostPage, 'secret is fine here');
      await say(old, hostPage, 'a hidden one');
      expect(hostPage.texts()).not.toContain('a hidden one');
      expect(old.texts()).toContain('a hidden one');
    });
  });

  describe('the export and the account', () => {
    it('the export lists the words and their dates, and only the caller’s own', async () => {
      const ana = await makeMember();
      const ben = await makeMember();
      await add(ana, ['Café', 'red flag']).expect(200);
      await add(ben, ['his']).expect(200);
      const res = await request(server()).get('/v1/auth/me/export').set(ana.auth).expect(200);
      const exported = res.body.swipe.liveHiddenWords as { word: string; date: string }[];
      expect(exported.map((entry) => entry.word).toSorted()).toEqual(['Café', 'red flag']);
      for (const entry of exported) {
        expect(Object.keys(entry).toSorted()).toEqual(['date', 'word']);
        expect(Number.isNaN(Date.parse(entry.date))).toBe(false);
      }
      expect(exported).toHaveLength(2);
    });

    it('a member with only hidden words still has a Swipe part in the export', async () => {
      const ana = await makeMember({ profile: false });
      await prisma.swipeLiveHiddenWord.create({
        data: { userId: ana.id, word: 'Only', key: 'only' },
      });
      const res = await request(server()).get('/v1/auth/me/export').set(ana.auth).expect(200);
      expect(res.body.swipe.liveHiddenWords).toHaveLength(1);
    });

    it("the account's deletion takes the words with it and leaves other people's", async () => {
      const admin = await makeMember({ role: Role.ADMIN });
      const ana = await makeMember();
      const ben = await makeMember();
      await add(ana, ['one', 'two']).expect(200);
      await add(ben, ['one']).expect(200);
      await request(server()).delete(`/v1/admin/users/${ana.id}`).set(admin.auth).expect(204);
      expect(await prisma.swipeLiveHiddenWord.count({ where: { userId: ana.id } })).toBe(0);
      expect(await wordsOf(ben)).toEqual(['one']);
    });
  });
});

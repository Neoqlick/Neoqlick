import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/app.setup.js';
import { MailService } from '../src/modules/mail/mail.service.js';
import { AppConfigService } from '../src/config/app-config.service.js';
import { SWIPE_TERMS_VERSION } from '../src/modules/swipe/swipe.schemas.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

const tag = randomUUID().slice(0, 5);
const MINUTE = 60_000;
const T0 = Date.parse('2026-11-01T10:00:00.000Z');
const at = (minutes: number) => new Date(T0 + minutes * MINUTE);

interface Person {
  id: string;
  name: string;
  auth: { Authorization: string; 'X-Forwarded-For': string };
}

interface Item {
  app: string;
  id: string;
  name: string;
  unread: number;
  mine: boolean;
  lastMessageAt: string | null;
  createdAt: string;
}

interface Inbox {
  items: Item[];
  nextCursor: string | null;
  apps: Record<string, string>;
}

const pair = (a: Person, b: Person) =>
  a.id < b.id ? { userAId: a.id, userBId: b.id } : { userAId: b.id, userBId: a.id };

describe('Inbox (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let cruisingVersion: string;
  let made = 0;
  const created: string[] = [];

  const server = () => app.getHttpServer();

  async function person(role: 'CLIENT' | 'ADMIN' = 'CLIENT'): Promise<Person> {
    made += 1;
    const name = `i${tag}${made}`;
    const user = await prisma.user.create({
      data: {
        email: `e2e-inbox-${name}@neoqlick.test`,
        name,
        passwordHash: 'x',
        username: name,
        birthYear: 1990,
        adultConfirmedAt: new Date(),
        role,
      },
    });
    created.push(user.id);
    const token = await app
      .get(JwtService)
      .signAsync({ sub: user.id, email: user.email, name, role });
    return {
      id: user.id,
      name,
      auth: { Authorization: `Bearer ${token}`, 'X-Forwarded-For': `10.92.${made}.1` },
    };
  }

  async function swipeProfile(who: Person, extra: object = {}, nickname = who.name) {
    await prisma.swipeProfile.create({
      data: {
        userId: who.id,
        adultConfirmedAt: new Date(),
        termsVersion: SWIPE_TERMS_VERSION,
        termsAcceptedAt: new Date(),
        nickname,
        ...extra,
      },
    });
  }

  async function cruisingProfile(who: Person, extra: object = {}, nickname = who.name) {
    await prisma.cruisingProfile.create({
      data: {
        userId: who.id,
        birthYear: 1990,
        termsVersion: cruisingVersion,
        acceptedAt: new Date(),
        nickname,
        ...extra,
      },
    });
  }

  /** A Swipe match with no message, made at `createdAt`, or moved at `lastMessageAt`. */
  function match(a: Person, b: Person, createdAt: Date, lastMessageAt?: Date) {
    return prisma.swipeMatch.create({
      data: { ...pair(a, b), createdAt, lastMessageAt: lastMessageAt ?? null },
    });
  }

  function conversation(a: Person, b: Person, createdAt: Date, lastMessageAt?: Date) {
    return prisma.cruisingConversation.create({
      data: { ...pair(a, b), starterId: a.id, createdAt, lastMessageAt: lastMessageAt ?? null },
    });
  }

  const swipeSays = (matchId: string, sender: Person, when: Date, text = 'secret swipe text') =>
    prisma.swipeMessage.create({ data: { matchId, senderId: sender.id, text, createdAt: when } });

  const cruisingSays = (
    conversationId: string,
    sender: Person,
    when: Date,
    text = 'secret cruising text',
  ) =>
    prisma.cruisingMessage.create({
      data: { conversationId, senderId: sender.id, text, createdAt: when },
    });

  const inbox = (who: Person, query = '') =>
    request(server()).get(`/v1/inbox${query}`).set(who.auth);

  async function read(who: Person, query = ''): Promise<Inbox> {
    const res = await inbox(who, query).expect(200);
    return res.body as Inbox;
  }

  /** A person in both apps with a partner in each. */
  async function both() {
    const me = await person();
    await swipeProfile(me);
    await cruisingProfile(me);
    return me;
  }

  async function partner(inSwipe: boolean, inCruising: boolean) {
    const other = await person();
    if (inSwipe) await swipeProfile(other);
    if (inCruising) await cruisingProfile(other);
    return other;
  }

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({ bufferLogs: true });
    configureApp(app);
    await app.init();
    prisma = app.get(PrismaService);
    cruisingVersion = app.get(AppConfigService).cruisingTermsVersion;
    vi.spyOn(app.get(MailService), 'send').mockResolvedValue(undefined as never);
  });

  afterAll(async () => {
    await prisma?.user.deleteMany({ where: { id: { in: created } } });
    await app?.close();
  });

  describe('merge and order', () => {
    it('interleaves both apps by activity and sorts a new match by when it was made', async () => {
      const me = await both();
      const [s1, s2, c1, c2] = await Promise.all([
        partner(true, false),
        partner(true, false),
        partner(false, true),
        partner(false, true),
      ]);
      await match(me, s1!, at(0), at(50));
      await match(me, s2!, at(40)); // never wrote: sorts by createdAt
      await conversation(me, c1!, at(0), at(60));
      await conversation(me, c2!, at(10), at(20));

      const body = await read(me);
      expect(body.items.map((item) => item.name)).toEqual([c1!.name, s1!.name, s2!.name, c2!.name]);
      expect(body.items.map((item) => item.app)).toEqual([
        'CRUISING',
        'SWIPE',
        'SWIPE',
        'CRUISING',
      ]);
      expect(body.items[2]!.lastMessageAt).toBeNull();
      expect(body.apps).toEqual({ SWIPE: 'OK', CRUISING: 'OK' });
      expect(body.nextCursor).toBeNull();
    });

    it('walks the cursor without skipping or repeating, ties across apps included', async () => {
      const me = await both();
      const when = at(100);
      const peers = await Promise.all(
        Array.from({ length: 7 }, (_, i) => partner(i % 2 === 0, i % 2 === 1)),
      );
      const expected: string[] = [];
      for (const [i, peer] of peers.entries()) {
        // Every second row has the same time, in both apps.
        const moved = i < 4 ? when : at(100 - i);
        const row =
          i % 2 === 0
            ? await match(me, peer, at(0), moved)
            : await conversation(me, peer, at(0), moved);
        expected.push(`${i % 2 === 0 ? 'SWIPE' : 'CRUISING'}:${row.id}`);
      }
      const seen: string[] = [];
      let cursor: string | null = null;
      let pages = 0;
      do {
        const body: Inbox = await read(me, `?limit=2${cursor ? `&cursor=${cursor}` : ''}`);
        expect(body.items.length).toBeLessThanOrEqual(2);
        seen.push(...body.items.map((item) => `${item.app}:${item.id}`));
        cursor = body.nextCursor;
        pages += 1;
      } while (cursor && pages < 10);
      expect(pages).toBe(4);
      expect(new Set(seen).size).toBe(7);
      expect([...seen].toSorted()).toEqual([...expected].toSorted());
      // The same order as one big page.
      const whole = await read(me, '?limit=50');
      expect(whole.items.map((item) => `${item.app}:${item.id}`)).toEqual(seen);
    });

    it('does not lose a row when a new message arrives between pages', async () => {
      const me = await both();
      const peers = await Promise.all([
        partner(true, false),
        partner(true, false),
        partner(true, false),
      ]);
      const rows: Awaited<ReturnType<typeof match>>[] = [];
      for (const [i, peer] of peers.entries()) rows.push(await match(me, peer, at(0), at(30 - i)));
      const first = await read(me, '?limit=2');
      // The oldest row moves to the head while the person reads.
      await prisma.swipeMatch.update({
        where: { id: rows[2]!.id },
        data: { lastMessageAt: at(500) },
      });
      const second = await read(me, `?limit=2&cursor=${first.nextCursor}`);
      const ids = [...first.items, ...second.items].map((item) => item.id);
      expect(ids).toContain(rows[0]!.id);
      expect(ids).toContain(rows[1]!.id);
      expect(ids.filter((id) => id === rows[2]!.id).length).toBeLessThanOrEqual(1);
    });

    it('filters by app and by unread, and refuses what the contract does not have', async () => {
      const me = await both();
      const s = await partner(true, false);
      const c = await partner(false, true);
      const m = await match(me, s, at(0), at(5));
      const k = await conversation(me, c, at(0), at(6));
      await swipeSays(m.id, s, at(5));
      expect((await read(me, '?app=SWIPE')).items.map((item) => item.id)).toEqual([m.id]);
      expect((await read(me, '?app=CRUISING')).items.map((item) => item.id)).toEqual([k.id]);
      expect((await read(me, '?unread=true')).items.map((item) => item.id)).toEqual([m.id]);
      expect((await read(me, '?limit=1')).items).toHaveLength(1);
      await inbox(me, '?app=VIDEOCHAT').expect(400);
      await inbox(me, '?app=swipe').expect(400);
      await inbox(me, '?cursor=nope').expect(400);
      await inbox(me, '?limit=51').expect(400);
      await inbox(me, '?limit=0').expect(400);
      await inbox(me, '?unread=maybe').expect(400);
    });

    it('needs a signed-in account and answers without cache', async () => {
      await request(server()).get('/v1/inbox').expect(401);
      const me = await both();
      const res = await inbox(me).expect(200);
      expect(res.headers['cache-control']).toBe('private, no-store');
    });

    it('is limited to 60 reads a minute per member', async () => {
      const me = await both();
      for (let i = 0; i < 60; i += 1) expect((await inbox(me)).status).toBe(200);
      expect((await inbox(me)).status).toBe(429);
      // Another member is not slowed down by it.
      await inbox(await both()).expect(200);
    });
  });

  describe('identity', () => {
    it('keeps two conversations with the same name in two apps as two unlinked rows', async () => {
      const me = await both();
      const sameInSwipe = await person();
      const sameInCruising = await person();
      await swipeProfile(sameInSwipe, {}, `twin${tag}`);
      await cruisingProfile(sameInCruising, {}, `twin${tag}`);
      const m = await match(me, sameInSwipe, at(0), at(2));
      const k = await conversation(me, sameInCruising, at(0), at(1));
      const body = await read(me);
      expect(body.items).toHaveLength(2);
      expect(body.items.map((item) => item.name)).toEqual([`twin${tag}`, `twin${tag}`]);
      expect(body.items.map((item) => item.id)).toEqual([m.id, k.id]);
      expect(Object.keys(body).toSorted()).toEqual(['apps', 'items', 'nextCursor']);
    });

    it("names a row by its own app's profile only", async () => {
      const me = await both();
      const other = await person();
      await swipeProfile(other, {}, `sw${tag}x`);
      await cruisingProfile(other, {}, `cr${tag}x`);
      await match(me, other, at(0), at(2));
      await conversation(me, other, at(0), at(1));
      let body = await read(me);
      expect(body.items.map((item) => item.name)).toEqual([`sw${tag}x`, `cr${tag}x`]);
      await prisma.swipeProfile.update({
        where: { userId: other.id },
        data: { nickname: `sw${tag}y` },
      });
      body = await read(me);
      expect(body.items.map((item) => item.name)).toEqual([`sw${tag}y`, `cr${tag}x`]);
    });

    it('holds nothing beyond the listed fields: no text, photo, badge, age or country', async () => {
      const me = await both();
      const other = await partner(true, false);
      const m = await match(me, other, at(0), at(2));
      await swipeSays(m.id, other, at(2));
      const body = await read(me);
      expect(Object.keys(body.items[0]!).toSorted()).toEqual(
        ['app', 'createdAt', 'id', 'lastMessageAt', 'mine', 'name', 'unread'].toSorted(),
      );
      expect(JSON.stringify(body)).not.toContain('secret swipe text');
    });

    it("does not show another person's conversations, and takes no id", async () => {
      const me = await both();
      const a = await partner(true, true);
      const b = await partner(true, true);
      await match(a, b, at(0), at(2));
      await conversation(a, b, at(0), at(2));
      expect((await read(me)).items).toEqual([]);
      expect((await read(a)).items).toHaveLength(2);
    });
  });

  describe('unread and who spoke last', () => {
    it('counts what the partner wrote after my read mark and follows when I open the chat', async () => {
      const me = await both();
      const other = await partner(true, true);
      const m = await match(me, other, at(0), at(12));
      await swipeSays(m.id, other, at(10));
      await swipeSays(m.id, other, at(11));
      await swipeSays(m.id, me, at(12));
      const k = await conversation(me, other, at(0), at(20));
      await cruisingSays(k.id, me, at(20));

      let body = await read(me);
      const swipeRow = body.items.find((item) => item.app === 'SWIPE')!;
      const cruisingRow = body.items.find((item) => item.app === 'CRUISING')!;
      expect(swipeRow.unread).toBe(2);
      expect(swipeRow.mine).toBe(true);
      expect(cruisingRow.unread).toBe(0);
      expect(cruisingRow.mine).toBe(true);
      expect((await read(me, '?unread=true')).items.map((item) => item.id)).toEqual([m.id]);

      await request(server()).get(`/v1/swipe/matches/${m.id}/messages`).set(me.auth).expect(200);
      body = await read(me);
      expect(body.items.find((item) => item.app === 'SWIPE')!.unread).toBe(0);
      expect((await read(me, '?unread=true')).items).toEqual([]);
    });

    it('caps a count at 100', async () => {
      const me = await both();
      const other = await partner(false, true);
      const k = await conversation(me, other, at(0), at(300));
      await prisma.cruisingMessage.createMany({
        data: Array.from({ length: 120 }, (_, i) => ({
          conversationId: k.id,
          senderId: other.id,
          text: 'x',
          createdAt: at(i),
        })),
      });
      expect((await read(me)).items[0]!.unread).toBe(100);
    });
  });

  describe('safety', () => {
    it('leaves out a block in either direction, in either app, in the same read', async () => {
      const me = await both();
      const [s1, s2, c1, c2, keep] = await Promise.all([
        partner(true, true),
        partner(true, true),
        partner(true, true),
        partner(true, true),
        partner(true, true),
      ]);
      await match(me, s1!, at(0), at(10));
      await match(me, s2!, at(0), at(11));
      await conversation(me, c1!, at(0), at(12));
      await conversation(me, c2!, at(0), at(13));
      await match(me, keep!, at(0), at(5));
      expect((await read(me)).items).toHaveLength(5);

      await prisma.swipeBlock.create({ data: { blockerId: me.id, blockedId: s1!.id } });
      await prisma.swipeBlock.create({ data: { blockerId: s2!.id, blockedId: me.id } });
      await prisma.cruisingBlock.create({ data: { blockerId: me.id, blockedId: c1!.id } });
      await prisma.cruisingBlock.create({ data: { blockerId: c2!.id, blockedId: me.id } });
      const body = await read(me);
      expect(body.items.map((item) => item.name)).toEqual([keep!.name]);
      // The page is full although blocked rows sat before it.
      expect((await read(me, '?limit=1')).items).toHaveLength(1);
    });

    it("a block in one app's table leaves out only that app's row (each app's own list rule)", async () => {
      const me = await both();
      const other = await partner(true, true);
      await match(me, other, at(0), at(10));
      await conversation(me, other, at(0), at(11));
      await prisma.swipeBlock.create({ data: { blockerId: me.id, blockedId: other.id } });
      expect((await read(me)).items.map((item) => item.app)).toEqual(['CRUISING']);
    });

    it('reports old terms and suspensions, with no rows, and omits an app not entered', async () => {
      const me = await person();
      await swipeProfile(me, { termsVersion: 'old' });
      await cruisingProfile(me, { suspendedAt: at(0), suspendedUntil: null });
      const other = await partner(true, true);
      await match(me, other, at(0), at(2));
      await conversation(me, other, at(0), at(2));
      let body = await read(me);
      expect(body.items).toEqual([]);
      expect(body.apps).toEqual({ SWIPE: 'TERMS', CRUISING: 'SUSPENDED' });

      const swipeOnly = await person();
      await swipeProfile(swipeOnly);
      await match(swipeOnly, other, at(0), at(2));
      body = await read(swipeOnly);
      expect(body.apps).toEqual({ SWIPE: 'OK', CRUISING: 'NOT_ENTERED' });
      expect(body.items).toHaveLength(1);

      const nobody = await person();
      body = await read(nobody);
      expect(body).toEqual({
        items: [],
        nextCursor: null,
        apps: { SWIPE: 'NOT_ENTERED', CRUISING: 'NOT_ENTERED' },
      });
    });

    it('follows a block made through the real routes, in either app, for both apps', async () => {
      const viaCruising = await both();
      const viaSwipe = await both();
      const other = await partner(true, true);
      const another = await partner(true, true);
      await match(viaCruising, other, at(0), at(10));
      await conversation(viaCruising, other, at(0), at(11));
      const m2 = await match(viaSwipe, another, at(0), at(10));
      await conversation(viaSwipe, another, at(0), at(11));
      expect((await read(viaCruising)).items).toHaveLength(2);
      expect((await read(viaSwipe)).items).toHaveLength(2);

      await request(server())
        .post('/v1/cruising/blocks')
        .set(viaCruising.auth)
        .send({ nickname: other.name })
        .expect(204);
      await request(server())
        .post('/v1/swipe/people/block')
        .set(viaSwipe.auth)
        .send({ matchId: m2.id })
        .expect(204);
      expect((await read(viaCruising)).items).toEqual([]);
      expect((await read(viaSwipe)).items).toEqual([]);
      // The person who was blocked loses the rows too.
      expect((await read(other)).items).toEqual([]);
      expect((await read(another)).items).toEqual([]);
    });

    it('reports a shared suspension made by the team as SUSPENDED in both apps', async () => {
      const admin = await person('ADMIN');
      const me = await both();
      const other = await partner(true, true);
      await match(me, other, at(0), at(10));
      await conversation(me, other, at(0), at(11));
      expect((await read(me)).apps).toEqual({ SWIPE: 'OK', CRUISING: 'OK' });
      await request(server())
        .post(`/v1/admin/adult/users/${me.id}/suspension`)
        .set(admin.auth)
        .send({
          category: 'ILLEGAL',
          sourceApp: 'SWIPE',
          reason: 'Illegal content',
          duration: 'permanent',
        })
        .expect(204);
      const body = await read(me);
      expect(body.apps).toEqual({ SWIPE: 'SUSPENDED', CRUISING: 'SUSPENDED' });
      expect(body.items).toEqual([]);
    });

    it('lets a timed suspension that ended read again', async () => {
      const me = await person();
      await swipeProfile(me, { suspendedAt: at(0), suspendedUntil: at(1) });
      const body = await read(me);
      expect(body.apps.SWIPE).toBe('OK');
    });

    it('reports the standing even when the filter leaves that app out', async () => {
      const me = await person();
      await swipeProfile(me);
      await cruisingProfile(me, { termsVersion: 'old' });
      const body = await read(me, '?app=SWIPE');
      expect(body.apps).toEqual({ SWIPE: 'OK', CRUISING: 'TERMS' });
    });

    it('removes the row with the conversation', async () => {
      const me = await both();
      const other = await partner(true, false);
      const m = await match(me, other, at(0), at(2));
      expect((await read(me)).items).toHaveLength(1);
      await prisma.swipeMatch.delete({ where: { id: m.id } });
      expect((await read(me)).items).toEqual([]);
    });
  });

  describe('read only', () => {
    it('writes nothing: no read mark, no counter, no changed row', async () => {
      const me = await both();
      const other = await partner(true, true);
      const m = await match(me, other, at(0), at(12));
      await swipeSays(m.id, other, at(10));
      const k = await conversation(me, other, at(0), at(12));
      await cruisingSays(k.id, other, at(11));
      const snapshot = async () =>
        JSON.stringify([
          await prisma.swipeMatch.findMany({ where: { id: m.id } }),
          await prisma.cruisingConversation.findMany({ where: { id: k.id } }),
          await prisma.swipeMessage.findMany({ where: { matchId: m.id } }),
          await prisma.cruisingMessage.findMany({ where: { conversationId: k.id } }),
          await prisma.swipeProfile.findMany({ where: { userId: { in: [me.id, other.id] } } }),
          await prisma.cruisingProfile.findMany({ where: { userId: { in: [me.id, other.id] } } }),
        ]);
      const before = await snapshot();
      // `xmin` is the transaction that last wrote a row: any update, even of one column, changes it.
      const stamps = async () =>
        JSON.stringify(
          await prisma.$queryRaw`
            SELECT 'm' AS t, id::text, xmin::text FROM swipe_matches WHERE id = ${m.id}::uuid
            UNION ALL SELECT 'c', id::text, xmin::text FROM cruising_conversations WHERE id = ${k.id}::uuid
            UNION ALL SELECT 'sp', user_id::text, xmin::text FROM swipe_profiles WHERE user_id IN (${me.id}::uuid, ${other.id}::uuid)
            UNION ALL SELECT 'cp', user_id::text, xmin::text FROM cruising_profiles WHERE user_id IN (${me.id}::uuid, ${other.id}::uuid)
            UNION ALL SELECT 'u', id::text, xmin::text FROM users WHERE id IN (${me.id}::uuid, ${other.id}::uuid)
            ORDER BY 1, 2`,
        );
      const stampsBefore = await stamps();
      await read(me);
      await read(me, '?unread=true');
      expect(await snapshot()).toBe(before);
      expect(await stamps()).toBe(stampsBefore);
    });
  });
});

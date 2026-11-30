import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { JwtService } from '@nestjs/jwt';
import { NotFoundException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/app.setup.js';
import { AppConfigService } from '../src/config/app-config.service.js';
import { AdultSafetyService } from '../src/modules/adult/adult-safety.service.js';
import { MailService, type MailMessage } from '../src/modules/mail/mail.service.js';
import { CruisingAlbumService } from '../src/modules/cruising/cruising-album.service.js';
import { CruisingSocialService } from '../src/modules/cruising/cruising-social.service.js';
import { CruisingWinksService } from '../src/modules/cruising/cruising-winks.service.js';
import { SwipePushService } from '../src/modules/swipe/swipe-push.service.js';
import { SwipeRepository } from '../src/modules/swipe/swipe.repository.js';
import { SWIPE_TERMS_VERSION } from '../src/modules/swipe/swipe.schemas.js';
import { SwipeService } from '../src/modules/swipe/swipe.service.js';
import { VideochatRepository } from '../src/modules/videochat/videochat.repository.js';
import { VIDEOCHAT_TERMS_VERSION } from '../src/modules/videochat/videochat.schemas.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

const tag = randomUUID().slice(0, 6);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const HOUR = 60 * 60 * 1000;

type Person = {
  id: string;
  name: string;
  email: string;
  auth: { Authorization: string; 'X-Forwarded-For': string };
};

const pair = (a: Person, b: Person) =>
  (a.id < b.id ? [a.id, b.id] : [b.id, a.id]) as [string, string];

/**
 * A block and a new tie between the same two people exclude each other (architecture 7): whatever
 * the order of events, no match, conversation, album grant, like or message outlives a block.
 */
describe('a block and a match at the same instant (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let safety: AdultSafetyService;
  let swipe: SwipeService;
  let swipeRepository: SwipeRepository;
  let videochatRepository: VideochatRepository;
  let cruising: CruisingSocialService;
  let winks: CruisingWinksService;
  let album: CruisingAlbumService;
  let cruisingVersion: string;
  let made = 0;
  const sent: MailMessage[] = [];

  const server = () => app.getHttpServer();

  async function member(label: string): Promise<Person> {
    made += 1;
    const name = `${label}_${tag}_${made}`.toLowerCase();
    const email = `e2e-block-${name}@neoqlick.test`;
    const user = await prisma.user.create({
      data: {
        email,
        name: label,
        role: 'CLIENT',
        passwordHash: 'x',
        username: name,
        birthYear: 1990,
        adultConfirmedAt: new Date(),
      },
    });
    const now = new Date();
    await prisma.swipeProfile.create({
      data: {
        userId: user.id,
        adultConfirmedAt: now,
        termsVersion: SWIPE_TERMS_VERSION,
        termsAcceptedAt: now,
        nickname: name,
      },
    });
    await prisma.cruisingProfile.create({
      data: {
        userId: user.id,
        birthYear: 1990,
        termsVersion: cruisingVersion,
        acceptedAt: now,
        nickname: name,
      },
    });
    await prisma.videochatProfile.create({
      data: {
        userId: user.id,
        adultConfirmedAt: now,
        termsVersion: VIDEOCHAT_TERMS_VERSION,
        termsAcceptedAt: now,
        nickname: name,
      },
    });
    const token = await app
      .get(JwtService)
      .signAsync({ sub: user.id, email, name: label, role: 'CLIENT' });
    return {
      id: user.id,
      name,
      email,
      auth: { Authorization: `Bearer ${token}`, 'X-Forwarded-For': `10.93.${made % 250}.${made}` },
    };
  }

  async function livePhoto(ownerId: string) {
    const id = randomUUID();
    return prisma.swipePhoto.create({
      data: {
        id,
        ref: id.slice(0, 8),
        ownerId,
        storageKey: `e2e-block/${id}`,
        width: 10,
        height: 10,
        hash: '0000000000000000',
        status: 'LIVE',
      },
    });
  }

  async function voters() {
    const a = await member('Ana');
    const b = await member('Bea');
    const photoA = await livePhoto(a.id);
    const photoB = await livePhoto(b.id);
    // B already liked A's photo: A liking B's photo makes the match.
    await prisma.swipeVote.create({
      data: { voterId: b.id, photoId: photoA.id, ownerId: a.id, like: true },
    });
    return { a, b, photoB };
  }

  async function tiesBetween(a: Person, b: Person) {
    const [userAId, userBId] = pair(a, b);
    const both = { in: [a.id, b.id] };
    return {
      matches: await prisma.swipeMatch.count({ where: { userAId, userBId } }),
      conversations: await prisma.cruisingConversation.count({ where: { userAId, userBId } }),
      grants: await prisma.cruisingAlbumGrant.count({
        where: { ownerId: both, granteeId: both },
      }),
      likes: await prisma.videochatLike.count({ where: { fromId: both, toId: both } }),
    };
  }

  /** A conversation; with `ageMs`, one whose last message (from b) is that old and unread. */
  async function conversationBetween(a: Person, b: Person, ageMs = 0) {
    const [userAId, userBId] = pair(a, b);
    const at = new Date(Date.now() - ageMs);
    return prisma.cruisingConversation.create({
      data: {
        userAId,
        userBId,
        starterId: a.id,
        ...(ageMs
          ? {
              lastMessageAt: at,
              messages: { create: { senderId: b.id, text: 'hola', createdAt: at } },
            }
          : {}),
      },
    });
  }

  /**
   * Holds `blocks` blocks' transactions open for `ms`, after every app applied them (so the lock is
   * held). `held` resolves once all of them hold it: what happens after that waits for the commit.
   */
  function slowBlock(ms: number, blocks = 1) {
    // The store the shared safety itself holds (the module may build its own repository instances).
    const store = safety.stores.VIDEOCHAT;
    const original = store.applyBlock.bind(store);
    let open = 0;
    const waiting: Array<() => void> = [];
    const held = new Promise<void>((resolve) => waiting.push(resolve));
    const spy = vi
      .spyOn(store, 'applyBlock')
      .mockImplementation(async (...args: Parameters<typeof original>) => {
        await original(...args);
        open += 1;
        if (open >= blocks) for (const resolve of waiting) resolve();
        await sleep(ms);
      });
    return { held, restore: () => spy.mockRestore() };
  }

  /**
   * Like `slowBlock`, but the blocks keep their transactions (and the pair locks) open until
   * `release()` is called, not for a fixed time: what the test does while they are held then never
   * depends on how fast the machine is. `held` resolves once all `blocks` hold their lock.
   */
  function gatedBlock(blocks: number) {
    const store = safety.stores.VIDEOCHAT;
    const original = store.applyBlock.bind(store);
    let open = 0;
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    let hold!: () => void;
    const held = new Promise<void>((resolve) => (hold = resolve));
    const spy = vi
      .spyOn(store, 'applyBlock')
      .mockImplementation(async (...args: Parameters<typeof original>) => {
        await original(...args);
        open += 1;
        if (open >= blocks) hold();
        await released;
      });
    return { held, release, restore: () => spy.mockRestore() };
  }

  /** Sessions of this database waiting for an advisory lock (the pair locks) right now. */
  async function lockWaiters(): Promise<number> {
    const rows = await prisma.$queryRaw<Array<{ n: bigint }>>`
      SELECT count(*) AS n FROM pg_locks
      WHERE locktype = 'advisory' AND NOT granted
        AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`;
    return Number(rows[0]?.n ?? 0);
  }

  /**
   * Waits until every attempt is either blocked on a pair lock or already over, so that what the
   * block commits next is what they meet (and never the other way round).
   */
  async function untilWaitingOrSettled(attempts: Array<Promise<unknown>>) {
    let settled = 0;
    for (const attempt of attempts)
      void attempt.then(
        () => (settled += 1),
        () => (settled += 1),
      );
    const deadline = Date.now() + 15_000;
    while (settled < attempts.length && (await lockWaiters()) < attempts.length - settled) {
      if (Date.now() > deadline)
        throw new Error('the attempts neither waited for the lock nor ended');
      await sleep(10);
    }
  }

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({ bufferLogs: true });
    configureApp(app);
    await app.init();
    prisma = app.get(PrismaService);
    safety = app.get(AdultSafetyService);
    swipe = app.get(SwipeService);
    swipeRepository = app.get(SwipeRepository);
    videochatRepository = app.get(VideochatRepository);
    cruising = app.get(CruisingSocialService);
    winks = app.get(CruisingWinksService);
    album = app.get(CruisingAlbumService);
    cruisingVersion = app.get(AppConfigService).cruisingTermsVersion;
    vi.spyOn(app.get(MailService), 'send').mockImplementation(async (message) => {
      sent.push(message);
    });
  });

  beforeEach(() => {
    sent.length = 0;
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    await app?.close();
  });

  describe('a block in flight while a tie is created', () => {
    it('Swipe: a match made while the block is open does not survive it', async () => {
      const a = await member('Ana');
      const b = await member('Bea');
      // Control: without a block the same call makes the match.
      const c = await member('Cai');
      const d = await member('Dan');
      expect(await swipeRepository.createMatch(c.id, d.id)).not.toBeNull();

      const slow = slowBlock(500);
      const blocking = safety.block(a.id, b.id, 'SWIPE');
      await slow.held;
      const created = await swipeRepository.createMatch(a.id, b.id);
      await blocking;
      slow.restore();
      expect(created).toBeNull();
      expect((await tiesBetween(a, b)).matches).toBe(0);
    });

    it('Swipe: a message sent while the block is open is a 404 and never stored', async () => {
      const a = await member('Ana');
      const b = await member('Bea');
      const [userAId, userBId] = pair(a, b);
      const match = await prisma.swipeMatch.create({ data: { userAId, userBId } });
      // Control: another match, no block: the same request is accepted.
      const c = await member('Cai');
      const d = await member('Dan');
      const [cId, dId] = pair(c, d);
      const free = await prisma.swipeMatch.create({ data: { userAId: cId, userBId: dId } });
      await request(server())
        .post(`/v1/swipe/matches/${free.id}/messages`)
        .set(c.auth)
        .send({ text: 'hola' })
        .expect(201);

      const slow = slowBlock(500);
      const blocking = safety.block(b.id, a.id, 'SWIPE');
      await slow.held;
      const res = await request(server())
        .post(`/v1/swipe/matches/${match.id}/messages`)
        .set(a.auth)
        .send({ text: 'hola' });
      await blocking;
      slow.restore();
      expect(res.status).toBe(404);
      expect(await prisma.swipeMessage.count({ where: { matchId: match.id } })).toBe(0);
    });

    it('Swipe: leaving a match while it is being blocked is not a server error', async () => {
      const a = await member('Ana');
      const b = await member('Bea');
      const [userAId, userBId] = pair(a, b);
      const match = await prisma.swipeMatch.create({ data: { userAId, userBId } });
      const slow = slowBlock(300);
      const blocking = safety.block(b.id, a.id, 'SWIPE');
      await slow.held;
      const res = await request(server()).delete(`/v1/swipe/matches/${match.id}`).set(a.auth);
      await blocking;
      slow.restore();
      expect([204, 404]).toContain(res.status);
      expect((await tiesBetween(a, b)).matches).toBe(0);
    });

    it('Cruising: a conversation and an album grant do not survive it', async () => {
      const a = await member('Ana');
      const b = await member('Bea');
      const c = await member('Cai');
      const d = await member('Dan');
      // The grant needs a conversation: it exists until the block deletes it.
      await conversationBetween(a, b);
      // Control: with no block the same calls work.
      const e = await member('Eva');
      const f = await member('Fay');
      await conversationBetween(e, f);
      await expect(album.share(e.id, f.name)).resolves.toBeUndefined();
      const g = await member('Gil');
      await expect(cruising.openConversation(e.id, g.name)).resolves.toMatchObject({
        created: true,
      });

      const gate = gatedBlock(2);
      let attempts: PromiseSettledResult<unknown>[];
      try {
        const blocking = Promise.all([
          safety.block(a.id, b.id, 'CRUISING'),
          safety.block(c.id, d.id, 'CRUISING'),
        ]);
        await Promise.race([gate.held, blocking]);
        const running = [
          album.share(b.id, a.name),
          album.share(a.id, b.name),
          cruising.openConversation(d.id, c.name),
          cruising.openConversation(c.id, d.name),
        ];
        const settled = Promise.allSettled(running);
        // Only now do the blocks commit: every attempt is waiting for the lock they hold.
        await untilWaitingOrSettled(running);
        gate.release();
        attempts = await settled;
        await blocking;
      } finally {
        gate.release();
        gate.restore();
      }
      for (const attempt of attempts) {
        expect(attempt.status).toBe('rejected');
        expect((attempt as PromiseRejectedResult).reason).toBeInstanceOf(NotFoundException);
      }
      expect(await tiesBetween(a, b)).toMatchObject({ conversations: 0, grants: 0 });
      expect(await tiesBetween(c, d)).toMatchObject({ conversations: 0, grants: 0 });
    });

    it('Cruising: a message and a wink sent while the block is open are 404 and not stored', async () => {
      const a = await member('Ana');
      const b = await member('Bea');
      const conversation = await conversationBetween(a, b);
      // Control: the same two calls between people with no block.
      const c = await member('Cai');
      const d = await member('Dan');
      const free = await conversationBetween(c, d);
      await expect(cruising.sendMessage(c.id, free.id, 'hola')).resolves.toMatchObject({
        text: 'hola',
      });
      await expect(winks.wink(c.id, d.name)).resolves.toBeUndefined();
      expect(await prisma.cruisingWink.count({ where: { senderId: c.id } })).toBe(1);

      const slow = slowBlock(500);
      const blocking = safety.block(a.id, b.id, 'CRUISING');
      await slow.held;
      const attempts = await Promise.allSettled([
        cruising.sendMessage(b.id, conversation.id, 'hola'),
        winks.wink(b.id, a.name),
      ]);
      await blocking;
      slow.restore();
      for (const attempt of attempts) {
        expect(attempt.status).toBe('rejected');
        expect((attempt as PromiseRejectedResult).reason).toBeInstanceOf(NotFoundException);
      }
      expect(
        await prisma.cruisingMessage.count({ where: { conversationId: conversation.id } }),
      ).toBe(0);
      expect(await prisma.cruisingWink.count({ where: { senderId: b.id } })).toBe(0);
    });

    it('Videochat: a like made while the block is open is not kept', async () => {
      const a = await member('Ana');
      const b = await member('Bea');
      await prisma.videochatLike.create({ data: { fromId: a.id, toId: b.id } });
      // Control: with no block the like is kept and is mutual.
      const c = await member('Cai');
      const d = await member('Dan');
      await prisma.videochatLike.create({ data: { fromId: c.id, toId: d.id } });
      expect(await videochatRepository.like(d.id, c.id)).toBe(true);

      const slow = slowBlock(500);
      const blocking = safety.block(a.id, b.id, 'VIDEOCHAT');
      await slow.held;
      const mutual = await videochatRepository.like(b.id, a.id);
      await blocking;
      slow.restore();
      expect(mutual).toBe(false);
      expect((await tiesBetween(a, b)).likes).toBe(0);
    });
  });

  describe('block and vote at the same time', () => {
    it('control: without a block the vote makes the match', async () => {
      const { a, photoB } = await voters();
      expect((await swipe.vote(a.id, photoB.id, true)).match).not.toBeNull();
    });

    for (const order of ['vote first', 'block first', 'together']) {
      it(`no match survives, ${order}, 12 times`, async () => {
        for (let round = 0; round < 12; round += 1) {
          const { a, b, photoB } = await voters();
          const vote = () => swipe.vote(a.id, photoB.id, true).catch(() => undefined);
          const block = () => safety.block(b.id, a.id, 'SWIPE');
          if (order === 'vote first') {
            await Promise.all([vote(), sleep(0).then(block)]);
          } else if (order === 'block first') {
            await Promise.all([block(), sleep(0).then(vote)]);
          } else {
            await Promise.all([vote(), block()]);
          }
          expect(
            await prisma.swipeBlock.count({ where: { blockerId: b.id, blockedId: a.id } }),
          ).toBe(1);
          expect(await tiesBetween(a, b)).toEqual({
            matches: 0,
            conversations: 0,
            grants: 0,
            likes: 0,
          });
        }
      });
    }
  });

  describe('a tie that survived a block anyway is unusable', () => {
    it('Swipe: not listed, read, written to, shown its album, pushed or emailed about', async () => {
      const a = await member('Ana');
      const b = await member('Bea');
      const [userAId, userBId] = pair(a, b);
      const match = await prisma.swipeMatch.create({
        data: { userAId, userBId, lastMessageAt: new Date(Date.now() - HOUR) },
      });
      await prisma.swipeMessage.create({
        data: {
          matchId: match.id,
          senderId: b.id,
          text: 'hola',
          createdAt: new Date(Date.now() - HOUR),
        },
      });
      // The block row alone (what a lost race leaves): a blocked b.
      await prisma.swipeBlock.create({
        data: { blockerId: a.id, blockedId: b.id, sourceApp: 'SWIPE' },
      });
      const notify = vi.spyOn(app.get(SwipePushService), 'notify');

      for (const who of [a, b]) {
        const list = await request(server()).get('/v1/swipe/matches').set(who.auth).expect(200);
        expect(list.body.items).toHaveLength(0);
        await request(server())
          .get(`/v1/swipe/matches/${match.id}/messages`)
          .set(who.auth)
          .expect(404);
        await request(server())
          .post(`/v1/swipe/matches/${match.id}/messages`)
          .set(who.auth)
          .send({ text: 'hola' })
          .expect(404);
        await request(server())
          .get(`/v1/swipe/matches/${match.id}/album`)
          .set(who.auth)
          .expect(404);
      }
      expect(notify).not.toHaveBeenCalled();
      expect(await prisma.swipeMessage.count({ where: { matchId: match.id } })).toBe(1);
      // The unread email does not go either, to either of them, and nobody is marked as told.
      await swipe.emailUnread();
      expect(sent.filter((mail) => [a.email, b.email].includes(mail.to))).toEqual([]);
      const after = await prisma.swipeMatch.findUniqueOrThrow({ where: { id: match.id } });
      expect([after.notifiedAAt, after.notifiedBAt]).toEqual([null, null]);
      notify.mockRestore();

      // Reporting it still works (the person's evidence) and, like any block, ends it.
      const report = await request(server())
        .post('/v1/swipe/reports')
        .set(a.auth)
        .send({ matchId: match.id, reason: 'ILLEGAL' });
      expect(report.status).toBeLessThan(300);
      expect(await prisma.swipeMatch.count({ where: { id: match.id } })).toBe(0);

      // Leaving a surviving match works too.
      const c = await member('Cai');
      const d = await member('Dan');
      const [cId, dId] = pair(c, d);
      const other = await prisma.swipeMatch.create({ data: { userAId: cId, userBId: dId } });
      await prisma.swipeBlock.create({
        data: { blockerId: c.id, blockedId: d.id, sourceApp: 'SWIPE' },
      });
      await request(server()).delete(`/v1/swipe/matches/${other.id}`).set(c.auth).expect(204);
    });

    it('Cruising: not listed, read, written to, shared, emailed about; leaving it works', async () => {
      const a = await member('Ana');
      const b = await member('Bea');
      const conversation = await conversationBetween(a, b, HOUR);
      await prisma.cruisingAlbumGrant.createMany({
        data: [
          { ownerId: a.id, granteeId: b.id },
          { ownerId: b.id, granteeId: a.id },
        ],
      });
      await prisma.cruisingBlock.create({
        data: { blockerId: a.id, blockedId: b.id, sourceApp: 'CRUISING' },
      });
      // Control: the same calls for a pair with no block list and open it.
      const c = await member('Cai');
      const d = await member('Dan');
      const free = await conversationBetween(c, d);
      await prisma.cruisingAlbumGrant.create({ data: { ownerId: d.id, granteeId: c.id } });
      expect(await cruising.conversations(c.id)).toHaveLength(1);
      expect((await album.grants(c.id)).received).toHaveLength(1);
      await expect(cruising.messages(c.id, free.id, undefined)).resolves.toEqual([]);

      for (const who of [a, b]) {
        expect(await cruising.conversations(who.id)).toEqual([]);
        expect(await album.grants(who.id)).toEqual({ given: [], received: [] });
        await expect(cruising.messages(who.id, conversation.id, undefined)).rejects.toThrow(
          NotFoundException,
        );
        await expect(cruising.sendMessage(who.id, conversation.id, 'hola')).rejects.toThrow(
          NotFoundException,
        );
      }
      await cruising.emailUnread();
      expect(sent.filter((mail) => [a.email, b.email].includes(mail.to))).toEqual([]);
      const after = await prisma.cruisingConversation.findUniqueOrThrow({
        where: { id: conversation.id },
      });
      expect([after.notifiedAAt, after.notifiedBAt]).toEqual([null, null]);

      // Leaving it is still possible.
      await cruising.deleteConversation(a.id, conversation.id);
      expect(await prisma.cruisingConversation.count({ where: { id: conversation.id } })).toBe(0);
    });
  });
});

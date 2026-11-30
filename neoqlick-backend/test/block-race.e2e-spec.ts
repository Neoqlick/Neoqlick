import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/app.setup.js';
import { AppConfigService } from '../src/config/app-config.service.js';
import { AdultSafetyService } from '../src/modules/adult/adult-safety.service.js';
import { MailService } from '../src/modules/mail/mail.service.js';
import { CruisingAlbumService } from '../src/modules/cruising/cruising-album.service.js';
import { CruisingSocialService } from '../src/modules/cruising/cruising-social.service.js';
import { SwipePushService } from '../src/modules/swipe/swipe-push.service.js';
import { SwipeRepository } from '../src/modules/swipe/swipe.repository.js';
import { SWIPE_TERMS_VERSION } from '../src/modules/swipe/swipe.schemas.js';
import { SwipeService } from '../src/modules/swipe/swipe.service.js';
import { VideochatRepository } from '../src/modules/videochat/videochat.repository.js';
import { VIDEOCHAT_TERMS_VERSION } from '../src/modules/videochat/videochat.schemas.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

const tag = randomUUID().slice(0, 6);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

type Person = {
  id: string;
  name: string;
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
  let album: CruisingAlbumService;
  let cruisingVersion: string;
  let made = 0;

  const server = () => app.getHttpServer();

  async function member(label: string): Promise<Person> {
    made += 1;
    const name = `${label}_${tag}_${made}`.toLowerCase();
    const email = `e2e-block-${name.toLowerCase()}@neoqlick.test`;
    const user = await prisma.user.create({
      data: {
        email,
        name: label,
        role: 'CLIENT',
        passwordHash: 'x',
        username: name.toLowerCase(),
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

  /** Holds a block's transaction open (after every app applied it) for `ms`. */
  function slowBlock(ms: number) {
    // The store the shared safety itself holds (the module may build its own repository instances).
    const store = safety.stores.VIDEOCHAT;
    const original = store.applyBlock.bind(store);
    return vi
      .spyOn(store, 'applyBlock')
      .mockImplementation(async (...args: Parameters<typeof original>) => {
        await original(...args);
        await sleep(ms);
      });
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
    album = app.get(CruisingAlbumService);
    cruisingVersion = app.get(AppConfigService).cruisingTermsVersion;
    vi.spyOn(app.get(MailService), 'send').mockResolvedValue(undefined as never);
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    await app?.close();
  });

  describe('a block in flight while a tie is created', () => {
    it('Swipe: a match made while the block is open does not survive it', async () => {
      const a = await member('Ana');
      const b = await member('Bea');
      const slow = slowBlock(500);
      const blocking = safety.block(a.id, b.id, 'SWIPE');
      await sleep(150);
      const created = await swipeRepository.createMatch(a.id, b.id);
      await blocking;
      slow.mockRestore();
      expect(created).toBeNull();
      expect((await tiesBetween(a, b)).matches).toBe(0);
    });

    it('Swipe: a message sent while the block is open is a 404 and never stored', async () => {
      const a = await member('Ana');
      const b = await member('Bea');
      const [userAId, userBId] = pair(a, b);
      const match = await prisma.swipeMatch.create({ data: { userAId, userBId } });
      const slow = slowBlock(500);
      const blocking = safety.block(b.id, a.id, 'SWIPE');
      await sleep(150);
      const res = await request(server())
        .post(`/v1/swipe/matches/${match.id}/messages`)
        .set(a.auth)
        .send({ text: 'hola' });
      await blocking;
      slow.mockRestore();
      expect(res.status).toBe(404);
      expect(await prisma.swipeMessage.count({ where: { matchId: match.id } })).toBe(0);
    });

    it('Cruising: a conversation and an album grant do not survive it', async () => {
      const a = await member('Ana');
      const b = await member('Bea');
      const c = await member('Cai');
      const d = await member('Dan');
      const [userAId, userBId] = pair(a, b);
      // The grant needs a conversation: it exists until the block deletes it.
      await prisma.cruisingConversation.create({ data: { userAId, userBId, starterId: a.id } });
      const slow = slowBlock(500);
      const blocking = Promise.all([
        safety.block(a.id, b.id, 'CRUISING'),
        safety.block(c.id, d.id, 'CRUISING'),
      ]);
      await sleep(150);
      const attempts = await Promise.allSettled([
        album.share(b.id, a.name),
        album.share(a.id, b.name),
        cruising.openConversation(d.id, c.name),
        cruising.openConversation(c.id, d.name),
      ]);
      await blocking;
      slow.mockRestore();
      expect(attempts.map((attempt) => attempt.status)).toEqual([
        'rejected',
        'rejected',
        'rejected',
        'rejected',
      ]);
      expect(await tiesBetween(a, b)).toMatchObject({ conversations: 0, grants: 0 });
      expect(await tiesBetween(c, d)).toMatchObject({ conversations: 0, grants: 0 });
    });

    it('Videochat: a like made while the block is open is not kept', async () => {
      const a = await member('Ana');
      const b = await member('Bea');
      await prisma.videochatLike.create({ data: { fromId: a.id, toId: b.id } });
      const slow = slowBlock(500);
      const blocking = safety.block(a.id, b.id, 'VIDEOCHAT');
      await sleep(150);
      const mutual = await videochatRepository.like(b.id, a.id);
      await blocking;
      slow.mockRestore();
      expect(mutual).toBe(false);
      expect((await tiesBetween(a, b)).likes).toBe(0);
    });
  });

  describe('block and vote at the same time', () => {
    for (const order of ['vote first', 'block first', 'together']) {
      it(`no match survives, ${order}, 12 times`, async () => {
        for (let round = 0; round < 12; round += 1) {
          const a = await member('Ana');
          const b = await member('Bea');
          const photoA = await livePhoto(a.id);
          const photoB = await livePhoto(b.id);
          // B already liked A's photo: A liking B's photo makes the match.
          await prisma.swipeVote.create({
            data: { voterId: b.id, photoId: photoA.id, ownerId: a.id, like: true },
          });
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

  describe('a match that survived a block anyway is unusable', () => {
    it('is not listed, read, written to, shown its album, pushed or emailed about', async () => {
      const a = await member('Ana');
      const b = await member('Bea');
      const [userAId, userBId] = pair(a, b);
      const match = await prisma.swipeMatch.create({
        data: { userAId, userBId, lastMessageAt: new Date(Date.now() - 3_600_000) },
      });
      await prisma.swipeMessage.create({
        data: {
          matchId: match.id,
          senderId: b.id,
          text: 'hola',
          createdAt: new Date(Date.now() - 3_600_000),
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
      // The unread email does not go either.
      expect(await swipe.emailUnread()).toBe(0);
      notify.mockRestore();
    });
  });
});

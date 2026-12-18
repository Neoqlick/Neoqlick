import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { vi } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/app.setup.js';
import type { SwipePhotoStatus } from '../src/generated/prisma/client.js';
import { lockPair } from '../src/modules/adult/pair-lock.js';
import { AdultSafetyService } from '../src/modules/adult/adult-safety.service.js';
import { MailService, type MailMessage } from '../src/modules/mail/mail.service.js';
import { SwipePhotoRepository } from '../src/modules/swipe/swipe-photo.repository.js';
import { SwipePushService } from '../src/modules/swipe/swipe-push.service.js';
import { SwipeRepository } from '../src/modules/swipe/swipe.repository.js';
import { SWIPE_TERMS_VERSION } from '../src/modules/swipe/swipe.schemas.js';
import { SwipeService } from '../src/modules/swipe/swipe.service.js';
import { SwipeStorage } from '../src/modules/swipe/swipe.storage.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

export type Person = {
  id: string;
  email: string;
  nickname: string;
  auth: { Authorization: string; 'X-Forwarded-For': string };
};

const tag = randomUUID().slice(0, 6);
let made = 0;

/** The app of the person-vote specs, with its helpers. */
export async function boot() {
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  const app = moduleRef.createNestApplication<NestExpressApplication>({ bufferLogs: true });
  configureApp(app);
  await app.init();
  const prisma = app.get(PrismaService);
  const swipe = app.get(SwipeService);
  const repository = app.get(SwipeRepository);
  const safety = app.get(AdultSafetyService);
  // The reports these specs make stay OPEN; the team's list shows the oldest 200, so they go.
  const forget = () =>
    prisma.swipeReport.deleteMany({
      where: { reporter: { email: { startsWith: 'e2e-votes-' } } },
    });
  await forget();
  const sent: MailMessage[] = [];
  const pushed: Array<{ userId: string; kind: string }> = [];
  vi.spyOn(app.get(MailService), 'send').mockImplementation(async (message) => {
    sent.push(message);
  });
  vi.spyOn(app.get(SwipePushService), 'notify').mockImplementation(
    async (userId, _actorId, kind, _data, options) => {
      // Only the calls that push: an entry the sender holds back is not a push.
      if (options?.push !== false) pushed.push({ userId, kind: kind.toLowerCase() });
    },
  );
  const server = () => app.getHttpServer();

  /**
   * A country code that only the people of one test use: a viewer who only sees that country sees
   * only the people the test made, whatever else the database holds, and never more than ten. The
   * profiles of earlier runs that used the code give it up (the codes are few).
   */
  async function newCountry(): Promise<string> {
    const code = String.fromCharCode(
      65 + Math.floor(Math.random() * 26),
      65 + Math.floor(Math.random() * 26),
    );
    await prisma.swipeProfile.updateMany({ where: { country: code }, data: { country: null } });
    return code;
  }

  /** A complete account that entered Swipe with the current terms. */
  async function member(
    label: string,
    extra: {
      gender?: 'WOMAN' | 'MAN';
      role?: 'CLIENT' | 'ADMIN';
      /** Their country; with `onlyCountry`, they only see people from it. */
      country?: string;
      onlyCountry?: boolean;
      /** A chosen id (to test both orders of a pair). */
      id?: string;
    } = {},
  ): Promise<Person> {
    made += 1;
    const nickname = `${label}_${tag}_${made}`.toLowerCase();
    const email = `e2e-votes-${nickname}@neoqlick.test`;
    const user = await prisma.user.create({
      data: {
        ...(extra.id ? { id: extra.id } : {}),
        email,
        name: label,
        role: extra.role ?? 'CLIENT',
        passwordHash: 'x',
        username: nickname,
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
        nickname,
        birthYear: 1990,
        gender: extra.gender ?? null,
        country: extra.country ?? null,
        sameCountry: extra.onlyCountry ?? false,
      },
    });
    const token = await app
      .get(JwtService)
      .signAsync({ sub: user.id, email, name: label, role: extra.role ?? 'CLIENT' });
    return {
      id: user.id,
      email,
      nickname,
      auth: { Authorization: `Bearer ${token}`, 'X-Forwarded-For': `10.94.${made % 250}.${made}` },
    };
  }

  /** A photo; `age` (ms) makes it older, so the order of a person's photos is known. */
  async function photo(
    ownerId: string,
    options: { status?: SwipePhotoStatus; inAlbum?: boolean; age?: number } = {},
  ) {
    const id = randomUUID();
    return prisma.swipePhoto.create({
      data: {
        id,
        ref: id.slice(0, 8),
        ownerId,
        storageKey: `e2e-votes/${id}`,
        width: 10,
        height: 10,
        hash: '0000000000000000',
        status: options.status ?? 'LIVE',
        inAlbum: options.inAlbum ?? false,
        createdAt: new Date(Date.now() - (options.age ?? 0)),
      },
    });
  }

  const vote = (who: Person, photoId: string, like: boolean, superLike?: boolean) =>
    request(server())
      .post('/v1/swipe/votes')
      .set(who.auth)
      .send({ photoId, like, ...(superLike === undefined ? {} : { superLike }) });

  const deck = async (who: Person) =>
    (await request(server()).get('/v1/swipe/deck').set(who.auth).expect(200)).body.items as Array<{
      id: string;
      ref: string;
      width: number;
      height: number;
      photos: Array<{ id: string; ref: string; width: number; height: number }>;
      nickname: string;
      lovesYou: boolean;
    }>;

  const inDeck = async (who: Person, owner: Person) =>
    (await deck(who)).some((card) => card.nickname === owner.nickname);

  const row = (voterId: string, ownerId: string) =>
    prisma.swipePersonVote.findUnique({ where: { voterId_ownerId: { voterId, ownerId } } });

  const matchBetween = (a: Person, b: Person) => {
    const [userAId, userBId] = a.id < b.id ? [a.id, b.id] : [b.id, a.id];
    return prisma.swipeMatch.findUnique({ where: { userAId_userBId: { userAId, userBId } } });
  };

  /** Waits until `count` database sessions wait for a lock: a barrier on the lock, not a clock. */
  async function waiting(count: number): Promise<void> {
    for (let spins = 0; spins < 5000; spins += 1) {
      const rows = await prisma.$queryRaw<{ n: number }[]>`
        SELECT count(*)::int AS n FROM pg_stat_activity
        WHERE datname = current_database() AND pid <> pg_backend_pid() AND wait_event_type = 'Lock'`;
      if ((rows[0]?.n ?? 0) >= count) return;
      await new Promise((resolve) => setTimeout(resolve, 2));
    }
    throw new Error(`fewer than ${count} sessions ever waited for a lock`);
  }

  /**
   * A transaction that holds the pair's lock (and whatever `work` takes) until `release()`: what a
   * block, a deletion or another vote in flight looks like to the next one.
   */
  async function hold(
    a: string,
    b: string,
    work?: (tx: Parameters<typeof lockPair>[0]) => Promise<void>,
  ) {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let held!: () => void;
    const ready = new Promise<void>((resolve) => (held = resolve));
    const finished = prisma.$transaction(
      async (tx) => {
        await lockPair(tx, a, b);
        if (work) await work(tx);
        held();
        await gate;
      },
      { timeout: 60_000, maxWait: 60_000 },
    );
    await ready;
    return { release, finished };
  }

  return {
    app,
    prisma,
    storage: app.get(SwipeStorage),
    swipe,
    repository,
    photoStore: app.get(SwipePhotoRepository),
    safety,
    sent,
    pushed,
    server,
    member,
    newCountry,
    photo,
    vote,
    deck,
    inDeck,
    row,
    matchBetween,
    waiting,
    hold,
    close: async () => {
      await forget();
      vi.restoreAllMocks();
      await app.close();
    },
  };
}

export type Harness = Awaited<ReturnType<typeof boot>>;

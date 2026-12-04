import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { vi } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/app.setup.js';
import { AppConfigService } from '../src/config/app-config.service.js';
import { Role, type Prisma } from '../src/generated/prisma/client.js';
import { lockPair } from '../src/modules/adult/pair-lock.js';
import { ARCHIVE_TERMS_FROM } from '../src/modules/swipe/swipe-archive.rules.js';
import { DEFAULT_FLASH_LIMITS, FLASH_LIMITS } from '../src/modules/swipe/swipe-flash.rules.js';
import { SWIPE_TERMS_VERSION } from '../src/modules/swipe/swipe.schemas.js';
import { FlashStorage } from '../src/modules/swipe/swipe.storage.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

export const HOUR = 60 * 60 * 1000;
/** Far from every image a test makes: no refused-image rule ever looks at these rows. */
const FAR_HASH = 'a5a5a5a5a5a5a5a5';
/** `count` copies of a value, for what a list of answers must equal. */
export const times = <T>(count: number, value: T): T[] =>
  Array.from({ length: count }, () => value);
/** One Flash of the tray, as the removed flat `items` listed it: a person's fields beside each Flash. */
export interface TrayFlash {
  id: string;
  nickname: string | null;
  verified: boolean;
  fromMatch: boolean;
  once: boolean;
  seen: boolean;
}
/** The Flashes of `GET /swipe/flashes` (`people`), flattened in the order of the tray. */
export const trayFlashes = (body: {
  people: {
    nickname: string | null;
    verified: boolean;
    fromMatch: boolean;
    flashes: { id: string; once: boolean; seen: boolean }[];
  }[];
}): TrayFlash[] =>
  body.people.flatMap((person) =>
    person.flashes.map((flash) => ({
      id: flash.id,
      nickname: person.nickname,
      verified: person.verified,
      fromMatch: person.fromMatch,
      once: flash.once,
      seen: flash.seen,
    })),
  );
export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export type Gender = 'WOMAN' | 'MAN' | 'NONBINARY';

export interface Person {
  id: string;
  email: string;
  nickname: string | null;
  auth: { Authorization: string };
}

export interface MemberOptions {
  role?: Role;
  entered?: boolean;
  nickname?: boolean;
  active?: boolean;
  suspended?: boolean;
  terms?: string;
  gender?: Gender;
  seeking?: Gender[];
  birthYear?: number;
  country?: string;
  /** Sees only the people of their country (the deck's own filter). */
  onlyCountry?: boolean;
}

export type FlashData = Partial<Prisma.SwipeFlashUncheckedCreateInput> & { file?: boolean };

/** What an error answers, without what is different each time (its path and request id). */
export const same = ({ status, title, detail, type }: Record<string, unknown>) => ({
  status,
  title,
  detail,
  type,
});

/** The app, as the specs of opening and serving need it, and its helpers. */
export async function bootFlash(
  boot: {
    archiveFrom?: string | null;
    /** The module's own `ARCHIVE_TERMS_FROM` (the release's terms version), not a test's value. */
    realArchiveFrom?: boolean;
  } = {},
) {
  const tag = randomUUID().slice(0, 8);
  let counter = 0;
  const uploads = await mkdtemp(join(tmpdir(), 'neoqlick-flashopen-'));
  let builder = Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(FLASH_LIMITS)
    .useValue({ ...DEFAULT_FLASH_LIMITS });
  // The first terms version that archives. The specs of the 24-hour life were written for an app
  // that archives nothing, so a spec says its own value (null: unset) unless it asks for the
  // module's real one, which is the version of the release that tells people about the archive.
  if (!boot.realArchiveFrom) {
    builder = builder.overrideProvider(ARCHIVE_TERMS_FROM).useValue(boot.archiveFrom ?? null);
  }
  const moduleRef = await builder.compile();
  const app = moduleRef.createNestApplication<NestExpressApplication>({ bufferLogs: true });
  configureApp(app);
  await app.init();
  const prisma = app.get(PrismaService);
  const storage = app.get(FlashStorage);
  const server = () => app.getHttpServer();
  // Many requests at once each listen on the server for an instant.
  server().setMaxListeners(0);
  const holders: { release: () => void; finished: Promise<unknown> }[] = [];
  /** A disk with room, and this run's own folder: again after a `restoreAllMocks`. */
  const arrange = () => {
    const config = app.get(AppConfigService);
    vi.spyOn(config, 'disk', 'get').mockReturnValue({ lowBytes: 0, minBytes: 0 });
    vi.spyOn(config, 'swipeUploadsDir', 'get').mockReturnValue(uploads);
  };
  arrange();

  /** A country code that only the people of one test use, so a viewer who sees only it sees only them. */
  async function newCountry(): Promise<string> {
    const code = String.fromCharCode(
      65 + Math.floor(Math.random() * 26),
      65 + Math.floor(Math.random() * 26),
    );
    await prisma.swipeProfile.updateMany({ where: { country: code }, data: { country: null } });
    return code;
  }

  async function member(options: MemberOptions = {}): Promise<Person> {
    counter += 1;
    const role = options.role ?? Role.CLIENT;
    const email = `e2e-flashopen-${counter}-${tag}@neoqlick.test`;
    const nickname = options.nickname === false ? null : `fo${counter}_${tag}`;
    const user = await prisma.user.create({
      data: {
        email,
        name: `Open ${counter}`,
        role,
        passwordHash: 'x',
        username: `fo${counter}_${tag}`,
        birthYear: 1990,
        adultConfirmedAt: new Date(),
        isActive: options.active ?? true,
      },
    });
    if (options.entered !== false) {
      await prisma.swipeProfile.create({
        data: {
          userId: user.id,
          adultConfirmedAt: new Date(),
          termsVersion: options.terms ?? SWIPE_TERMS_VERSION,
          termsAcceptedAt: new Date(),
          nickname,
          gender: options.gender,
          seeking: options.seeking ?? [],
          birthYear: options.birthYear ?? 1990,
          country: options.country,
          sameCountry: options.onlyCountry ?? false,
          ...(options.suspended ? { suspendedAt: new Date(), suspensionReason: 'test' } : {}),
        },
      });
    }
    const token = await app.get(JwtService).signAsync({ sub: user.id, email, name: 'x', role });
    return { id: user.id, email, nickname, auth: { Authorization: `Bearer ${token}` } };
  }

  /** A Flash row with a real file under it (unless `file: false`); `bytes` is what the file holds. */
  async function flash(owner: Person, extra: FlashData = {}) {
    const { file, ...data } = extra;
    const bytes = Buffer.from(`flash-${randomUUID()}`);
    const storageKey =
      file === false || data.storageKey === null
        ? null
        : (data.storageKey ?? (await storage.write(bytes)));
    const row = await prisma.swipeFlash.create({
      data: {
        ref: `FO${randomUUID().replaceAll('-', '').slice(0, 8).toUpperCase()}`,
        ownerId: owner.id,
        width: 3,
        height: 4,
        hash: FAR_HASH,
        viewMode: 'WINDOW',
        audience: 'DECK',
        status: 'LIVE',
        createdAt: new Date(Date.now() - HOUR),
        expiresAt: new Date(Date.now() + 10 * HOUR),
        ...data,
        storageKey,
      },
    });
    return { ...row, bytes };
  }

  const match = (a: Person, b: Person) =>
    prisma.swipeMatch.create({
      data: a.id < b.id ? { userAId: a.id, userBId: b.id } : { userAId: b.id, userBId: a.id },
    });

  /** A person blocked another: the row the block writes in Swipe (`blocker` blocked `blocked`). */
  const block = (blocker: Person, blocked: Person) =>
    prisma.swipeBlock.create({ data: { blockerId: blocker.id, blockedId: blocked.id } });

  /** A card report: `voter` reported `owner` from the deck. */
  const card = (voter: Person, owner: Person) =>
    prisma.swipePersonVote.create({
      data: { voterId: voter.id, ownerId: owner.id, like: false, reportedAt: new Date() },
    });

  const circles = (who: Person, target: NestExpressApplication = app) =>
    request(target.getHttpServer()).get('/v1/swipe/flashes').set(who.auth);
  const closed = (who: Person, id: string, target: NestExpressApplication = app) =>
    request(target.getHttpServer()).get(`/v1/swipe/flashes/${id}`).set(who.auth);
  /** The opening with the body exactly as given (`undefined`: no body at all). */
  const openRaw = (
    who: Person,
    id: string,
    body: unknown,
    target: NestExpressApplication = app,
  ) => {
    const call = request(target.getHttpServer()).post(`/v1/swipe/flashes/${id}/view`).set(who.auth);
    return body === undefined ? call : call.send(body as object);
  };
  const open = (
    who: Person,
    id: string,
    body: object = { ackListed: true },
    target: NestExpressApplication = app,
  ) => openRaw(who, id, body, target);
  const file = (who: Person, token: string, target: NestExpressApplication = app) =>
    request(target.getHttpServer())
      .get(`/v1/swipe/flash-files/${token}`)
      .set(who.auth)
      .buffer(true)
      .parse((res, done) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => done(null, Buffer.concat(chunks)));
      });
  /** The author's own file (`GET /swipe/flashes/:id/file`): no token, no view. */
  const ownFile = (who: Person, id: string) =>
    request(server())
      .get(`/v1/swipe/flashes/${id}/file`)
      .set(who.auth)
      .buffer(true)
      .parse((res, done) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => done(null, Buffer.concat(chunks)));
      });
  const del = (who: Person, id: string) =>
    request(server()).delete(`/v1/swipe/flashes/${id}`).set(who.auth);

  /** An opening that must succeed: its token. */
  async function tokenOf(who: Person, id: string): Promise<string> {
    const res = await open(who, id);
    if (res.status !== 200) throw new Error(`open answered ${res.status}: ${res.text}`);
    return (res.body as { token: string }).token;
  }

  /** A person opens a Flash and the file is served to them: they are in the author's list. */
  async function serve(who: Person, id: string, target: NestExpressApplication = app) {
    const res = await open(who, id, { ackListed: true }, target);
    if (res.status !== 200) throw new Error(`open answered ${res.status}: ${res.text}`);
    const served = await file(who, (res.body as { token: string }).token, target);
    if (served.status !== 200) throw new Error(`the file answered ${served.status}`);
  }

  /** The author's list of a Flash (`query`: the page and its size). */
  const viewers = (who: Person, id: string, query = '', target: NestExpressApplication = app) =>
    request(target.getHttpServer()).get(`/v1/swipe/flashes/${id}/viewers${query}`).set(who.auth);
  const mine = (who: Person, target: NestExpressApplication = app) =>
    request(target.getHttpServer()).get('/v1/swipe/flashes/mine').set(who.auth);
  /** A reaction with the body exactly as given (`undefined`: no body at all). */
  const react = (who: Person, id: string, body: unknown, target: NestExpressApplication = app) => {
    const call = request(target.getHttpServer())
      .put(`/v1/swipe/flashes/${id}/reaction`)
      .set(who.auth);
    return body === undefined ? call : call.send(body as object);
  };
  const unreact = (who: Person, id: string, target: NestExpressApplication = app) =>
    request(target.getHttpServer()).delete(`/v1/swipe/flashes/${id}/reaction`).set(who.auth);
  /** `POST /swipe/people/block` with the body exactly as given. */
  const blockBy = (who: Person, body: object, target: NestExpressApplication = app) =>
    request(target.getHttpServer()).post('/v1/swipe/people/block').set(who.auth).send(body);
  const reactionRow = (flashId: string, userId: string) =>
    prisma.swipeFlashReaction.findUnique({ where: { flashId_userId: { flashId, userId } } });

  const viewRow = (flashId: string, viewerId: string) =>
    prisma.swipeFlashView.findUnique({ where: { flashId_viewerId: { flashId, viewerId } } });

  const reload = (id: string) => prisma.swipeFlash.findUnique({ where: { id } });

  /** Waits until `count` database sessions wait for a lock: a barrier on the lock, not a clock. */
  async function waiting(count: number): Promise<void> {
    for (let spins = 0; spins < 5000; spins += 1) {
      const rows = await prisma.$queryRaw<{ n: number }[]>`
        SELECT count(*)::int AS n FROM pg_stat_activity
        WHERE datname = current_database() AND pid <> pg_backend_pid() AND wait_event_type = 'Lock'`;
      if ((rows[0]?.n ?? 0) >= count) return;
      await sleep(2);
    }
    throw new Error(`fewer than ${count} sessions ever waited for a lock`);
  }

  /**
   * A transaction that holds what `work` takes until `release()`: what another request in flight
   * looks like to the next one. `commit: false` rolls it back instead.
   */
  async function hold(work: (tx: Prisma.TransactionClient) => Promise<void>) {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let held!: () => void;
    const ready = new Promise<void>((resolve) => (held = resolve));
    const finished = prisma.$transaction(
      async (tx) => {
        await work(tx);
        held();
        await gate;
      },
      { timeout: 60_000, maxWait: 60_000 },
    );
    // A test that fails before it lets go must not leave the next one waiting for ever.
    holders.push({ release, finished: finished.catch(() => undefined) });
    await ready;
    return { release, finished };
  }

  /** `done` as soon as the call has ended, `blocked` as soon as a session waits for a lock. */
  async function doneOrBlocked(call: PromiseLike<unknown>): Promise<'done' | 'blocked'> {
    let ended = false;
    void call.then(
      () => (ended = true),
      () => (ended = true),
    );
    for (;;) {
      if (ended) return 'done';
      const rows = await prisma.$queryRaw<{ n: number }[]>`
        SELECT count(*)::int AS n FROM pg_stat_activity
        WHERE datname = current_database() AND pid <> pg_backend_pid() AND wait_event_type = 'Lock'`;
      if ((rows[0]?.n ?? 0) > 0) return 'blocked';
      await sleep(2);
    }
  }

  const holdPair = (a: string, b: string, then?: (tx: Prisma.TransactionClient) => Promise<void>) =>
    hold(async (tx) => {
      await lockPair(tx, a, b);
      if (then) await then(tx);
    });

  const holdView = (flashId: string, viewerId: string) =>
    hold(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM swipe_flash_views
        WHERE flash_id = ${flashId}::uuid AND viewer_id = ${viewerId}::uuid FOR UPDATE`;
    });

  const holdFlash = (flashId: string, then?: (tx: Prisma.TransactionClient) => Promise<void>) =>
    hold(async (tx) => {
      await tx.$queryRaw`SELECT id FROM swipe_flashes WHERE id = ${flashId}::uuid FOR UPDATE`;
      if (then) await then(tx);
    });

  /** Everything this run made, for the next test not to see it whatever the order. */
  async function clean() {
    for (const holder of holders.splice(0)) {
      holder.release();
      await holder.finished;
    }
    // The folder is this run's own: every file in it is a test's.
    for (const stored of await storage.list()) await storage.remove(stored.key);
    await prisma.swipeFlash.deleteMany({
      where: { owner: { email: { endsWith: `${tag}@neoqlick.test` } } },
    });
    await prisma.swipeBlock.deleteMany({
      where: { blocker: { email: { endsWith: `${tag}@neoqlick.test` } } },
    });
    await prisma.swipeBlock.deleteMany({
      where: { blocked: { email: { endsWith: `${tag}@neoqlick.test` } } },
    });
  }

  async function close() {
    await prisma.user.deleteMany({ where: { email: { endsWith: `${tag}@neoqlick.test` } } });
    vi.restoreAllMocks();
    await app.close();
    await rm(uploads, { recursive: true, force: true });
  }

  return {
    app,
    prisma,
    storage,
    server,
    tag,
    uploads,
    arrange,
    member,
    newCountry,
    flash,
    match,
    block,
    card,
    circles,
    closed,
    open,
    openRaw,
    file,
    ownFile,
    del,
    tokenOf,
    serve,
    viewers,
    mine,
    react,
    unreact,
    blockBy,
    reactionRow,
    viewRow,
    reload,
    waiting,
    doneOrBlocked,
    hold,
    holdPair,
    holdView,
    holdFlash,
    clean,
    close,
  };
}

export type FlashHarness = Awaited<ReturnType<typeof bootFlash>>;

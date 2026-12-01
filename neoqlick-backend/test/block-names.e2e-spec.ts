import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { JwtService } from '@nestjs/jwt';
import { NotFoundException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import * as argon2 from 'argon2';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { configureApp } from '../src/app.setup.js';
import { AppConfigService } from '../src/config/app-config.service.js';
import { Role } from '../src/generated/prisma/client.js';
import { AdultEvents } from '../src/modules/adult/adult-events.js';
import { AdultSafetyService } from '../src/modules/adult/adult-safety.service.js';
import { MailService } from '../src/modules/mail/mail.service.js';
import { SWIPE_TERMS_VERSION } from '../src/modules/swipe/swipe.schemas.js';
import { VIDEOCHAT_TERMS_VERSION } from '../src/modules/videochat/videochat.schemas.js';
import { VideochatService } from '../src/modules/videochat/videochat.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

const PASSWORD = 'e2e-block-names-password-1';
const tag = randomUUID().slice(0, 6);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
/** How long a barrier waits before it fails with what it was waiting for (never a pause). */
const BARRIER_MS = 5_000;
/** A date long past: a hold of a name that left is over whatever today is. */
const LONG_AGO = new Date('2020-01-01T00:00:00Z');
const APPS = ['CRUISING', 'SWIPE', 'VIDEOCHAT'] as const;
type App = (typeof APPS)[number];

type Person = {
  id: string;
  name: string;
  email: string;
  auth: { Authorization: string; 'X-Forwarded-For': string };
};

type Names = Partial<Record<'cruising' | 'swipe' | 'videochat', string>>;

/**
 * The name a block keeps (flash-v3 A3): each app's row keeps the person's name in that app when
 * the block was made, and the list of blocks shows it, whatever they are called afterwards.
 */
describe('the name kept in the list of blocks (e2e, flash-v3 A3)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let safety: AdultSafetyService;
  let cruisingVersion: string;
  let admin: Person;
  let passwordHash: string;
  let made = 0;
  const created: string[] = [];
  /** Marks this file's database sessions, so other runs on the same server never count. */
  const appName = `block-names-${tag}`;

  const server = () => app.getHttpServer();

  async function person(label: string, role: Role = Role.CLIENT): Promise<Person> {
    made += 1;
    const name = `${label.toLowerCase().slice(0, 5)}_${tag}_${made}`;
    const email = `e2e-bn-${name}@neoqlick.test`;
    const user = await prisma.user.create({
      data: {
        email,
        name: label,
        role,
        passwordHash,
        username: name,
        birthYear: 1990,
        adultConfirmedAt: new Date(),
      },
    });
    created.push(user.id);
    const token = await app.get(JwtService).signAsync({ sub: user.id, email, name: label, role });
    return {
      id: user.id,
      name,
      email,
      auth: { Authorization: `Bearer ${token}`, 'X-Forwarded-For': `10.94.${made % 250}.${made}` },
    };
  }

  /** Entered in the apps given (all three by default), named `names` there (the username if absent). */
  async function member(label: string, apps: readonly App[] = APPS, names: Names = {}) {
    const who = await person(label);
    const now = new Date();
    if (apps.includes('CRUISING')) {
      await prisma.cruisingProfile.create({
        data: {
          userId: who.id,
          birthYear: 1990,
          termsVersion: cruisingVersion,
          acceptedAt: now,
          nickname: names.cruising ?? who.name,
        },
      });
    }
    if (apps.includes('SWIPE')) {
      await prisma.swipeProfile.create({
        data: {
          userId: who.id,
          adultConfirmedAt: now,
          termsVersion: SWIPE_TERMS_VERSION,
          termsAcceptedAt: now,
          nickname: names.swipe ?? who.name,
        },
      });
    }
    if (apps.includes('VIDEOCHAT')) {
      await prisma.videochatProfile.create({
        data: {
          userId: who.id,
          adultConfirmedAt: now,
          termsVersion: VIDEOCHAT_TERMS_VERSION,
          termsAcceptedAt: now,
          nickname: names.videochat ?? who.name,
        },
      });
    }
    return who;
  }

  // ---- Blocking, from each app --------------------------------------------------------------------

  const blockFromCruising = (blocker: Person, nickname: string) =>
    request(server()).post('/v1/cruising/blocks').set(blocker.auth).send({ nickname });

  async function blockFromSwipe(blocker: Person, blocked: Person) {
    const [userAId, userBId] =
      blocker.id < blocked.id ? [blocker.id, blocked.id] : [blocked.id, blocker.id];
    const match = await prisma.swipeMatch.create({ data: { userAId, userBId } });
    await request(server())
      .post(`/v1/swipe/matches/${match.id}/block`)
      .set(blocker.auth)
      .expect(204);
  }

  /** From a call: `shown` is what the gateway passes (null: the name was hidden); absent: not given. */
  const blockFromVideochat = (blocker: Person, blocked: Person, ...shown: [] | [string | null]) =>
    app.get(VideochatService).block(blocker.id, blocked.id, ...shown);

  // ---- Reading ------------------------------------------------------------------------------------

  /** What each app's row of the block kept (undefined: no row). */
  async function kept(blocker: Person, blocked: Person) {
    const where = { blockerId_blockedId: { blockerId: blocker.id, blockedId: blocked.id } };
    const [cruising, swipe, videochat] = await Promise.all([
      prisma.cruisingBlock.findUnique({ where }),
      prisma.swipeBlock.findUnique({ where }),
      prisma.videochatBlock.findUnique({ where }),
    ]);
    return {
      cruising: cruising?.nameAtBlock,
      swipe: swipe?.nameAtBlock,
      videochat: videochat?.nameAtBlock,
    };
  }

  const exists = async (blocker: Person, blocked: Person) =>
    (await prisma.cruisingBlock.count({
      where: { blockerId: blocker.id, blockedId: blocked.id },
    })) +
      (await prisma.swipeBlock.count({ where: { blockerId: blocker.id, blockedId: blocked.id } })) +
      (await prisma.videochatBlock.count({
        where: { blockerId: blocker.id, blockedId: blocked.id },
      })) ===
    3;

  /** The names `GET /adult/blocks` gives, newest first, in the asking app. */
  async function listed(who: Person, asking: App): Promise<Array<string | null>> {
    const res = await request(server())
      .get(`/v1/adult/blocks?app=${asking}`)
      .set(who.auth)
      .expect(200);
    return res.body.items.map((item: { name: string | null }) => item.name);
  }

  async function cruisingList(who: Person): Promise<string[]> {
    const res = await request(server()).get('/v1/cruising/blocks').set(who.auth).expect(200);
    return res.body.items.map((item: { nickname: string }) => item.nickname);
  }

  const rename = (who: Person, username: string) =>
    request(server()).put('/v1/auth/me/username').set(who.auth).send({ username });

  /** The previous API's insert: the three tables without the new column. */
  async function oldInsert(blocker: Person, blocked: Person, sourceApp: App | null) {
    for (const table of ['cruising_blocks', 'swipe_blocks', 'videochat_blocks']) {
      await prisma.$executeRawUnsafe(
        `INSERT INTO ${table} (blocker_id, blocked_id, created_at, source_app)
         VALUES ($1::uuid, $2::uuid, now(), $3::"AdultApp")`,
        blocker.id,
        blocked.id,
        sourceApp,
      );
    }
  }

  /** Puts a block's three rows at an exact time, so "the latest" never depends on the clock. */
  async function setBlockTime(blocker: Person, blocked: Person, createdAt: Date) {
    const where = { blockerId: blocker.id, blockedId: blocked.id };
    await prisma.cruisingBlock.updateMany({ where, data: { createdAt } });
    await prisma.swipeBlock.updateMany({ where, data: { createdAt } });
    await prisma.videochatBlock.updateMany({ where, data: { createdAt } });
  }

  // ---- Barriers on the locks ----------------------------------------------------------------------

  /** Sessions of this file that wait for a lock right now. */
  async function waiting(): Promise<number> {
    const rows = await prisma.$queryRaw<Array<{ n: bigint }>>`
      SELECT count(*) AS n FROM pg_stat_activity
      WHERE application_name = ${appName} AND wait_event_type = 'Lock'
        AND datname = current_database()`;
    return Number(rows[0]?.n ?? 0);
  }

  async function until(condition: () => boolean | Promise<boolean>, what: string) {
    const deadline = Date.now() + BARRIER_MS;
    while (!(await condition())) {
      if (Date.now() > deadline) {
        throw new Error(
          `barrier: waited ${BARRIER_MS} ms for ${what}; waiting sessions: ${await waiting()}`,
        );
      }
      await sleep(5);
    }
  }

  /**
   * Holds the block's transaction open, with its locks, right after the accounts are locked and
   * before any name is read: `during` runs meanwhile and the block goes on when it asks to.
   */
  async function blockHeld(
    block: () => Promise<unknown>,
    during: (release: () => void) => Promise<void>,
  ): Promise<PromiseSettledResult<unknown>> {
    const store = safety.stores.CRUISING;
    const original = store.applyBlock.bind(store);
    let reached = false;
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    const spy = vi
      .spyOn(store, 'applyBlock')
      .mockImplementation(async (...args: Parameters<typeof original>) => {
        reached = true;
        await released;
        await original(...args);
      });
    const blocking = block();
    const settled = Promise.allSettled([blocking]);
    try {
      await until(() => reached, 'the block to hold its locks');
      await during(release);
    } finally {
      release();
      spy.mockRestore();
    }
    return (await settled)[0]!;
  }

  /** An open transaction that has written `work` and keeps it, with its row locks, until `commit`. */
  function heldTransaction(
    work: (tx: Parameters<Parameters<PrismaService['$transaction']>[0]>[0]) => Promise<void>,
  ) {
    let commit!: () => void;
    let written!: () => void;
    const gate = new Promise<void>((resolve) => (commit = resolve));
    const done = new Promise<void>((resolve) => (written = resolve));
    const run = prisma.$transaction(
      async (tx) => {
        await work(tx);
        written();
        await gate;
      },
      { timeout: 20_000 },
    );
    return { written: done, commit, run };
  }

  beforeAll(async () => {
    const url = new URL(process.env.DATABASE_URL ?? '');
    url.searchParams.set('application_name', appName);
    process.env.DATABASE_URL = url.toString();
    // Imported now, not above: the module reads the environment when it is loaded.
    const { AppModule } = await import('../src/app.module.js');
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({ bufferLogs: true });
    configureApp(app);
    await app.init();
    prisma = app.get(PrismaService);
    safety = app.get(AdultSafetyService);
    cruisingVersion = app.get(AppConfigService).cruisingTermsVersion;
    passwordHash = await argon2.hash(PASSWORD, { type: argon2.argon2id });
    vi.spyOn(app.get(MailService), 'send').mockImplementation(async () => undefined);
    admin = await person('Admin', Role.ADMIN);
  });

  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    await prisma?.user.deleteMany({ where: { id: { in: created } } });
    await app?.close();
  });

  // ---- The three apps -----------------------------------------------------------------------------

  describe('the name its maker saw', () => {
    it.each(APPS)(
      'blocked from %s: the name seen there, the same in the three rows and in every list',
      async (source) => {
        const blocker = await member('Ana');
        const sfx = source.slice(0, 2).toLowerCase();
        const names = {
          cruising: `cr_${tag}_${sfx}`,
          swipe: `sw_${tag}_${sfx}`,
          videochat: `vc_${tag}_${sfx}`,
        };
        const target = await member('Bob', APPS, names);
        if (source === 'CRUISING') await blockFromCruising(blocker, names.cruising).expect(204);
        if (source === 'SWIPE') await blockFromSwipe(blocker, target);
        if (source === 'VIDEOCHAT') await blockFromVideochat(blocker, target);
        const seen = names[source.toLowerCase() as keyof typeof names];
        expect(await kept(blocker, target)).toEqual({
          cruising: seen,
          swipe: seen,
          videochat: seen,
        });
        // Nothing of the person's name in the other two apps is kept.
        for (const other of Object.values(names).filter((name) => name !== seen)) {
          expect(JSON.stringify(await kept(blocker, target))).not.toContain(other);
        }
        for (const asking of APPS) expect(await listed(blocker, asking)).toEqual([seen]);
        expect(await cruisingList(blocker)).toEqual([seen]);
      },
    );

    it('shown in a call: that nickname is kept and lifts the block from Cruising', async () => {
      const blocker = await member('Cy');
      const target = await member('Dee', APPS, { cruising: `cr_${tag}_sh` });
      await blockFromVideochat(blocker, target, `shown_${tag}`);
      expect(await kept(blocker, target)).toEqual({
        cruising: `shown_${tag}`,
        swipe: `shown_${tag}`,
        videochat: `shown_${tag}`,
      });
      for (const asking of APPS) expect(await listed(blocker, asking)).toEqual([`shown_${tag}`]);
      await request(server())
        .delete(`/v1/cruising/blocks/cr_${tag}_sh`)
        .set(blocker.auth)
        .expect(404);
      await request(server())
        .delete(`/v1/cruising/blocks/shown_${tag}`)
        .set(blocker.auth)
        .expect(204);
      expect(await exists(blocker, target)).toBe(false);
    });

    it.each([
      ['the gateway says it was hidden', [null]],
      ['not given, and the person has none in the video chat', []],
    ] as const)(
      'hidden in a call (%s): nothing in any list, no name to guess, only the reference lifts it',
      async (_label, shown) => {
        const blocker = await member('Eve');
        const crName = `cr_${tag}_hd${shown.length}`;
        const swName = `sw_${tag}_hd${shown.length}`;
        const target = await member('Fay', APPS, { cruising: crName, swipe: swName });
        await prisma.videochatProfile.update({
          where: { userId: target.id },
          data: { nickname: null },
        });
        await blockFromVideochat(blocker, target, ...(shown as [] | [null]));
        expect(await kept(blocker, target)).toEqual({ cruising: '', swipe: '', videochat: '' });
        for (const asking of APPS) expect(await listed(blocker, asking)).toEqual([null]);
        expect(await cruisingList(blocker)).toEqual([]);
        // Neither of the names the person has can be tried against the block.
        for (const guess of [crName, swName]) {
          await request(server())
            .delete(`/v1/cruising/blocks/${guess}`)
            .set(blocker.auth)
            .expect(404);
        }
        expect(await exists(blocker, target)).toBe(true);
        const list = await request(server())
          .get('/v1/adult/blocks?app=VIDEOCHAT')
          .set(blocker.auth)
          .expect(200);
        await request(server())
          .delete(`/v1/adult/blocks/${list.body.items[0].ref}`)
          .set(blocker.auth)
          .expect(204);
        expect(await exists(blocker, target)).toBe(false);
      },
    );

    it('they saw none (null given) although the person has a name in the source app: nothing is kept', async () => {
      const blocker = await member('Una');
      const target = await member('Val');
      await safety.block(blocker.id, target.id, 'CRUISING', null);
      expect(await kept(blocker, target)).toEqual({ cruising: '', swipe: '', videochat: '' });
      for (const asking of APPS) expect(await listed(blocker, asking)).toEqual([null]);
    });

    it('a person with a name in one app only: that name, in the three rows', async () => {
      const blocker = await member('Gil');
      const onlyCruising = await member('Hal', ['CRUISING']);
      await blockFromCruising(blocker, onlyCruising.name).expect(204);
      expect(await kept(blocker, onlyCruising)).toEqual({
        cruising: onlyCruising.name,
        swipe: onlyCruising.name,
        videochat: onlyCruising.name,
      });
      const onlyVideo = await member('Ida', ['VIDEOCHAT']);
      await blockFromVideochat(blocker, onlyVideo);
      expect(await kept(blocker, onlyVideo)).toEqual({
        cruising: onlyVideo.name,
        swipe: onlyVideo.name,
        videochat: onlyVideo.name,
      });
      // One who has a name in the source app only is not a name in any other app of theirs.
      const onlySwipe = await member('Jo', ['SWIPE']);
      await blockFromSwipe(blocker, onlySwipe);
      expect(await listed(blocker, 'VIDEOCHAT')).toContain(onlySwipe.name);
    });

    it.each(['CRUISING', 'SWIPE', 'VIDEOCHAT', null] as const)(
      'the migration: rows that kept each app its own name (made in %s) keep the source app name',
      async (source) => {
        const blocker = await member('Nil');
        const target = await member('Oto');
        const other = await member('Pau');
        await oldInsert(blocker, target, source);
        await oldInsert(blocker, other, source);
        const where = { blockerId: blocker.id, blockedId: target.id };
        await prisma.cruisingBlock.updateMany({ where, data: { nameAtBlock: 'cru' } });
        await prisma.swipeBlock.updateMany({ where, data: { nameAtBlock: 'swi' } });
        await prisma.videochatBlock.updateMany({ where, data: { nameAtBlock: '' } });
        // A row from before among new ones: it stays null, and gives nothing to the others.
        const mixedRows = { cruising: 'mix', swipe: 'mix', videochat: 'mix' } as Record<
          string,
          string | null
        >;
        mixedRows[(source ?? 'SWIPE').toLowerCase()] = null;
        mixedRows[source === 'CRUISING' ? 'swipe' : 'cruising'] = source ? 'own' : 'mix';
        const mixed = { blockerId: blocker.id, blockedId: other.id };
        await prisma.cruisingBlock.updateMany({
          where: mixed,
          data: { nameAtBlock: mixedRows.cruising },
        });
        await prisma.swipeBlock.updateMany({
          where: mixed,
          data: { nameAtBlock: mixedRows.swipe },
        });
        await prisma.videochatBlock.updateMany({
          where: mixed,
          data: { nameAtBlock: mixedRows.videochat },
        });
        const late = await member('Quo');
        await oldInsert(blocker, late, source);
        const lateWhere = { blockerId: blocker.id, blockedId: late.id };
        if (source === 'CRUISING') {
          await prisma.cruisingBlock.updateMany({ where: lateWhere, data: { nameAtBlock: 'x' } });
        } else if (source === 'SWIPE') {
          await prisma.swipeBlock.updateMany({ where: lateWhere, data: { nameAtBlock: 'x' } });
        } else {
          await prisma.videochatBlock.updateMany({ where: lateWhere, data: { nameAtBlock: 'x' } });
        }
        const lateRows = await kept(blocker, late);
        const sql = readFileSync(
          join(
            import.meta.dirname,
            '../prisma/migrations/20261202100000_block_seen_name/migration.sql',
          ),
          'utf8',
        );
        const own = { cruising: 'cru', swipe: 'swi', videochat: '' };
        const seen = source && { CRUISING: 'cru', SWIPE: 'swi', VIDEOCHAT: '' }[source];
        for (let time = 0; time < 2; time += 1) {
          for (const statement of sql.split(';').filter((part) => part.includes('UPDATE'))) {
            await prisma.$executeRawUnsafe(statement);
          }
          expect(await kept(blocker, target)).toEqual(
            seen === null ? own : { cruising: seen, swipe: seen, videochat: seen },
          );
          expect(await kept(blocker, other)).toEqual(mixedRows);
          expect(await kept(blocker, late)).toEqual(lateRows);
        }
      },
    );

    it.each(['CRUISING', 'SWIPE', 'VIDEOCHAT', null] as const)(
      'a row from before (made in %s): the current name only where it was made, or with no app, never in Videochat',
      async (source) => {
        const blocker = await member('Kim');
        const target = await member('Lia');
        await oldInsert(blocker, target, source);
        expect(await kept(blocker, target)).toEqual({
          cruising: null,
          swipe: null,
          videochat: null,
        });
        for (const asking of APPS) {
          // Never in the video chat: the name may have been hidden there.
          const told = asking !== 'VIDEOCHAT' && (source === null || source === asking);
          const shown = told ? target.name : null;
          expect(await listed(blocker, asking)).toEqual([shown]);
        }
        expect(await cruisingList(blocker)).toEqual(
          source === null || source === 'CRUISING' ? [target.name] : [],
        );
        const lifted = source === null || source === 'CRUISING';
        await request(server())
          .delete(`/v1/cruising/blocks/${target.name}`)
          .set(blocker.auth)
          .expect(lifted ? 204 : 404);
        expect(await exists(blocker, target)).toBe(!lifted);
      },
    );
  });

  // ---- A name that changes ------------------------------------------------------------------------

  describe('a name that changes after the block', () => {
    it('the list keeps the name they had, in the three apps and in Cruising', async () => {
      const blocker = await member('Fay');
      const target = await member('Gus');
      const before = target.name;
      await blockFromCruising(blocker, before).expect(204);
      const after = `${before.slice(0, 15)}_new`;
      await rename(target, after).expect(200);
      expect(
        (await prisma.cruisingProfile.findUniqueOrThrow({ where: { userId: target.id } })).nickname,
      ).toBe(after);
      for (const asking of APPS) expect(await listed(blocker, asking)).toEqual([before]);
      expect(await cruisingList(blocker)).toEqual([before]);
      expect(await kept(blocker, target)).toEqual({
        cruising: before,
        swipe: before,
        videochat: before,
      });
    });

    it('the name the blocker was looking at is kept in the three rows', async () => {
      const blocker = await member('Zoe');
      const target = await member('Ada');
      const seen = `${target.name.slice(0, 13)}_seen`;
      // They looked at `seen`; by the time the block is made the person is called `target.name`.
      await safety.block(blocker.id, target.id, 'CRUISING', seen);
      expect(await kept(blocker, target)).toEqual({ cruising: seen, swipe: seen, videochat: seen });
      expect(await cruisingList(blocker)).toEqual([seen]);
      // Never two names of one person in two lists.
      expect(await listed(blocker, 'SWIPE')).toEqual([seen]);
      // Also where they have no profile in the other apps.
      const other = await member('Bea', ['SWIPE']);
      await safety.block(blocker.id, other.id, 'CRUISING', 'someone_else');
      expect(await kept(blocker, other)).toEqual({
        cruising: 'someone_else',
        swipe: 'someone_else',
        videochat: 'someone_else',
      });
    });

    it('blocked twice: the second block keeps the first name; lifted and blocked again, the new one', async () => {
      const blocker = await member('Hal');
      const target = await member('Ian');
      const first = target.name;
      await blockFromCruising(blocker, first).expect(204);
      const second = `${first.slice(0, 15)}_two`;
      await rename(target, second).expect(200);
      // Blocked again, now by the new name and from another app.
      await blockFromCruising(blocker, second).expect(204);
      await blockFromVideochat(blocker, target);
      expect(await kept(blocker, target)).toEqual({
        cruising: first,
        swipe: first,
        videochat: first,
      });
      expect(await listed(blocker, 'CRUISING')).toEqual([first]);
      await request(server()).delete(`/v1/cruising/blocks/${first}`).set(blocker.auth).expect(204);
      await blockFromCruising(blocker, second).expect(204);
      expect(await kept(blocker, target)).toEqual({
        cruising: second,
        swipe: second,
        videochat: second,
      });
    });
  });

  // ---- Lifting a block ----------------------------------------------------------------------------

  describe('lifting a block', () => {
    it('by the name it kept, and by the current name only when it kept none', async () => {
      const blocker = await member('Jo');
      const target = await member('Kim');
      const before = target.name;
      await blockFromCruising(blocker, before).expect(204);
      const after = `${before.slice(0, 15)}_cur`;
      await rename(target, after).expect(200);
      // The current name is not the one the block kept: nothing to lift.
      await request(server()).delete(`/v1/cruising/blocks/${after}`).set(blocker.auth).expect(404);
      expect(await exists(blocker, target)).toBe(true);
      await request(server()).delete(`/v1/cruising/blocks/${before}`).set(blocker.auth).expect(204);
      expect(await exists(blocker, target)).toBe(false);
      await request(server()).delete(`/v1/cruising/blocks/${before}`).set(blocker.auth).expect(404);
    });

    it('by reference, whatever the names', async () => {
      const blocker = await member('Nia');
      const target = await member('Oto');
      await blockFromSwipe(blocker, target);
      await rename(target, `${target.name.slice(0, 15)}_ref`).expect(200);
      const list = await request(server())
        .get('/v1/adult/blocks?app=SWIPE')
        .set(blocker.auth)
        .expect(200);
      expect(list.body.items).toEqual([expect.objectContaining({ name: target.name })]);
      await request(server())
        .delete(`/v1/adult/blocks/${list.body.items[0].ref}`)
        .set(blocker.auth)
        .expect(204);
      expect(await exists(blocker, target)).toBe(false);
    });

    it('a name released after 14 days and taken by another: two rows with the same stored name, the latest first', async () => {
      const blocker = await member('Pam');
      const first = await member('Quin');
      const shared = first.name;
      await blockFromCruising(blocker, shared).expect(204);
      await rename(first, `${shared.slice(0, 14)}_gone`).expect(200);
      // The hold of the name it left is over (14 days), and another member takes it.
      await prisma.cruisingNicknameChange.updateMany({
        where: { userId: first.id },
        data: { changedAt: LONG_AGO },
      });
      const second = await member('Rex');
      await rename(second, shared).expect(200);
      await blockFromCruising(blocker, shared).expect(204);
      expect(await kept(blocker, second)).toEqual({
        cruising: shared,
        swipe: shared,
        videochat: shared,
      });
      await setBlockTime(blocker, first, new Date('2026-01-01T00:00:00Z'));
      await setBlockTime(blocker, second, new Date('2026-02-01T00:00:00Z'));
      expect(await cruisingList(blocker)).toEqual([shared, shared]);

      // The same stored name twice: the latest goes first, the earlier one next, then nothing.
      await request(server()).delete(`/v1/cruising/blocks/${shared}`).set(blocker.auth).expect(204);
      expect(await exists(blocker, second)).toBe(false);
      expect(await exists(blocker, first)).toBe(true);
      await request(server()).delete(`/v1/cruising/blocks/${shared}`).set(blocker.auth).expect(204);
      expect(await exists(blocker, first)).toBe(false);
      await request(server()).delete(`/v1/cruising/blocks/${shared}`).set(blocker.auth).expect(404);
    });

    it('the name another member took never lifts the block of the one who left it', async () => {
      const blocker = await member('Sol');
      const first = await member('Tia');
      const shared = first.name;
      await blockFromCruising(blocker, shared).expect(204);
      await rename(first, `${shared.slice(0, 14)}_away`).expect(200);
      await prisma.cruisingNicknameChange.updateMany({
        where: { userId: first.id },
        data: { changedAt: LONG_AGO },
      });
      const holder = await member('Uma');
      await rename(holder, shared).expect(200);
      // The holder of the name now is not blocked and the name goes to the block that kept it.
      await request(server()).delete(`/v1/cruising/blocks/${shared}`).set(blocker.auth).expect(204);
      expect(await exists(blocker, first)).toBe(false);
      expect(await prisma.cruisingBlock.count({ where: { blockedId: holder.id } })).toBe(0);
    });
  });

  // ---- Accounts that go ---------------------------------------------------------------------------

  describe('a deleted account', () => {
    it('takes its blocks, and their names, with it', async () => {
      const blocker = await member('Val');
      const gone = await member('Wes');
      const stays = await member('Xan');
      await blockFromCruising(blocker, gone.name).expect(204);
      await blockFromCruising(blocker, stays.name).expect(204);
      await request(server())
        .delete('/v1/auth/me')
        .set(gone.auth)
        .send({ password: PASSWORD })
        .expect(204);
      expect(await listed(blocker, 'CRUISING')).toEqual([stays.name]);
      expect(await listed(blocker, 'SWIPE')).toEqual([stays.name]);
      expect(await cruisingList(blocker)).toEqual([stays.name]);
      await request(server())
        .delete(`/v1/cruising/blocks/${gone.name}`)
        .set(blocker.auth)
        .expect(404);
      // The blocker's own deletion leaves nothing of what they kept.
      await request(server())
        .delete('/v1/auth/me')
        .set(blocker.auth)
        .send({ password: PASSWORD })
        .expect(204);
      expect(
        (await prisma.cruisingBlock.count({ where: { blockerId: blocker.id } })) +
          (await prisma.swipeBlock.count({ where: { blockerId: blocker.id } })) +
          (await prisma.videochatBlock.count({ where: { blockerId: blocker.id } })),
      ).toBe(0);
    });
  });

  // ---- What others see ----------------------------------------------------------------------------

  describe('the team, the export and the old website', () => {
    it('the admin panel and the export say nothing of the kept name', async () => {
      const blocker = await member('Yan');
      const target = await member('Zed');
      const before = target.name;
      await blockFromCruising(blocker, before).expect(204);
      await rename(target, `${before.slice(0, 15)}_adm`).expect(200);

      const panel = await request(server())
        .get(`/v1/admin/adult/users/${target.id}`)
        .set(admin.auth)
        .expect(200);
      expect(panel.body.blockedBy).toBe(1);
      expect(JSON.stringify(panel.body)).not.toMatch(/nameAtBlock|name_at_block/);
      const blockerPanel = await request(server())
        .get(`/v1/admin/adult/users/${blocker.id}`)
        .set(admin.auth)
        .expect(200);
      expect(blockerPanel.body.blockedBy).toBe(0);
      expect(JSON.stringify(blockerPanel.body)).not.toMatch(/nameAtBlock|name_at_block/);
      expect(JSON.stringify(blockerPanel.body)).not.toContain(before);

      const exported = await request(server())
        .get('/v1/auth/me/export')
        .set(blocker.auth)
        .expect(200);
      expect(exported.body.adult.blocks).toEqual([
        { sourceApp: 'CRUISING', createdAt: expect.any(String) },
      ]);
      expect(JSON.stringify(exported.body)).not.toMatch(/nameAtBlock|name_at_block/);
      expect(JSON.stringify(exported.body)).not.toContain(before);
      const theirs = await request(server()).get('/v1/auth/me/export').set(target.auth).expect(200);
      expect(JSON.stringify(theirs.body)).not.toMatch(/nameAtBlock|name_at_block/);
    });

    it('the lists keep the shape the website reads', async () => {
      const blocker = await member('Abe');
      const target = await member('Bia');
      await blockFromCruising(blocker, target.name).expect(204);
      const adult = await request(server())
        .get('/v1/adult/blocks?app=CRUISING')
        .set(blocker.auth)
        .expect(200);
      expect(Object.keys(adult.body)).toEqual(['items']);
      expect(Object.keys(adult.body.items[0]).toSorted()).toEqual([
        'createdAt',
        'name',
        'ref',
        'sourceApp',
      ]);
      const cruising = await request(server())
        .get('/v1/cruising/blocks')
        .set(blocker.auth)
        .expect(200);
      expect(Object.keys(cruising.body.items[0]).toSorted()).toEqual(['createdAt', 'nickname']);
    });
  });

  // ---- Races --------------------------------------------------------------------------------------

  describe('a block against a username change', () => {
    it('block first: the change waits for it, and every row keeps the name before it', async () => {
      const blocker = await member('Cy');
      const target = await member('Di');
      const before = target.name;
      const after = `${before.slice(0, 14)}_race`;
      const result = await blockHeld(
        () => safety.block(blocker.id, target.id, 'SWIPE'),
        async (release) => {
          const renaming = rename(target, after).then((res) => res);
          const renamed = Promise.allSettled([renaming]);
          // The change is waiting for the accounts' rows the block holds.
          await until(
            async () => (await waiting()) >= 1,
            'the username change to wait for the block',
          );
          expect((await prisma.user.findUniqueOrThrow({ where: { id: target.id } })).username).toBe(
            before,
          );
          release();
          const [settled] = await renamed;
          expect(settled).toMatchObject({ status: 'fulfilled', value: { status: 200 } });
        },
      );
      expect(result.status).toBe('fulfilled');
      expect(await kept(blocker, target)).toEqual({
        cruising: before,
        swipe: before,
        videochat: before,
      });
      expect(
        (await prisma.swipeProfile.findUniqueOrThrow({ where: { userId: target.id } })).nickname,
      ).toBe(after);
      expect(await listed(blocker, 'SWIPE')).toEqual([before]);
    });

    it('change first: the block waits for it, and every row keeps the name after it', async () => {
      const blocker = await member('Ed');
      const target = await member('Flo');
      const after = `${target.name.slice(0, 14)}_late`;
      // The same writes as the real change, held open before they commit.
      const change = heldTransaction(async (tx) => {
        await tx.user.update({ where: { id: target.id }, data: { username: after } });
        await tx.cruisingProfile.update({
          where: { userId: target.id },
          data: { nickname: after },
        });
        await tx.swipeProfile.update({ where: { userId: target.id }, data: { nickname: after } });
        await tx.videochatProfile.update({
          where: { userId: target.id },
          data: { nickname: after },
        });
      });
      await change.written;
      const blocking = Promise.allSettled([safety.block(blocker.id, target.id, 'SWIPE')]);
      await until(async () => (await waiting()) >= 1, 'the block to wait for the username change');
      expect(await prisma.swipeBlock.count({ where: { blockerId: blocker.id } })).toBe(0);
      change.commit();
      await change.run;
      expect((await blocking)[0]).toMatchObject({ status: 'fulfilled' });
      // Not a mix of the name before and after: all three are the one the person has now.
      expect(await kept(blocker, target)).toEqual({
        cruising: after,
        swipe: after,
        videochat: after,
      });
    });
  });

  describe('a block against the deletion of an account', () => {
    it('block first: the deletion waits for it and takes what it wrote', async () => {
      const blocker = await member('Gil');
      const target = await member('Hui');
      const result = await blockHeld(
        () => safety.block(blocker.id, target.id, 'SWIPE'),
        async (release) => {
          const deleting = Promise.allSettled([
            request(server())
              .delete('/v1/auth/me')
              .set(target.auth)
              .send({ password: PASSWORD })
              .then((res) => res),
          ]);
          await until(async () => (await waiting()) >= 1, 'the deletion to wait for the block');
          expect(await prisma.user.count({ where: { id: target.id } })).toBe(1);
          release();
          expect((await deleting)[0]).toMatchObject({
            status: 'fulfilled',
            value: { status: 204 },
          });
        },
      );
      expect(result.status).toBe('fulfilled');
      expect(await prisma.user.count({ where: { id: target.id } })).toBe(0);
      expect(await prisma.swipeBlock.count({ where: { blockerId: blocker.id } })).toBe(0);
      expect(await listed(blocker, 'SWIPE')).toEqual([]);
    });

    it.each(['blocked', 'blocker'] as const)(
      'deletion first (the %s): the block waits for it, is a 404 and writes nothing',
      async (who) => {
        const blocker = await member('Ivy');
        const target = await member('Jan');
        const going = who === 'blocked' ? target : blocker;
        const deletion = heldTransaction(async (tx) => {
          await tx.user.delete({ where: { id: going.id } });
        });
        await deletion.written;
        const blocking = Promise.allSettled([safety.block(blocker.id, target.id, 'SWIPE')]);
        await until(async () => (await waiting()) >= 1, 'the block to wait for the deletion');
        deletion.commit();
        await deletion.run;
        const [settled] = await blocking;
        expect(settled).toMatchObject({ status: 'rejected' });
        expect((settled as PromiseRejectedResult).reason).toBeInstanceOf(NotFoundException);
        expect(
          (await prisma.cruisingBlock.count({ where: { blockerId: blocker.id } })) +
            (await prisma.swipeBlock.count({ where: { blockerId: blocker.id } })) +
            (await prisma.videochatBlock.count({ where: { blockerId: blocker.id } })),
        ).toBe(0);
      },
    );
  });

  describe('a person who went while a block was being made', () => {
    it('Swipe answers the own 404 of its page, and a call or chat in progress still ends', async () => {
      const blocker = await member('Kai');
      const target = await member('Lou');
      const [userAId, userBId] =
        blocker.id < target.id ? [blocker.id, target.id] : [target.id, blocker.id];
      const match = await prisma.swipeMatch.create({ data: { userAId, userBId } });
      const heard: Array<{ a: string; b: string }> = [];
      const subscription = app.get(AdultEvents).blocked.subscribe((event) => heard.push(event));
      // The account is being deleted: its rows are locked, not yet gone.
      const deletion = heldTransaction(async (tx) => {
        await tx.user.delete({ where: { id: target.id } });
      });
      await deletion.written;
      const asking = request(server())
        .post('/v1/swipe/people/block')
        .set(blocker.auth)
        .send({ matchId: match.id })
        .then((res) => res);
      const answered = Promise.allSettled([asking]);
      await until(async () => (await waiting()) >= 1, 'the block to wait for the deletion');
      deletion.commit();
      await deletion.run;
      const [settled] = await answered;
      subscription.unsubscribe();
      expect(settled).toMatchObject({ status: 'fulfilled', value: { status: 404 } });
      expect((settled as PromiseFulfilledResult<request.Response>).value.body.detail).toBe(
        'Person not found',
      );
      expect(heard).toEqual([{ a: blocker.id, b: target.id, sourceApp: 'SWIPE' }]);
    });
  });

  describe('a block with no row in Cruising', () => {
    it('with no source app is lifted by the current name; made elsewhere it is a 404', async () => {
      const blocker = await member('Mia');
      const target = await member('Ned');
      for (const table of [prisma.swipeBlock, prisma.videochatBlock] as const) {
        await (table as typeof prisma.swipeBlock).create({
          data: { blockerId: blocker.id, blockedId: target.id, sourceApp: 'SWIPE' },
        });
      }
      await request(server())
        .delete(`/v1/cruising/blocks/${target.name}`)
        .set(blocker.auth)
        .expect(404);
      expect(await prisma.swipeBlock.count({ where: { blockerId: blocker.id } })).toBe(1);
      await prisma.swipeBlock.updateMany({
        data: { sourceApp: null },
        where: { blockerId: blocker.id },
      });
      await prisma.videochatBlock.updateMany({
        data: { sourceApp: null },
        where: { blockerId: blocker.id },
      });
      await request(server())
        .delete(`/v1/cruising/blocks/${target.name}`)
        .set(blocker.auth)
        .expect(204);
      expect(await prisma.swipeBlock.count({ where: { blockerId: blocker.id } })).toBe(0);
      expect(await prisma.videochatBlock.count({ where: { blockerId: blocker.id } })).toBe(0);
      // Nothing left to lift: still a 404.
      await request(server())
        .delete(`/v1/cruising/blocks/${target.name}`)
        .set(blocker.auth)
        .expect(404);
    });
  });

  describe('a long name', () => {
    it('a 40-character Videochat name seen is kept at 30 in the three rows and the block is made', async () => {
      const blocker = await member('Oli');
      const long = 'v'.repeat(40);
      const target = await member('Pat', APPS, { videochat: long });
      await blockFromVideochat(blocker, target);
      expect(await kept(blocker, target)).toEqual({
        cruising: 'v'.repeat(30),
        swipe: 'v'.repeat(30),
        videochat: 'v'.repeat(30),
      });
      expect(await listed(blocker, 'CRUISING')).toEqual(['v'.repeat(30)]);
    });
  });
});

import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Test } from '@nestjs/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { Role } from '../src/generated/prisma/client.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

const tag = randomUUID().slice(0, 8);
const short = tag.slice(0, 6);

const terms = (userId: string, at: string) => ({
  userId,
  adultConfirmedAt: new Date(at),
  termsVersion: 'v',
  termsAcceptedAt: new Date(at),
});

/** The backfill of the `shared_account_profile` migration, run on rows made as before it. */
describe('Shared profile migration: the backfill (e2e)', () => {
  let prisma: PrismaService;
  let close: () => Promise<void>;
  const ids: Record<string, string> = {};

  const make = async (
    key: string,
    data: { username?: string; role?: Role } = {},
  ): Promise<string> => {
    const user = await prisma.user.create({
      data: {
        email: `e2e-backfill-${key}-${tag}@neoqlick.test`,
        name: key,
        passwordHash: 'x',
        role: data.role ?? Role.CLIENT,
        username: data.username ?? null,
      },
    });
    ids[key] = user.id;
    return user.id;
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    const app = moduleRef.createNestApplication();
    await app.init();
    close = () => app.close();
    prisma = app.get(PrismaService);

    // Everything the three apps held before: nothing on the account.
    const a = await make('a');
    await prisma.cruisingProfile.create({
      data: {
        userId: a,
        birthYear: 1990,
        termsVersion: 'v',
        acceptedAt: new Date('2026-03-01T00:00:00Z'),
        nickname: `dune_${short}`,
        country: 'IT',
      },
    });
    await prisma.swipeProfile.create({
      data: { ...terms(a, '2026-02-01T00:00:00Z'), birthYear: 1992, gender: 'MAN', country: 'ES' },
    });
    await prisma.videochatProfile.create({
      data: { ...terms(a, '2026-04-01T00:00:00Z'), gender: 'WOMAN', country: 'FR' },
    });

    // A reserved Cruising nickname: no username (the person chooses one).
    const b = await make('b');
    await prisma.cruisingProfile.create({
      data: {
        userId: b,
        birthYear: 1985,
        termsVersion: 'v',
        acceptedAt: new Date(),
        nickname: 'member',
      },
    });

    // A username they already chose: kept, and the other nickname is not forced on them.
    const c = await make('c', { username: `chosen_${short}` });
    await prisma.cruisingProfile.create({
      data: {
        userId: c,
        birthYear: 1980,
        termsVersion: 'v',
        acceptedAt: new Date(),
        nickname: `other_${short}`,
      },
    });

    // The nickname is another account's username: not copied (usernames are unique).
    await make('d_holder', { username: `same_${short}` });
    const d = await make('d');
    await prisma.cruisingProfile.create({
      data: {
        userId: d,
        birthYear: 1981,
        termsVersion: 'v',
        acceptedAt: new Date(),
        nickname: `same_${short}`,
      },
    });

    // Only the video chat: its gender and country, no year.
    const e = await make('e');
    await prisma.videochatProfile.create({
      data: { ...terms(e, '2026-01-15T00:00:00Z'), gender: 'NONBINARY', country: 'DE' },
    });

    // The team's own account may keep a reserved word.
    await prisma.cruisingProfile.deleteMany({ where: { nickname: 'ad_min' } });
    const f = await make('f', { role: Role.ADMIN });
    await prisma.cruisingProfile.create({
      data: {
        userId: f,
        birthYear: 1975,
        termsVersion: 'v',
        acceptedAt: new Date(),
        nickname: 'ad_min',
      },
    });

    // A Swipe profile with no year, a Videochat country that is not a two-letter code.
    const h = await make('h');
    await prisma.cruisingProfile.create({
      data: { userId: h, birthYear: 1988, termsVersion: 'v', acceptedAt: new Date() },
    });
    await prisma.swipeProfile.create({ data: terms(h, '2026-02-02T00:00:00Z') });
    await prisma.videochatProfile.create({
      data: { ...terms(h, '2026-02-03T00:00:00Z'), gender: 'MAN', country: 'JPN' },
    });

    // Someone who never entered an app.
    await make('g');

    // The statements of the migration after its DDL.
    const sql = await readFile(
      join(
        import.meta.dirname,
        '../prisma/migrations/20261130000000_shared_account_profile/migration.sql',
      ),
      'utf8',
    );
    const backfill = sql.slice(sql.indexOf('-- Backfill'));
    for (const statement of backfill.split(/;\s*\n/)) {
      const body = statement
        .split('\n')
        .filter((line) => !line.trim().startsWith('--'))
        .join('\n')
        .trim();
      if (body) await prisma.$executeRawUnsafe(body);
    }
  });

  afterAll(async () => {
    if (prisma) {
      await prisma.user.deleteMany({ where: { email: { contains: `-${tag}@neoqlick.test` } } });
    }
    await close?.();
  });

  const user = (key: string) => prisma.user.findUniqueOrThrow({ where: { id: ids[key] } });

  it('fills the year (the later one), the first entry, gender and country (Swipe first)', async () => {
    expect(await user('a')).toMatchObject({
      birthYear: 1992,
      gender: 'MAN',
      country: 'ES',
    });
    expect((await user('a')).adultConfirmedAt?.toISOString()).toBe('2026-02-01T00:00:00.000Z');
  });

  it('takes the Cruising nickname as the username when it is free, and renames nobody', async () => {
    expect((await user('a')).username).toBe(`dune_${short}`);
    // A reserved word (member), a name another account holds: no username.
    expect((await user('b')).username).toBeNull();
    expect((await user('d')).username).toBeNull();
    // A chosen username stays, whatever the Cruising nickname is.
    expect((await user('c')).username).toBe(`chosen_${short}`);
    expect(
      (await prisma.cruisingProfile.findUniqueOrThrow({ where: { userId: ids.c } })).nickname,
    ).toBe(`other_${short}`);
    // The team's own account may keep a reserved word.
    expect((await user('f')).username).toBe('ad_min');
  });

  it('falls back to the video chat, then Cruising, for the country', async () => {
    expect(await user('e')).toMatchObject({ gender: 'NONBINARY', country: 'DE', birthYear: null });
    expect((await user('b')).country).toBeNull();
    expect((await user('c')).birthYear).toBe(1980);
  });

  it('fills the year Swipe lacks, nothing else, and skips a country that is not two letters', async () => {
    expect(await user('h')).toMatchObject({ birthYear: 1988, gender: 'MAN', country: null });
    const swipe = await prisma.swipeProfile.findUniqueOrThrow({ where: { userId: ids.h } });
    // Gender and country are not copied down: they would show to strangers.
    expect(swipe).toMatchObject({ birthYear: 1988, gender: null, country: null });
  });

  it('leaves alone an account that never entered an app', async () => {
    expect(await user('g')).toMatchObject({
      birthYear: null,
      adultConfirmedAt: null,
      gender: null,
      country: null,
      username: null,
    });
  });

  it('only gives usernames the apps accept', async () => {
    const rows = await prisma.user.findMany({
      where: { id: { in: Object.values(ids) }, username: { not: null } },
      select: { username: true },
    });
    for (const row of rows) expect(row.username).toMatch(/^[a-z0-9_]{3,20}$/);
  });
});

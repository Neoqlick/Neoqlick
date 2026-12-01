import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bootFlash, type FlashHarness } from './flash-harness.js';

const sql = readFileSync(
  join(
    import.meta.dirname,
    '../prisma/migrations/20261202130000_swipe_flash_reactions/migration.sql',
  ),
  'utf8',
);

const named = (statement: string) =>
  /^(CREATE (?:UNIQUE )?(?:TYPE|TABLE|INDEX)|ALTER TABLE) "([^"]+)"/
    .exec(statement)
    ?.slice(1)
    .join(' ');

const statements = () =>
  sql
    .replace(/^--.*$/gm, '')
    .split(';')
    .map((statement) => statement.replace(/\s+/g, ' ').trim())
    .filter(Boolean);

/** The migration of `swipe_flash_reactions`: one new type and one new table, nothing existing touched. */
describe('Flash: the migration of swipe_flash_reactions (e2e)', () => {
  let h: FlashHarness;

  beforeAll(async () => {
    h = await bootFlash();
  });

  afterAll(async () => {
    await h?.close();
  });

  it('creates one type, one table, one index and two foreign keys, and changes nothing else', () => {
    const all = statements();
    expect(all.map(named)).toEqual([
      'CREATE TYPE SwipeFlashReactionKind',
      'CREATE TABLE swipe_flash_reactions',
      'CREATE INDEX swipe_flash_reactions_user_id_idx',
      'ALTER TABLE swipe_flash_reactions',
      'ALTER TABLE swipe_flash_reactions',
    ]);
    // No statement writes a row or drops anything ("ON DELETE CASCADE" is a rule, not a DELETE).
    for (const statement of all) {
      expect(statement).not.toMatch(/^(UPDATE|INSERT|DELETE|DROP)\b|\bDROP\b|\bALTER TYPE\b/);
    }
  });

  it('has the six kinds and exactly the columns of the design, and no time', async () => {
    const kinds = await h.prisma.$queryRaw<{ enumlabel: string }[]>`
      SELECT e.enumlabel FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid
      WHERE t.typname = 'SwipeFlashReactionKind' ORDER BY e.enumsortorder`;
    expect(kinds.map((row) => row.enumlabel)).toEqual([
      'HEART',
      'FIRE',
      'EYES',
      'WOW',
      'LAUGH',
      'CLAP',
    ]);
    const rows = await h.prisma.$queryRaw<
      {
        column_name: string;
        udt_name: string;
        is_nullable: string;
        column_default: string | null;
      }[]
    >`SELECT column_name, udt_name, is_nullable, column_default
      FROM information_schema.columns WHERE table_name = 'swipe_flash_reactions' ORDER BY column_name`;
    expect(rows).toEqual([
      { column_name: 'flash_id', udt_name: 'uuid', is_nullable: 'NO', column_default: null },
      {
        column_name: 'kind',
        udt_name: 'SwipeFlashReactionKind',
        is_nullable: 'NO',
        column_default: null,
      },
      { column_name: 'user_id', udt_name: 'uuid', is_nullable: 'NO', column_default: null },
    ]);
  });

  it('has the key of one per person, the index by person, and both foreign keys cascade', async () => {
    const indexes = await h.prisma.$queryRaw<{ indexname: string; indexdef: string }[]>`
      SELECT indexname, indexdef FROM pg_indexes WHERE tablename = 'swipe_flash_reactions' ORDER BY indexname`;
    expect(indexes.map((index) => index.indexname)).toEqual([
      'swipe_flash_reactions_pkey',
      'swipe_flash_reactions_user_id_idx',
    ]);
    expect(indexes[0]?.indexdef).toContain('(flash_id, user_id)');
    expect(indexes[1]?.indexdef).toContain('(user_id)');
    const keys = await h.prisma.$queryRaw<{ ref: string; delete_rule: string }[]>`
      SELECT confrelid::regclass::text AS ref, confdeltype::text AS delete_rule
      FROM pg_constraint WHERE conrelid = 'swipe_flash_reactions'::regclass AND contype = 'f'
      ORDER BY 1`;
    expect(keys).toEqual([
      { ref: 'swipe_flashes', delete_rule: 'c' },
      { ref: 'users', delete_rule: 'c' },
    ]);
  });

  it('the previous API still inserts and deletes: it knows no such table, and its rows take the reactions with them', async () => {
    const owner = await h.member();
    const reactor = await h.member();
    const id = randomUUID();
    // The INSERT of the previous API: no reaction, no column of it.
    await h.prisma.$executeRaw`INSERT INTO swipe_flashes
      (id, ref, owner_id, storage_key, width, height, hash, view_mode, audience, status, expires_at)
      VALUES (${id}::uuid, ${`FM${id.slice(0, 8).toUpperCase()}`}, ${owner.id}::uuid, ${null}, 1, 1,
        'a5a5a5a5a5a5a5a5', 'WINDOW', 'DECK', 'LIVE', now() + interval '1 hour')`;
    await h.prisma.swipeFlashReaction.create({
      data: { flashId: id, userId: reactor.id, kind: 'FIRE' },
    });
    // Its DELETE of the Flash, and of an account: the reactions go with them.
    await h.prisma.$executeRaw`DELETE FROM swipe_flashes WHERE id = ${id}::uuid`;
    expect(await h.prisma.swipeFlashReaction.count({ where: { flashId: id } })).toBe(0);
    const other = await h.flash(owner);
    await h.prisma.swipeFlashReaction.create({
      data: { flashId: other.id, userId: reactor.id, kind: 'CLAP' },
    });
    await h.prisma.$executeRaw`DELETE FROM users WHERE id = ${reactor.id}::uuid`;
    expect(await h.prisma.swipeFlashReaction.count({ where: { flashId: other.id } })).toBe(0);
  });

  it('refuses a second reaction of the same person and a kind that is not one of the six', async () => {
    const owner = await h.member();
    const reactor = await h.member();
    const flash = await h.flash(owner);
    await h.prisma.swipeFlashReaction.create({
      data: { flashId: flash.id, userId: reactor.id, kind: 'WOW' },
    });
    await expect(
      h.prisma.swipeFlashReaction.create({
        data: { flashId: flash.id, userId: reactor.id, kind: 'LAUGH' },
      }),
    ).rejects.toMatchObject({ code: 'P2002' });
    await expect(
      h.prisma.$executeRaw`INSERT INTO swipe_flash_reactions (flash_id, user_id, kind)
        VALUES (${flash.id}::uuid, ${owner.id}::uuid, 'LOVE'::"SwipeFlashReactionKind")`,
    ).rejects.toBeTruthy();
  });
});

import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bootFlash, type FlashHarness } from './flash-harness.js';

const sql = readFileSync(
  join(import.meta.dirname, '../prisma/migrations/20261202120000_swipe_flash_views/migration.sql'),
  'utf8',
);

const named = (statement: string) =>
  /^(CREATE (?:UNIQUE )?(?:TABLE|INDEX)|ALTER TABLE) "([^"]+)"/.exec(statement)?.slice(1).join(' ');

const statements = () =>
  sql
    .replace(/^--.*$/gm, '')
    .split(';')
    .map((statement) => statement.replace(/\s+/g, ' ').trim())
    .filter(Boolean);

/** The migration of `swipe_flash_views`: one new table, nothing existing touched. */
describe('Flash: the migration of swipe_flash_views (e2e)', () => {
  let h: FlashHarness;

  beforeAll(async () => {
    h = await bootFlash();
  });

  afterAll(async () => {
    await h?.close();
  });

  it('creates one table, one unique index, one index and two foreign keys, and changes nothing else', () => {
    const all = statements();
    expect(all.map(named)).toEqual([
      'CREATE TABLE swipe_flash_views',
      'CREATE UNIQUE INDEX swipe_flash_views_token_hash_key',
      'CREATE INDEX swipe_flash_views_viewer_id_idx',
      'ALTER TABLE swipe_flash_views',
      'ALTER TABLE swipe_flash_views',
    ]);
    // No statement writes a row or drops anything ("ON DELETE CASCADE" is a rule, not a DELETE).
    for (const statement of all) {
      expect(statement).not.toMatch(/^(UPDATE|INSERT|DELETE|DROP)\b|\bDROP\b/);
    }
  });

  it('has exactly the columns of the design, and no time of creation', async () => {
    const rows = await h.prisma.$queryRaw<
      {
        column_name: string;
        data_type: string;
        is_nullable: string;
        column_default: string | null;
        len: number | null;
      }[]
    >`SELECT column_name, data_type, is_nullable, column_default, character_maximum_length AS len
      FROM information_schema.columns WHERE table_name = 'swipe_flash_views' ORDER BY column_name`;
    expect(rows).toEqual([
      // Added by the migration of A5 (swipe_flash_views_author_name).
      {
        column_name: 'author_name',
        data_type: 'character varying',
        is_nullable: 'YES',
        column_default: null,
        len: 30,
      },
      {
        column_name: 'flash_id',
        data_type: 'uuid',
        is_nullable: 'NO',
        column_default: null,
        len: null,
      },
      {
        column_name: 'listed',
        data_type: 'boolean',
        is_nullable: 'NO',
        column_default: 'false',
        len: null,
      },
      {
        column_name: 'reported_at',
        data_type: 'timestamp with time zone',
        is_nullable: 'YES',
        column_default: null,
        len: null,
      },
      {
        column_name: 'served_at',
        data_type: 'timestamp with time zone',
        is_nullable: 'YES',
        column_default: null,
        len: null,
      },
      {
        column_name: 'token_expires_at',
        data_type: 'timestamp with time zone',
        is_nullable: 'YES',
        column_default: null,
        len: null,
      },
      {
        column_name: 'token_hash',
        data_type: 'character varying',
        is_nullable: 'YES',
        column_default: null,
        len: 64,
      },
      {
        column_name: 'viewer_id',
        data_type: 'uuid',
        is_nullable: 'NO',
        column_default: null,
        len: null,
      },
      {
        column_name: 'viewer_name',
        data_type: 'character varying',
        is_nullable: 'YES',
        column_default: null,
        len: 30,
      },
    ]);
  });

  it('has the key, the unique token and the index by viewer, and both foreign keys cascade', async () => {
    const indexes = await h.prisma.$queryRaw<{ indexname: string; indexdef: string }[]>`
      SELECT indexname, indexdef FROM pg_indexes WHERE tablename = 'swipe_flash_views' ORDER BY indexname`;
    expect(indexes.map((index) => index.indexname)).toEqual([
      'swipe_flash_views_pkey',
      'swipe_flash_views_token_hash_key',
      'swipe_flash_views_viewer_id_idx',
    ]);
    expect(indexes[0]?.indexdef).toContain('(flash_id, viewer_id)');
    expect(indexes[1]?.indexdef).toContain('UNIQUE');
    expect(indexes[2]?.indexdef).toContain('(viewer_id)');
    const keys = await h.prisma.$queryRaw<{ ref: string; delete_rule: string }[]>`
      SELECT confrelid::regclass::text AS ref, confdeltype::text AS delete_rule
      FROM pg_constraint WHERE conrelid = 'swipe_flash_views'::regclass AND contype = 'f'
      ORDER BY 1`;
    expect(keys).toEqual([
      { ref: 'swipe_flashes', delete_rule: 'c' },
      { ref: 'users', delete_rule: 'c' },
    ]);
  });

  it('the previous API still inserts and deletes: it knows no such table, and its rows take the views with them', async () => {
    const owner = await h.member();
    const viewer = await h.member();
    const id = randomUUID();
    // The INSERT of the previous API: no view, no column of it.
    await h.prisma.$executeRaw`INSERT INTO swipe_flashes
      (id, ref, owner_id, storage_key, width, height, hash, view_mode, audience, status, expires_at)
      VALUES (${id}::uuid, ${`FM${id.slice(0, 8).toUpperCase()}`}, ${owner.id}::uuid, ${null}, 1, 1,
        'a5a5a5a5a5a5a5a5', 'WINDOW', 'DECK', 'LIVE', now() + interval '1 hour')`;
    await h.prisma.swipeFlashView.create({ data: { flashId: id, viewerId: viewer.id } });
    // Its DELETE of the Flash, and of an account: the views go with them.
    await h.prisma.$executeRaw`DELETE FROM swipe_flashes WHERE id = ${id}::uuid`;
    expect(await h.prisma.swipeFlashView.count({ where: { flashId: id } })).toBe(0);
    const other = await h.flash(owner);
    await h.prisma.swipeFlashView.create({ data: { flashId: other.id, viewerId: viewer.id } });
    await h.prisma.$executeRaw`DELETE FROM users WHERE id = ${viewer.id}::uuid`;
    expect(await h.prisma.swipeFlashView.count({ where: { flashId: other.id } })).toBe(0);
  });

  it('refuses a second view of the same person and a token that two rows share', async () => {
    const owner = await h.member();
    const a = await h.member();
    const b = await h.member();
    const flash = await h.flash(owner);
    await h.prisma.swipeFlashView.create({
      data: { flashId: flash.id, viewerId: a.id, tokenHash: 'a'.repeat(64) },
    });
    await expect(
      h.prisma.swipeFlashView.create({ data: { flashId: flash.id, viewerId: a.id } }),
    ).rejects.toMatchObject({ code: 'P2002' });
    await expect(
      h.prisma.swipeFlashView.create({
        data: { flashId: flash.id, viewerId: b.id, tokenHash: 'a'.repeat(64) },
      }),
    ).rejects.toMatchObject({ code: 'P2002' });
    // Many rows with no token are fine: a unique index lets NULLs repeat.
    await h.prisma.swipeFlashView.create({ data: { flashId: flash.id, viewerId: b.id } });
  });
});

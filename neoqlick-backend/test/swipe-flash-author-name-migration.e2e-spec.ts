import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bootFlash, type FlashHarness } from './flash-harness.js';

const sql = readFileSync(
  join(
    import.meta.dirname,
    '../prisma/migrations/20261202140000_swipe_flash_views_author_name/migration.sql',
  ),
  'utf8',
);

const statements = () =>
  sql
    .replace(/^--.*$/gm, '')
    .split(';')
    .map((statement) => statement.replace(/\s+/g, ' ').trim())
    .filter(Boolean);

/** The migration of `swipe_flash_views.author_name`: one nullable column, nothing else. */
describe('Flash: the migration of swipe_flash_views.author_name (e2e)', () => {
  let h: FlashHarness;

  beforeAll(async () => {
    h = await bootFlash();
  });

  afterAll(async () => {
    await h?.close();
  });

  it('adds one nullable column and touches nothing else', () => {
    expect(statements()).toEqual([
      'ALTER TABLE "swipe_flash_views" ADD COLUMN "author_name" VARCHAR(30)',
    ]);
  });

  it('is a varchar(30) with no default, and it takes a name of 30 characters but not 31', async () => {
    const [column] = await h.prisma.$queryRaw<
      { is_nullable: string; column_default: string | null; len: number }[]
    >`SELECT is_nullable, column_default, character_maximum_length AS len
      FROM information_schema.columns
      WHERE table_name = 'swipe_flash_views' AND column_name = 'author_name'`;
    expect(column).toEqual({ is_nullable: 'YES', column_default: null, len: 30 });
    const owner = await h.member();
    const viewer = await h.member();
    const flash = await h.flash(owner);
    await h.prisma.swipeFlashView.create({
      data: { flashId: flash.id, viewerId: viewer.id, authorName: 'a'.repeat(30) },
    });
    await expect(
      h.prisma.swipeFlashView.update({
        where: { flashId_viewerId: { flashId: flash.id, viewerId: viewer.id } },
        data: { authorName: 'a'.repeat(31) },
      }),
    ).rejects.toBeTruthy();
  });

  it('the previous API still inserts a view without it, and the row is null', async () => {
    const owner = await h.member();
    const viewer = await h.member();
    const id = randomUUID();
    await h.prisma.$executeRaw`INSERT INTO swipe_flashes
      (id, ref, owner_id, storage_key, width, height, hash, view_mode, audience, status, expires_at)
      VALUES (${id}::uuid, ${`FN${id.slice(0, 8).toUpperCase()}`}, ${owner.id}::uuid, ${null}, 1, 1,
        'a5a5a5a5a5a5a5a5', 'WINDOW', 'DECK', 'LIVE', now() + interval '1 hour')`;
    await h.prisma.$executeRaw`INSERT INTO swipe_flash_views (flash_id, viewer_id, listed)
      VALUES (${id}::uuid, ${viewer.id}::uuid, false)`;
    expect((await h.viewRow(id, viewer.id))?.authorName).toBeNull();
    await h.prisma.$executeRaw`DELETE FROM swipe_flashes WHERE id = ${id}::uuid`;
  });
});

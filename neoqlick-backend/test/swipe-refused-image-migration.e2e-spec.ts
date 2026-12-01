import { BadRequestException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newRef } from '../src/modules/swipe/swipe.service.js';
import { bootHidden, imagePool, jpeg, type Hidden, type Image } from './hidden-harness.js';

const sql = readFileSync(
  join(
    import.meta.dirname,
    '../prisma/migrations/20261202110000_swipe_photos_deleted_live/migration.sql',
  ),
  'utf8',
);

/** The migration of the one rule of the refused image: it adds a column and changes no row. */
describe('Swipe: the migration of deleted_live (e2e)', () => {
  let h: Hidden;
  let pool: Image[] = [];

  beforeAll(async () => {
    h = await bootHidden();
    pool = await imagePool(2);
  });

  afterAll(async () => {
    await h.close();
  });

  it('adds one column and two indexes, and nothing else: no UPDATE, no INSERT, no DELETE', () => {
    const statements = sql
      .replace(/^--.*$/gm, '')
      .split(';')
      .map((statement) => statement.trim())
      .filter(Boolean);
    expect(statements).toEqual([
      'ALTER TABLE "swipe_photos" ADD COLUMN "deleted_live" BOOLEAN NOT NULL DEFAULT false',
      'CREATE INDEX "swipe_reports_photo_id_idx" ON "swipe_reports"("photo_id")',
      'CREATE INDEX "swipe_takedowns_photo_id_idx" ON "swipe_takedowns"("photo_id")',
    ]);
  });

  it('the indexes by photo exist', async () => {
    const rows = await h.prisma.$queryRaw<{ indexname: string }[]>`SELECT indexname FROM pg_indexes
      WHERE indexname IN ('swipe_reports_photo_id_idx', 'swipe_takedowns_photo_id_idx')
      ORDER BY indexname`;
    expect(rows.map((row) => row.indexname)).toEqual([
      'swipe_reports_photo_id_idx',
      'swipe_takedowns_photo_id_idx',
    ]);
  });

  it('is a boolean, NOT NULL, false by default', async () => {
    const rows = await h.prisma.$queryRaw<
      { data_type: string; is_nullable: string; column_default: string }[]
    >`SELECT data_type, is_nullable, column_default FROM information_schema.columns
      WHERE table_name = 'swipe_photos' AND column_name = 'deleted_live'`;
    expect(rows).toEqual([{ data_type: 'boolean', is_nullable: 'NO', column_default: 'false' }]);
  });

  it('the previous API still inserts: its INSERT knows no such column, and the row is false', async () => {
    const owner = await h.uploader('mg');
    const id = randomUUID();
    await h.prisma.$executeRaw`INSERT INTO swipe_photos
      (id, ref, owner_id, storage_key, width, height, hash, status, deleted_at, hidden_by_team)
      VALUES (${id}::uuid, ${newRef()}, ${owner.id}::uuid, ${`e2e-hidden/${id}`}, 1, 1,
        ${pool[0]!.hash}, 'HIDDEN', now(), false)`;
    const row = await h.prisma.swipePhoto.findUniqueOrThrow({ where: { id } });
    expect(row.deletedLive).toBe(false);
  });

  it('old rows keep refusing: a kept photo of the previous API, with a case that never hid open', async () => {
    const owner = await h.uploader('mg2');
    const reporter = await h.member('mg2r');
    const id = randomUUID();
    await h.prisma.$executeRaw`INSERT INTO swipe_photos
      (id, ref, owner_id, storage_key, width, height, hash, status, deleted_at)
      VALUES (${id}::uuid, ${newRef()}, ${owner.id}::uuid, ${`e2e-hidden/${id}`}, 1, 1,
        ${pool[1]!.hash}, 'HIDDEN', now())`;
    await h.prisma.swipeReport.create({
      data: { reporterId: reporter.id, reportedId: owner.id, photoId: id, reason: 'SPAM' },
    });
    await expect(
      h.swipe.uploadPhoto(owner.id, await jpeg(pool[1]!.seed), new Date()),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});

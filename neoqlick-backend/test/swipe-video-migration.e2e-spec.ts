import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { bootFlash, type FlashHarness } from './flash-harness.js';

const failure = async (work: Promise<unknown>) => {
  try {
    await work;
  } catch (error) {
    return String((error as Error).message);
  }
  return 'accepted';
};

/**
 * The two migrations of the videos: what the version that is still running can do with the new
 * tables (it knows none of the new columns), and what the database itself refuses.
 */
describe('Swipe videos: what the migrations leave in the database (e2e)', () => {
  let h: FlashHarness;

  beforeAll(async () => {
    h = await bootFlash();
  });
  afterEach(async () => {
    await h.clean();
    await h.prisma.swipePhoto.deleteMany({
      where: { owner: { email: { endsWith: `${h.tag}@neoqlick.test` } } },
    });
  });
  afterAll(async () => {
    await h?.close();
  });

  /** A photo row the way the previous version writes it: no column that is new. */
  const oldPhoto = (ownerId: string, key: string | null, status = 'LIVE') =>
    h.prisma.$executeRaw`
      INSERT INTO swipe_photos (id, ref, owner_id, storage_key, width, height, hash, status)
      VALUES (${randomUUID()}::uuid, ${`OLD${randomUUID().slice(0, 8)}`}, ${ownerId}::uuid, ${key},
        600, 800, '0000000000000000', ${status}::"SwipePhotoStatus")`;

  it('lets the version that is running write photos and Flashes with no new column, with the defaults', async () => {
    const owner = await h.member();
    await oldPhoto(owner.id, `old-${randomUUID()}`);
    const photo = await h.prisma.swipePhoto.findFirstOrThrow({ where: { ownerId: owner.id } });
    expect(photo).toMatchObject({
      kind: 'PHOTO',
      posterKey: null,
      durationSeconds: null,
      hasAudio: false,
      failure: null,
      sizeBytes: null,
      attempts: 0,
    });
    const flash = await h.flash(owner);
    expect(await h.reload(flash.id)).toMatchObject({ kind: 'PHOTO', posterKey: null, attempts: 0 });
    const held = await h.prisma.$queryRaw<{ media_kind: string; poster_key: string | null }[]>`
      SELECT column_default AS media_kind, NULL AS poster_key FROM information_schema.columns
      WHERE table_name = 'swipe_held_cases' AND column_name = 'media_kind'`;
    expect(held[0]?.media_kind).toContain('PHOTO');
  });

  it('has the new status values, one migration before the check that uses them', async () => {
    const photo = await h.prisma.$queryRaw<{ v: string }[]>`
      SELECT unnest(enum_range(NULL::"SwipePhotoStatus"))::text AS v`;
    const flash = await h.prisma.$queryRaw<{ v: string }[]>`
      SELECT unnest(enum_range(NULL::"SwipeFlashStatus"))::text AS v`;
    expect(photo.map((row) => row.v)).toEqual(
      expect.arrayContaining(['PENDING', 'LIVE', 'REJECTED', 'HIDDEN', 'PROCESSING', 'FAILED']),
    );
    expect(flash.map((row) => row.v)).toEqual(
      expect.arrayContaining([
        'LIVE',
        'EXPIRED',
        'HIDDEN',
        'REMOVED',
        'HELD',
        'PROCESSING',
        'FAILED',
      ]),
    );
    const applied = await h.prisma.$queryRaw<{ migration_name: string }[]>`
      SELECT migration_name FROM _prisma_migrations
      WHERE migration_name LIKE '%swipe_video_%' ORDER BY migration_name`;
    expect(applied.map((row) => row.migration_name.replace(/^\d+_/, ''))).toEqual([
      'swipe_video_columns',
      'swipe_video_checks',
    ]);
  });

  it('refuses a photo without a file, unless it is a video that waits or failed', async () => {
    const owner = await h.member();
    for (const status of ['LIVE', 'PENDING', 'HIDDEN', 'REJECTED']) {
      expect([status, await failure(oldPhoto(owner.id, null, status))]).toEqual([
        status,
        expect.stringContaining('swipe_photos_storage_key_check'),
      ]);
    }
    for (const status of ['PROCESSING', 'FAILED']) {
      expect([status, await failure(oldPhoto(owner.id, null, status))]).toEqual([
        status,
        'accepted',
      ]);
    }
    // A photo that has its file cannot lose it by an update that leaves it live.
    await oldPhoto(owner.id, `old-${randomUUID()}`);
    const photo = await h.prisma.swipePhoto.findFirstOrThrow({
      where: { ownerId: owner.id, status: 'LIVE' },
    });
    expect(
      await failure(
        h.prisma
          .$executeRaw`UPDATE swipe_photos SET storage_key = NULL WHERE id = ${photo.id}::uuid`,
      ),
    ).toContain('swipe_photos_storage_key_check');
  });

  it('keeps a cover to one row, a reason to 20 characters and the count of tries a small number', async () => {
    const owner = await h.member();
    const key = `cover-${randomUUID()}`;
    await h.prisma.swipePhoto.create({
      data: {
        ref: `VM${randomUUID().slice(0, 8)}`,
        ownerId: owner.id,
        storageKey: `a-${randomUUID()}`,
        posterKey: key,
        width: 1,
        height: 1,
        hash: '0'.repeat(16),
        kind: 'VIDEO',
      },
    });
    expect(
      await failure(
        h.prisma.swipePhoto.create({
          data: {
            ref: `VN${randomUUID().slice(0, 8)}`,
            ownerId: owner.id,
            storageKey: `b-${randomUUID()}`,
            posterKey: key,
            width: 1,
            height: 1,
            hash: '0'.repeat(16),
            kind: 'VIDEO',
          },
        }),
      ),
    ).toContain('poster_key');
    expect(
      await failure(
        h.prisma.swipePhoto.create({
          data: {
            ref: `VO${randomUUID().slice(0, 8)}`,
            ownerId: owner.id,
            status: 'FAILED',
            width: 1,
            height: 1,
            hash: '0'.repeat(16),
            kind: 'VIDEO',
            failure: 'x'.repeat(21),
          },
        }),
      ),
    ).toMatch(/too long|22001|length/i);
    expect(
      await failure(
        h.prisma.swipePhoto.create({
          data: {
            ref: `VP${randomUUID().slice(0, 8)}`,
            ownerId: owner.id,
            status: 'FAILED',
            width: 1,
            height: 1,
            hash: '0'.repeat(16),
            kind: 'VIDEO',
            failure: 'unreadable',
            attempts: 40_000,
          },
        }),
      ),
    ).not.toBe('accepted');
  });

  it('lets a Flash video wait with no file and keeps what the author wrote until it is settled', async () => {
    const owner = await h.member();
    const sticker = {
      id: '11111111-1111-4111-8111-111111111111',
      type: 'POLL',
      prompt: 'p',
      options: ['a', 'b'],
      x: 0.5,
      y: 0.5,
      scale: 1,
      rotation: 0,
    };
    const waiting = await h.flash(owner, {
      status: 'PROCESSING',
      kind: 'VIDEO',
      file: false,
      stickers: [sticker],
      altText: 'a video',
      durationSeconds: 12,
    });
    const row = await h.reload(waiting.id);
    expect([row?.status, row?.storageKey, row?.altText]).toEqual(['PROCESSING', null, 'a video']);
    expect(row?.stickers).not.toBeNull();
  });

  it('has the index that counts profile videos', async () => {
    const found = await h.prisma.$queryRaw<{ indexdef: string }[]>`
      SELECT indexdef FROM pg_indexes WHERE indexname = 'swipe_photos_kind_status_idx'`;
    expect(found[0]?.indexdef).toContain('(kind, status)');
  });
});

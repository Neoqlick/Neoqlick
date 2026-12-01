import { BadRequestException } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SwipeFlashService } from '../src/modules/swipe/swipe-flash.service.js';
import { FlashStorage } from '../src/modules/swipe/swipe.storage.js';
import {
  bootHidden,
  imagePool,
  jpeg,
  type Hidden,
  type Image,
  type Person,
} from './hidden-harness.js';

type Path = 'photo' | 'flash';
const PATHS: Path[] = ['photo', 'flash'];

/** What an attempt ends with: the one 400 of a refused image, or its success. */
async function status(attempt: PromiseLike<unknown>): Promise<'ok' | 'refused' | number> {
  try {
    const res = (await attempt) as { status?: number } | undefined;
    return typeof res?.status === 'number' ? res.status : 'ok';
  } catch (error) {
    if (error instanceof BadRequestException) return 'refused';
    throw error;
  }
}

/**
 * The races of the one rule of the refused image, with real transactions. Each one holds the
 * owner's profile row the way a request in flight would (a barrier on the lock, read from
 * `pg_stat_activity`), starts the requests one by one, waits until each of them waits for it and
 * lets them go: no clock decides anything. They queue for the lock in the order they were started,
 * so every test runs both orders. The image is judged under the lock, after what was ahead of it.
 */
describe('Swipe: the refused image under the locks (e2e)', () => {
  let h: Hidden;
  let flashes: SwipeFlashService;
  let flashStorage: FlashStorage;
  let pool: Image[] = [];
  let taken = 0;
  let A!: Image;
  const before = { swipe: new Set<string>(), flash: new Set<string>() };

  beforeAll(async () => {
    h = await bootHidden();
    flashes = h.app.get(SwipeFlashService);
    flashStorage = h.app.get(FlashStorage);
    pool = await imagePool(12);
    before.swipe = new Set((await h.storage.list()).map((file) => file.key));
    before.flash = new Set((await flashStorage.list()).map((file) => file.key));
  });

  afterAll(async () => {
    for (const file of await h.storage.list()) {
      if (!before.swipe.has(file.key)) await h.storage.remove(file.key);
    }
    for (const file of await flashStorage.list()) {
      if (!before.flash.has(file.key)) await flashStorage.remove(file.key);
    }
    await h.close();
  });

  const image = () => {
    A = pool[taken]!;
    taken += 1;
  };

  const uploadAs = async (path: Path, who: Person) =>
    path === 'photo'
      ? h.swipe.uploadPhoto(who.id, await jpeg(A.seed), new Date())
      : flashes.publish(who.id, await jpeg(A.seed), {
          consent: 'true',
          ackScreenshots: 'true',
          viewMode: 'WINDOW',
          audience: 'DECK',
        });

  /** A transaction that holds the owner's profile row until `release()`. */
  async function holdProfile(ownerId: string) {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let held!: () => void;
    const ready = new Promise<void>((resolve) => (held = resolve));
    const finished = h.prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT 1 FROM swipe_profiles WHERE user_id = ${ownerId}::uuid FOR UPDATE`;
        held();
        await gate;
      },
      { timeout: 60_000, maxWait: 60_000 },
    );
    await ready;
    return { release, finished };
  }

  /** Starts the attempts one after the other under the held lock, then lets them go, in that order. */
  async function raceUnder(owner: Person, attempts: Array<() => PromiseLike<unknown>>) {
    const held = await holdProfile(owner.id);
    const running: Array<Promise<'ok' | 'refused' | number>> = [];
    for (const [index, attempt] of attempts.entries()) {
      running.push(status(attempt()));
      await h.waiting(index + 1);
    }
    held.release();
    await held.finished;
    return Promise.all(running);
  }

  const photosOf = (ownerId: string) =>
    h.prisma.swipePhoto.findMany({ where: { ownerId }, orderBy: { createdAt: 'asc' } });

  /** A photo with a SPAM case open (it never hid), its owner and somebody who will report it as STOLEN. */
  async function spamCase() {
    image();
    const reporter = await h.member('rs');
    const thief = await h.member('rst');
    const mine = await h.uploader('rsu');
    const photo = await h.mk(mine.id, { hash: A.hash });
    await h.report(reporter, photo.id, 'SPAM').expect(204);
    return { thief, mine, photo };
  }

  for (const path of PATHS) {
    describe(`a report of NON_CONSENSUAL against an upload of the same image (${path})`, () => {
      it('report first: the upload waits, reads the open case under the lock and is refused', async () => {
        image();
        const reporter = await h.member('rr');
        const mine = await h.uploader('rru');
        const photo = await h.mk(mine.id, { hash: A.hash });
        const filesBefore = (await h.storage.list()).length + (await flashStorage.list()).length;
        const [report, upload] = await raceUnder(mine, [
          () => h.report(reporter, photo.id, 'NON_CONSENSUAL'),
          () => uploadAs(path, mine),
        ]);
        expect([report, upload]).toEqual([204, 'refused']);
        expect(await h.look(photo.id)).toMatchObject({ status: 'HIDDEN' });
        expect(await photosOf(mine.id)).toHaveLength(1);
        expect(await h.prisma.swipeFlash.count({ where: { ownerId: mine.id } })).toBe(0);
        // A refused image leaves no file behind.
        expect((await h.storage.list()).length + (await flashStorage.list()).length).toBe(
          filesBefore,
        );
      });

      it('upload first: it is accepted, and the report that follows hides the group it found', async () => {
        image();
        const reporter = await h.member('ru');
        const mine = await h.uploader('ruu');
        const photo = await h.mk(mine.id, { hash: A.hash });
        const [upload, report] = await raceUnder(mine, [
          () => uploadAs(path, mine),
          () => h.report(reporter, photo.id, 'NON_CONSENSUAL'),
        ]);
        expect([upload, report]).toEqual(['ok', 204]);
        const rows = await photosOf(mine.id);
        // Every photo of the group is hidden by the case, the new one included; a Flash was made.
        expect(rows.map((row) => row.status)).toEqual(
          path === 'photo' ? ['HIDDEN', 'HIDDEN'] : ['HIDDEN'],
        );
        expect(await h.prisma.swipeFlash.count({ where: { ownerId: mine.id } })).toBe(
          path === 'flash' ? 1 : 0,
        );
      });
    });
  }

  describe('a STOLEN report against the delete of a photo that has a case that never hid', () => {
    it('report first: it was hidden when the delete read it under the lock, so it keeps refusing', async () => {
      const { thief, mine, photo } = await spamCase();
      const [report, deleted] = await raceUnder(mine, [
        () => h.report(thief, photo.id, 'STOLEN'),
        () => h.ownerDelete(mine, photo.id),
      ]);
      expect([report, deleted]).toEqual([204, 204]);
      expect(
        await h.prisma.swipePhoto.findUniqueOrThrow({ where: { id: photo.id } }),
      ).toMatchObject({ status: 'HIDDEN', deletedLive: false });
      for (const path of PATHS) expect(await status(uploadAs(path, mine))).toBe('refused');
    });

    it('delete first: it was LIVE when it was deleted, the late report finds nothing to report and the image is accepted', async () => {
      const { thief, mine, photo } = await spamCase();
      const [deleted, report] = await raceUnder(mine, [
        () => h.ownerDelete(mine, photo.id),
        () => h.report(thief, photo.id, 'STOLEN'),
      ]);
      // A kept photo cannot be reported: the late report finds nothing.
      expect([deleted, report]).toEqual([204, 404]);
      expect(
        await h.prisma.swipePhoto.findUniqueOrThrow({ where: { id: photo.id } }),
      ).toMatchObject({ status: 'HIDDEN', deletedLive: true });
      expect(
        await h.prisma.swipeReport.count({ where: { photoId: photo.id, reason: 'STOLEN' } }),
      ).toBe(0);
      for (const path of PATHS) expect(await status(uploadAs(path, mine))).toBe('ok');
    });
  });
});

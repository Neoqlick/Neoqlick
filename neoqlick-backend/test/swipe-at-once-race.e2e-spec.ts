import { ForbiddenException, HttpException } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  bootHidden,
  imagePool,
  jpeg,
  type Hidden,
  type Image,
  type Person,
} from './hidden-harness.js';

const HOUR = 60 * 60 * 1000;

/** What an attempt ends with: its HTTP status, or the status of the exception it threw. */
async function status(attempt: PromiseLike<unknown>): Promise<number> {
  try {
    const result = (await attempt) as { status?: number } | undefined;
    return typeof result?.status === 'number' ? result.status : 200;
  } catch (error) {
    if (error instanceof ForbiddenException) return 403;
    if (error instanceof HttpException) return error.getStatus();
    throw error;
  }
}

/**
 * The races of "published at once", with real transactions and a barrier on the lock (read from
 * `pg_stat_activity`), no clock: a transaction holds the owner's profile row the way a request in
 * flight would, the requests are started one by one and each is waited for until it waits for the
 * lock, and then the lock goes. They queue in the order they were started, so each test runs both
 * orders. The order of the locks is the one of 6.2: the pair, the accounts, the owner's profile, the
 * photo.
 */
describe('Swipe: photos published at once, races (e2e)', () => {
  let h: Hidden;
  let pool: Image[] = [];
  let taken = 0;
  const image = (): Image => pool[taken++]!;

  beforeAll(async () => {
    h = await bootHidden();
    pool = await imagePool(40);
  });

  afterAll(async () => {
    await h.close();
  });

  /** A transaction that holds the owner's profile row until `release()`. */
  async function hold(ownerId: string) {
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

  /** Starts the attempts one after the other under the held lock, then lets it go. */
  async function raceUnder(
    owner: Person,
    attempts: Array<() => PromiseLike<unknown>>,
  ): Promise<number[]> {
    const held = await hold(owner.id);
    const running: Array<Promise<number>> = [];
    for (const [index, attempt] of attempts.entries()) {
      running.push(status(attempt()));
      await h.waiting(index + 1);
    }
    held.release();
    await held.finished;
    return Promise.all(running);
  }

  const files = async () => (await h.storage.list()).length;
  const upload = async (who: Person, one: Image, now = new Date()) =>
    h.swipe.uploadPhoto(who.id, await jpeg(one.seed), now);
  const counter = async (ownerId: string) =>
    (await h.prisma.swipeProfile.findUniqueOrThrow({ where: { userId: ownerId } })).uploadsToday;

  describe('an upload against a MINOR report about the person', () => {
    for (const reportFirst of [false, true]) {
      it(`${reportFirst ? 'report' : 'upload'} first: either the photo exists and is reportable, or 403 with nothing left`, async () => {
        const owner = await h.member('mu');
        const reporter = await h.member('mur');
        const known = await h.mk(owner.id, { hash: image().hash });
        const before = await files();
        const upl = () => upload(owner, image());
        const report = () => h.report(reporter, known.id, 'MINOR').then((res) => res);
        const [a, b] = await raceUnder(owner, reportFirst ? [report, upl] : [upl, report]);
        const [reportStatus, uploadStatus] = reportFirst ? [a, b] : [b, a];
        expect(reportStatus).toBe(204);
        // The report is open and the photo it was about is hidden, whatever the order.
        expect((await h.look(known.id))?.status).toBe('HIDDEN');
        const photos = await h.prisma.swipePhoto.count({ where: { ownerId: owner.id } });
        // Report first: the upload is refused and leaves nothing; upload first: it exists.
        expect([uploadStatus, photos, (await files()) - before]).toEqual(
          reportFirst ? [403, 1, 0] : [200, 2, 1],
        );
      });
    }
  });

  describe('the job that settles an old PENDING photo against a report', () => {
    for (const reportFirst of [false, true]) {
      it(`${reportFirst ? 'report' : 'job'} first: a MINOR report always ends with the photo HIDDEN and its case open`, async () => {
        const owner = await h.member('jr');
        const reporter = await h.member('jrr');
        const photo = await h.mk(owner.id, { status: 'PENDING', hash: image().hash });
        const job = () => h.swipe.settlePendingPhotos();
        const report = () => h.report(reporter, photo.id, 'MINOR').then((res) => res);
        const [a, b] = await raceUnder(owner, reportFirst ? [report, job] : [job, report]);
        expect(reportFirst ? a : b).toBe(204);
        expect(await h.look(photo.id)).toMatchObject({ status: 'HIDDEN', hiddenByTeam: false });
        expect(
          await h.prisma.swipeReport.count({ where: { photoId: photo.id, status: 'OPEN' } }),
        ).toBe(1);
      });
    }
  });

  describe('the job against a decision on an old PENDING photo', () => {
    for (const rejectFirst of [false, true]) {
      it(`${rejectFirst ? 'reject' : 'job'} first: REJECTED with its file gone, and the owner is told once`, async () => {
        const owner = await h.member('jd');
        const photo = await h.mk(owner.id, { status: 'PENDING', hash: image().hash });
        h.sent.length = 0;
        const job = () => h.swipe.settlePendingPhotos();
        const reject = () =>
          h.adm(`photos/${photo.id}/reject`, { reason: 'Decided' }).then((res) => res);
        const [a, b] = await raceUnder(owner, rejectFirst ? [reject, job] : [job, reject]);
        expect(rejectFirst ? a : b).toBe(204);
        expect(await h.look(photo.id)).toMatchObject({ status: 'REJECTED', file: false });
        await vi.waitFor(() => {
          const told = h.sent.filter((mail) => mail.to === owner.email);
          expect(told).toHaveLength(1);
          expect(told[0]?.text).toContain('Decided');
        });
      });
    }
  });

  describe('two uploads for the tenth place of the day', () => {
    it('one is accepted and one is a 429, in the order they queued, with one file and the counter at 10', async () => {
      for (const label of ['t1', 't2']) {
        const owner = await h.member(label);
        const now = new Date();
        await h.prisma.swipeProfile.update({
          where: { userId: owner.id },
          data: { uploadsToday: 9, uploadsSince: new Date(now.getTime() - HOUR) },
        });
        const before = await files();
        const first = image();
        const second = image();
        const results = await raceUnder(owner, [
          () => upload(owner, first, now),
          () => upload(owner, second, now),
        ]);
        expect(results).toEqual([200, 429]);
        expect(await counter(owner.id)).toBe(10);
        expect(await h.prisma.swipePhoto.count({ where: { ownerId: owner.id } })).toBe(1);
        // The refused one removed the file it had written.
        expect(await files()).toBe(before + 1);
      }
    });
  });

  describe('a delete and an upload again', () => {
    for (const deleteFirst of [false, true]) {
      it(`${deleteFirst ? 'delete' : 'upload'} first: the upload counts, the delete gives nothing back`, async () => {
        const owner = await h.member('dl');
        const now = new Date();
        await h.prisma.swipeProfile.update({
          where: { userId: owner.id },
          data: { uploadsToday: 9, uploadsSince: new Date(now.getTime() - HOUR) },
        });
        const existing = await h.mk(owner.id, { hash: image().hash });
        const del = () => h.swipe.deletePhoto(owner.id, existing.id).then(() => ({ status: 204 }));
        const upl = () => upload(owner, image(), now);
        const results = await raceUnder(owner, deleteFirst ? [del, upl] : [upl, del]);
        expect(results.toSorted()).toEqual([200, 204]);
        expect(await counter(owner.id)).toBe(10);
        // The day is spent: deleting the photo gave the place back to nobody.
        await expect(upload(owner, image(), now)).rejects.toMatchObject({ status: 429 });
        expect(await counter(owner.id)).toBe(10);
      });
    }
  });
});

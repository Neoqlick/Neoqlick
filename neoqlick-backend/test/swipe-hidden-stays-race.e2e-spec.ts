import { ForbiddenException, NotFoundException } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  bootHidden,
  imagePool,
  jpeg,
  type Hidden,
  type Image,
  type Person,
} from './hidden-harness.js';

/** What an attempt ends with: its HTTP status, or the status of the exception it threw. */
async function status(attempt: PromiseLike<unknown>): Promise<number> {
  try {
    const result = (await attempt) as { status?: number } | undefined;
    return typeof result?.status === 'number' ? result.status : 200;
  } catch (error) {
    if (error instanceof ForbiddenException) return 403;
    if (error instanceof NotFoundException) return 404;
    if (typeof (error as { status?: unknown }).status === 'number') {
      return (error as { status: number }).status;
    }
    throw error;
  }
}

const go = (req: request.Test) => req.then((res) => res);

/**
 * The races of "what is hidden stays hidden", with real transactions. Each one holds a lock the way
 * a request in flight would (a barrier on the lock, read from `pg_stat_activity`), starts the
 * requests one by one, waits until every one of them waits for it, and lets them go: no clock decides
 * anything. The requests queue for the lock in the order they were started, so each test runs both
 * orders. The lock is held on the owner's profile and, in the second pass, on the photo's own row:
 * the order is the pair, the accounts, the profile, the photo (architecture 6.2).
 */
describe('Swipe: what is hidden stays hidden, races (e2e)', () => {
  let h: Hidden;
  let pool: Image[] = [];

  beforeAll(async () => {
    h = await bootHidden();
    pool = await imagePool(4);
  });

  afterAll(async () => {
    await h.close();
  });

  /** A transaction that holds a row lock until `release()`. */
  async function hold(kind: 'profile' | 'photo', ownerId: string, photoId: string) {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let held!: () => void;
    const ready = new Promise<void>((resolve) => (held = resolve));
    const finished = h.prisma.$transaction(
      async (tx) => {
        if (kind === 'profile') {
          await tx.$queryRaw`SELECT 1 FROM swipe_profiles WHERE user_id = ${ownerId}::uuid FOR UPDATE`;
        } else {
          await tx.$queryRaw`SELECT 1 FROM swipe_photos WHERE id = ${photoId}::uuid FOR UPDATE`;
        }
        held();
        await gate;
      },
      { timeout: 60_000, maxWait: 60_000 },
    );
    await ready;
    return { release, finished };
  }

  /** A deletion of an account in flight: its row is locked until `release()`. */
  async function deleting(userId: string) {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let held!: () => void;
    const ready = new Promise<void>((resolve) => (held = resolve));
    const finished = h.prisma.$transaction(
      async (tx) => {
        await tx.user.delete({ where: { id: userId } });
        held();
        await gate;
      },
      { timeout: 60_000, maxWait: 60_000 },
    );
    await ready;
    return { release, finished };
  }

  /**
   * Starts the attempts one after the other under a held lock, each waiting for it before the next
   * starts, then releases it. Returns their statuses in the order they started.
   */
  async function raceUnder(
    kind: 'profile' | 'photo',
    owner: Person,
    photoId: string,
    attempts: Array<() => PromiseLike<unknown>>,
  ): Promise<number[]> {
    const held = await hold(kind, owner.id, photoId);
    const running: Array<Promise<number>> = [];
    for (const [index, attempt] of attempts.entries()) {
      running.push(status(attempt()));
      await h.waiting(index + 1);
    }
    held.release();
    await held.finished;
    return Promise.all(running);
  }

  const KINDS = ['profile', 'photo'] as const;

  describe('a report against a restore', () => {
    for (const kind of KINDS) {
      for (const reportFirst of [false, true]) {
        it(`${kind} lock, ${reportFirst ? 'report' : 'dismiss'} first: never LIVE with an open case`, async () => {
          const { owner, reporter } = await h.people('ra');
          const second = await h.member('ra2');
          const photo = await h.build('HIDDEN_CASE', owner, reporter);
          const first = await h.openCase(photo.id);
          const dismiss = () => go(h.adm(`reports/${first.id}/dismiss`));
          const report = () => go(h.report(second, photo.id, 'MINOR'));
          const [a, b] = await raceUnder(
            kind,
            owner,
            photo.id,
            reportFirst ? [report, dismiss] : [dismiss, report],
          );
          expect([a, b]).toEqual([204, 204]);
          // The new report is open and the photo is hidden by it, whatever the order.
          expect(
            await h.prisma.swipeReport.count({ where: { photoId: photo.id, status: 'OPEN' } }),
          ).toBe(1);
          expect((await h.look(photo.id))?.status).toBe('HIDDEN');
        });
      }
    }
  });

  describe('two restores', () => {
    for (const kind of KINDS) {
      it(`${kind} lock: both cases closed at once, the photo comes back once and is never stuck`, async () => {
        const { owner, reporter } = await h.people('rt');
        const second = await h.member('rt2');
        const photo = await h.build('HIDDEN_CASE', owner, reporter);
        const one = await h.openCase(photo.id);
        await h.report(second, photo.id, 'NON_CONSENSUAL').expect(204);
        const other = await h.prisma.swipeReport.findFirstOrThrow({
          where: { photoId: photo.id, id: { not: one.id } },
        });
        const statuses = await raceUnder(kind, owner, photo.id, [
          () => go(h.adm(`reports/${one.id}/dismiss`)),
          () => go(h.adm(`reports/${other.id}/dismiss`)),
        ]);
        expect(statuses).toEqual([204, 204]);
        expect((await h.look(photo.id))?.status).toBe('LIVE');
        expect(
          await h.prisma.swipeReport.count({ where: { photoId: photo.id, status: 'OPEN' } }),
        ).toBe(0);
      });
    }

    it('the same report dismissed twice: one wins, the other finds it closed', async () => {
      const { owner, reporter } = await h.people('r2');
      const photo = await h.build('HIDDEN_CASE', owner, reporter);
      const one = await h.openCase(photo.id);
      const statuses = await raceUnder('profile', owner, photo.id, [
        () => go(h.adm(`reports/${one.id}/dismiss`)),
        () => go(h.adm(`reports/${one.id}/dismiss`)),
      ]);
      expect(statuses).toEqual([204, 404]);
    });
  });

  describe('two decisions at once', () => {
    it('the same removal request closed twice: one wins, the other finds it closed', async () => {
      const { owner } = await h.people('r3');
      const photo = await h.mk(owner.id);
      const id = await h.takedown(photo.ref, 'OTHER');
      const statuses = await raceUnder('profile', owner, photo.id, [
        () => go(h.adm(`takedowns/${id}`, { remove: false })),
        () => go(h.adm(`takedowns/${id}`, { remove: false })),
      ]);
      expect(statuses).toEqual([204, 404]);
    });

    it('a publish against its owner deleting the photo: refused, with the code of the deletion', async () => {
      const { owner, reporter } = await h.people('r7');
      const photo = await h.build('HIDDEN_TEAM', owner, reporter);
      const statuses = await raceUnder('profile', owner, photo.id, [
        () => go(h.ownerDelete(owner, photo.id)),
        () => go(h.adm(`photos/${photo.id}/approve`)),
      ]);
      expect(statuses).toEqual([204, 409]);
      expect(await h.look(photo.id)).toMatchObject({ status: 'HIDDEN', kept: true });
    });

    it('a report against a rejection: the photo is gone for the report, nothing written', async () => {
      const { owner, reporter } = await h.people('r5');
      const photo = await h.mk(owner.id);
      const statuses = await raceUnder('profile', owner, photo.id, [
        () => go(h.adm(`photos/${photo.id}/reject`, { reason: 'No' })),
        () => go(h.report(reporter, photo.id, 'SPAM')),
      ]);
      expect(statuses).toEqual([204, 404]);
      expect(await h.prisma.swipeReport.count({ where: { photoId: photo.id } })).toBe(0);
      expect(await h.row(reporter.id, owner.id)).toBeNull();
    });

    it('a report against its owner deleting it (kept for a case): refused, nothing written', async () => {
      const { owner, reporter } = await h.people('r6');
      const second = await h.member('r6b');
      const photo = await h.build('LIVE', owner, reporter, { withCase: true });
      const statuses = await raceUnder('profile', owner, photo.id, [
        () => go(h.ownerDelete(owner, photo.id)),
        () => go(h.report(second, photo.id, 'SPAM')),
      ]);
      expect(statuses).toEqual([204, 404]);
      expect(await h.prisma.swipeReport.count({ where: { reporterId: second.id } })).toBe(0);
      expect(await h.look(photo.id)).toMatchObject({ status: 'HIDDEN', kept: true });
    });

    for (const dismissFirst of [true, false]) {
      it(`${dismissFirst ? 'dismiss' : 'action'} first: whoever loses the report suspends nobody`, async () => {
        const { owner, reporter } = await h.people('r4');
        const photo = await h.build('HIDDEN_CASE', owner, reporter);
        const one = await h.openCase(photo.id);
        const dismiss = () => go(h.adm(`reports/${one.id}/dismiss`));
        const act = () => go(h.adm(`reports/${one.id}/action`, { suspend: '24h' }));
        const statuses = await raceUnder(
          'profile',
          owner,
          photo.id,
          dismissFirst ? [dismiss, act] : [act, dismiss],
        );
        expect(statuses).toEqual([204, 404]);
        const profile = await h.prisma.swipeProfile.findUniqueOrThrow({
          where: { userId: owner.id },
        });
        expect(profile.suspendedAt !== null).toBe(!dismissFirst);
      });
    }
  });

  describe('a publish against a report', () => {
    for (const kind of KINDS) {
      for (const reportFirst of [false, true]) {
        it(`${kind} lock, ${reportFirst ? 'report' : 'publish'} first: never LIVE with an open case`, async () => {
          const { owner, reporter } = await h.people('rp');
          const photo = await h.build('HIDDEN_TEAM', owner, reporter);
          const publish = () => go(h.adm(`photos/${photo.id}/approve`));
          const report = () => go(h.report(reporter, photo.id, 'MINOR'));
          const statuses = await raceUnder(
            kind,
            owner,
            photo.id,
            reportFirst ? [report, publish] : [publish, report],
          );
          // Published first: live, then hidden by the report. Reported first: the publish is refused.
          expect(statuses).toEqual(reportFirst ? [204, 409] : [204, 204]);
          expect((await h.look(photo.id))?.status).toBe('HIDDEN');
          expect(
            await h.prisma.swipeReport.count({ where: { photoId: photo.id, status: 'OPEN' } }),
          ).toBe(1);
        });
      }
    }
  });

  describe('a delete against a report', () => {
    for (const kind of KINDS) {
      it(`${kind} lock, delete first: the photo is gone and the report finds nothing`, async () => {
        const { owner, reporter } = await h.people('dr');
        const photo = await h.mk(owner.id);
        const statuses = await raceUnder(kind, owner, photo.id, [
          () => go(h.ownerDelete(owner, photo.id)),
          () => go(h.report(reporter, photo.id, 'MINOR')),
        ]);
        expect(statuses).toEqual([204, 404]);
        expect(await h.look(photo.id)).toBeNull();
        expect(await h.prisma.swipeReport.count({ where: { reporterId: reporter.id } })).toBe(0);
        expect(await h.row(reporter.id, owner.id)).toBeNull();
      });

      it(`${kind} lock, report first: the photo is kept for the team with the case open`, async () => {
        const { owner, reporter } = await h.people('dq');
        const photo = await h.mk(owner.id);
        const statuses = await raceUnder(kind, owner, photo.id, [
          () => go(h.report(reporter, photo.id, 'MINOR')),
          () => go(h.ownerDelete(owner, photo.id)),
        ]);
        expect(statuses).toEqual([204, 204]);
        expect(await h.look(photo.id)).toMatchObject({ status: 'HIDDEN', kept: true, file: true });
        expect((await h.openCase(photo.id)).photoId).toBe(photo.id);
      });
    }
  });

  describe('an upload against a MINOR report', () => {
    // The upload never takes the photo's row, so only the profile's lock is a barrier for it.
    for (const kind of ['profile'] as const) {
      for (const reportFirst of [false, true]) {
        it(`${kind} lock, ${reportFirst ? 'report' : 'upload'} first: the photo exists and is reportable, or 403 and nothing left`, async () => {
          const owner = await h.uploader('ru');
          const reporter = await h.member('rur');
          const image = pool[reportFirst ? 0 : 1]!;
          const mine = await h.mk(owner.id);
          const before = (await h.storage.list()).length;
          const upload = async () =>
            h.swipe.uploadPhoto(owner.id, await jpeg(image.seed), new Date());
          const report = () => go(h.report(reporter, mine.id, 'MINOR'));
          const statuses = await raceUnder(
            kind,
            owner,
            mine.id,
            reportFirst ? [report, upload] : [upload, report],
          );
          const rows = await h.prisma.swipePhoto.findMany({ where: { ownerId: owner.id } });
          // Reported first: refused, and the file it wrote is gone. Uploaded first: the photo exists.
          expect(statuses).toEqual(reportFirst ? [204, 403] : [200, 204]);
          expect(rows).toHaveLength(reportFirst ? 1 : 2);
          expect((await h.storage.list()).length).toBe(before + (reportFirst ? 0 : 1));
        });
      }
    }
  });

  describe("an account's deletion against each of them", () => {
    type Scene = { owner: Person; reporter: Person; photoId: string; caseId?: string };
    const ops: Record<
      string,
      { photo: 'LIVE' | 'HIDDEN_CASE' | 'HIDDEN_TEAM'; run: (s: Scene) => PromiseLike<unknown> }
    > = {
      report: { photo: 'LIVE', run: (s) => go(h.report(s.reporter, s.photoId, 'MINOR')) },
      dismiss: { photo: 'HIDDEN_CASE', run: (s) => go(h.adm(`reports/${s.caseId}/dismiss`)) },
      publish: { photo: 'HIDDEN_TEAM', run: (s) => go(h.adm(`photos/${s.photoId}/approve`)) },
      hide: { photo: 'LIVE', run: (s) => go(h.adm(`photos/${s.photoId}/hide`)) },
      reject: {
        photo: 'LIVE',
        run: (s) => go(h.adm(`photos/${s.photoId}/reject`, { reason: 'No' })),
      },
      delete: { photo: 'LIVE', run: (s) => go(h.ownerDelete(s.owner, s.photoId)) },
      move: { photo: 'LIVE', run: (s) => go(h.move(s.owner, s.photoId, true)) },
      upload: {
        photo: 'LIVE',
        run: async (s) => h.swipe.uploadPhoto(s.owner.id, await jpeg(pool[2]!.seed), new Date()),
      },
    };

    async function scene(name: string): Promise<Scene> {
      const op = ops[name]!;
      const owner = await h.uploader(`ad${name}`);
      const reporter = await h.member(`adr${name}`);
      const photo = await h.build(op.photo, owner, reporter);
      const caseId = op.photo === 'HIDDEN_CASE' ? (await h.openCase(photo.id)).id : undefined;
      return { owner, reporter, photoId: photo.id, caseId };
    }

    for (const name of Object.keys(ops)) {
      it(`${name}: the deletion first, the request finds the account gone, with nothing written`, async () => {
        const s = await scene(name);
        const filesBefore = (await h.storage.list()).length;
        const deletion = await deleting(s.owner.id);
        const running = status(ops[name]!.run(s));
        await h.waiting(1);
        deletion.release();
        await deletion.finished;
        const result = await running;
        expect(result).toBeLessThan(500);
        expect([403, 404, 409]).toContain(result);
        expect(await h.look(s.photoId)).toBeNull();
        expect(await h.prisma.user.count({ where: { id: s.owner.id } })).toBe(0);
        expect(await h.prisma.swipeReport.count({ where: { reportedId: s.owner.id } })).toBe(0);
        // The file an upload wrote is gone with it; the photo's own is the sweep's.
        expect((await h.storage.list()).length).toBeLessThanOrEqual(filesBefore);
      });

      it(`${name}: the request first, then the deletion takes everything it wrote`, async () => {
        const s = await scene(name);
        const held = await hold('profile', s.owner.id, s.photoId);
        const running = status(ops[name]!.run(s));
        await h.waiting(1);
        const deleted = h.prisma.user.delete({ where: { id: s.owner.id } });
        const deletion = deleted.then(
          () => 'done',
          (error: unknown) => `failed: ${String(error)}`,
        );
        await h.waiting(2);
        held.release();
        await held.finished;
        const result = await running;
        expect([200, 201, 204]).toContain(result);
        expect(await deletion).toBe('done');
        expect(await h.look(s.photoId)).toBeNull();
        expect(await h.prisma.swipePhoto.count({ where: { ownerId: s.owner.id } })).toBe(0);
        expect(await h.prisma.swipeReport.count({ where: { reportedId: s.owner.id } })).toBe(0);
      });
    }

    it('a removal request: the deletion first leaves the request without a photo, the deletion second takes the link', async () => {
      const { owner, reporter } = await h.people('adt');
      const photo = await h.build('LIVE', owner, reporter);
      const deletion = await deleting(owner.id);
      const running = h.takedown(photo.ref, 'MINOR');
      await h.waiting(1);
      deletion.release();
      await deletion.finished;
      const id = await running;
      const request = await h.prisma.swipeTakedown.findUniqueOrThrow({ where: { id } });
      expect(request.photoId).toBeNull();
      expect(request.photoRef).toBe(photo.ref);
    });

    it("the reporter's deletion against a dismissal: the case is gone or decided, the photo is never half restored", async () => {
      const { owner, reporter } = await h.people('adq');
      const photo = await h.build('HIDDEN_CASE', owner, reporter);
      const c = await h.openCase(photo.id);
      const deletion = await deleting(reporter.id);
      const running = status(go(h.adm(`reports/${c.id}/dismiss`)));
      await h.waiting(1);
      deletion.release();
      await deletion.finished;
      expect(await running).toBe(404);
      // The report went with its author: nothing decided it, and the photo stays hidden.
      expect(await h.look(photo.id)).toMatchObject({ status: 'HIDDEN', kept: false });
    });
  });
});

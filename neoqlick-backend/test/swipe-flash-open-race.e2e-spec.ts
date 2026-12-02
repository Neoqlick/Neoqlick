import 'reflect-metadata';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { AdultSafetyService } from '../src/modules/adult/adult-safety.service.js';
import { bootFlash, times, type FlashHarness } from './flash-harness.js';

/** A request starts only when somebody waits for it: the barrier needs it running. */
const start = async <T>(request: PromiseLike<T>): Promise<T> => request.then((res) => res);

/** What a call ended with. */
const status = async (call: PromiseLike<{ status: number }>) => (await call).status;

/**
 * The races of opening and serving, with real transactions. Each one holds the lock a request in
 * flight would hold (a barrier read from `pg_stat_activity`), starts the requests one by one,
 * waits until each of them waits for it and lets them go: no clock decides anything. Every
 * interleaving of two operations that take the same locks is run in both orders.
 */
describe('Flash: opening and serving under the locks (e2e)', () => {
  let h: FlashHarness;

  beforeAll(async () => {
    h = await bootFlash();
    await h.setStage('FLASH', 'EVERYONE');
  });

  afterEach(async () => {
    await h.clean();
  });

  afterAll(async () => {
    await h?.close();
  });

  async function trio() {
    const viewer = await h.member();
    const author = await h.member();
    const flash = await h.flash(author);
    return { viewer, author, flash };
  }

  // ---- ONCE, WINDOW and the file: many at once -------------------------------------------------------

  describe('the same person, many at once', () => {
    it('ONCE: 20 parallel openings give one token, and the other 19 are 404', async () => {
      const viewer = await h.member();
      const author = await h.member();
      const once = await h.flash(author, { viewMode: 'ONCE' });
      const answers = await Promise.all(Array.from({ length: 20 }, () => h.open(viewer, once.id)));
      const ok = answers.filter((res) => res.status === 200);
      expect(answers.map((res) => res.status).toSorted()).toEqual([200, ...times(19, 404)]);
      expect(ok).toHaveLength(1);
      const row = await h.viewRow(once.id, viewer.id);
      expect(row?.tokenHash).toBeTruthy();
      expect((await h.file(viewer, ok[0]!.body.token)).status).toBe(200);
    });

    it('ONCE: 20 parallel serves of one token give the file once, and the others are 404', async () => {
      const { viewer, author } = await trio();
      const once = await h.flash(author, { viewMode: 'ONCE' });
      const token = await h.tokenOf(viewer, once.id);
      const answers = await Promise.all(Array.from({ length: 20 }, () => h.file(viewer, token)));
      expect(answers.map((res) => res.status).toSorted()).toEqual([200, ...times(19, 404)]);
      // Spent once: a second opening is a 404 for good.
      expect((await h.open(viewer, once.id)).status).toBe(404);
    });

    it('WINDOW: 20 parallel serves of one token give the file once as well', async () => {
      const { viewer, flash } = await trio();
      const token = await h.tokenOf(viewer, flash.id);
      const answers = await Promise.all(Array.from({ length: 20 }, () => h.file(viewer, token)));
      expect(answers.filter((res) => res.status === 200)).toHaveLength(1);
      expect(answers.filter((res) => res.status === 404)).toHaveLength(19);
    });

    it('WINDOW: 20 parallel openings all answer, and only the last token stored still serves', async () => {
      const { viewer, flash } = await trio();
      const answers = await Promise.all(Array.from({ length: 20 }, () => h.open(viewer, flash.id)));
      expect(answers.map((res) => res.status)).toEqual(times(20, 200));
      const tokens = answers.map((res) => res.body.token as string);
      const served = await Promise.all(tokens.map((token) => h.file(viewer, token)));
      expect(served.filter((res) => res.status === 200)).toHaveLength(1);
    });

    it('the author opens their own Flash 20 times at once with no failure', async () => {
      const { author, flash } = await trio();
      const answers = await Promise.all(Array.from({ length: 20 }, () => h.open(author, flash.id)));
      expect(answers.map((res) => res.status)).toEqual(times(20, 200));
    });

    it('serves 30 people at once with a pool of 10 connections, all of them', async () => {
      const author = await h.member();
      const flash = await h.flash(author);
      const viewers = await Promise.all(Array.from({ length: 30 }, () => h.member()));
      const tokens = await Promise.all(viewers.map((viewer) => h.tokenOf(viewer, flash.id)));
      const answers = await Promise.all(viewers.map((viewer, i) => h.file(viewer, tokens[i]!)));
      expect(answers.map((res) => res.status)).toEqual(times(30, 200));
      expect(
        await h.prisma.swipeFlashView.count({ where: { flashId: flash.id, listed: true } }),
      ).toBe(30);
    });

    it('lets the author delete in under 5 seconds while 30 people open', async () => {
      const author = await h.member();
      const flash = await h.flash(author);
      const viewers = await Promise.all(Array.from({ length: 30 }, () => h.member()));
      const opening = Promise.all(viewers.map((viewer) => h.open(viewer, flash.id)));
      const started = Date.now();
      const deleted = await h.del(author, flash.id);
      const took = Date.now() - started;
      const answers = await opening;
      expect(deleted.status).toBe(204);
      expect(took).toBeLessThan(5000);
      // Each opening is whole: a token, or nothing; never an error.
      expect(answers.every((res) => res.status === 200 || res.status === 404)).toBe(true);
      expect(await h.reload(flash.id)).toMatchObject({ status: 'EXPIRED', storageKey: null });
      // Whatever tokens were given are dead now.
      const given = answers.flatMap((res, i) =>
        res.status === 200 ? [{ viewer: viewers[i]!, token: res.body.token as string }] : [],
      );
      const after = await Promise.all(given.map(({ viewer, token }) => h.file(viewer, token)));
      expect(after.map((res) => res.status)).toEqual(times(given.length, 404));
    });
  });

  // ---- The author's own opening takes no pair lock -----------------------------------------------------

  it('does not take the pair lock for the author own opening', async () => {
    const { author, flash } = await trio();
    const held = await h.holdPair(author.id, author.id);
    const outcome = await h.doneOrBlocked(h.open(author, flash.id));
    held.release();
    await held.finished;
    expect(outcome).toBe('done');
  });

  // ---- Opening against the others ---------------------------------------------------------------------

  describe('opening against the others', () => {
    it('settle first: the author ends the Flash while an opening waits, and it is a 404 with no row', async () => {
      const { viewer, flash } = await trio();
      const held = await h.holdFlash(flash.id, async (tx) => {
        await tx.swipeFlash.update({
          where: { id: flash.id },
          data: { status: 'EXPIRED', endReason: 'AUTHOR', endedAt: new Date() },
        });
      });
      const opening = start(h.open(viewer, flash.id));
      await h.waiting(1);
      held.release();
      await held.finished;
      expect((await opening).status).toBe(404);
      expect(await h.viewRow(flash.id, viewer.id)).toBeNull();
    });

    it('open first: the delete waits for the opening, which gets its token, and then ends the Flash', async () => {
      const { viewer, author, flash } = await trio();
      // The viewer's row is held, so the opening waits for it after it took the Flash `FOR SHARE`.
      await h.prisma.swipeFlashView.create({ data: { flashId: flash.id, viewerId: viewer.id } });
      const held = await h.holdView(flash.id, viewer.id);
      const opening = start(h.open(viewer, flash.id));
      await h.waiting(1);
      const deleting = start(h.del(author, flash.id));
      await h.waiting(2);
      held.release();
      await held.finished;
      const [opened, deleted] = [await opening, await deleting];
      expect([opened.status, deleted.status]).toEqual([200, 204]);
      expect(await h.reload(flash.id)).toMatchObject({ status: 'EXPIRED', storageKey: null });
      expect((await h.file(viewer, opened.body.token)).status).toBe(404);
    });

    for (const who of ['author', 'viewer'] as const) {
      it(`open first: the deletion of the ${who} waits for the opening, which gets its token, and then goes through`, async () => {
        const { viewer, author, flash } = await trio();
        await h.prisma.swipeFlashView.create({ data: { flashId: flash.id, viewerId: viewer.id } });
        const held = await h.holdView(flash.id, viewer.id);
        const opening = start(h.open(viewer, flash.id));
        await h.waiting(1);
        const target = who === 'author' ? author : viewer;
        const deleting = Promise.resolve(h.prisma.user.delete({ where: { id: target.id } }));
        await h.waiting(2);
        held.release();
        await held.finished;
        expect([(await opening).status, (await deleting).id]).toEqual([200, target.id]);
        expect(await h.prisma.swipeFlashView.count({ where: { flashId: flash.id } })).toBe(0);
      });
    }

    it('block first: the opening waits for the pair and is a 404 with no row', async () => {
      const { viewer, author, flash } = await trio();
      const held = await h.holdPair(viewer.id, author.id, async (tx) => {
        await tx.swipeBlock.create({ data: { blockerId: author.id, blockedId: viewer.id } });
      });
      const opening = start(h.open(viewer, flash.id));
      await h.waiting(1);
      held.release();
      await held.finished;
      expect((await opening).status).toBe(404);
      expect(await h.viewRow(flash.id, viewer.id)).toBeNull();
    });

    it('open first: the block waits for the pair and is written after the token was given', async () => {
      const { viewer, author, flash } = await trio();
      await h.prisma.swipeFlashView.create({ data: { flashId: flash.id, viewerId: viewer.id } });
      const held = await h.holdView(flash.id, viewer.id);
      const opening = start(h.open(viewer, flash.id));
      await h.waiting(1);
      const blocking = h.app.get(AdultSafetyService).block(author.id, viewer.id, 'SWIPE');
      await h.waiting(2);
      held.release();
      await held.finished;
      await blocking;
      const opened = await opening;
      expect(opened.status).toBe(200);
      // The block came second: the token is dead as soon as the pair is blocked.
      expect((await h.file(viewer, opened.body.token)).status).toBe(404);
      expect((await h.open(viewer, flash.id)).status).toBe(404);
    });

    it('deletion first: the opening waits for the account row and is a 404', async () => {
      for (const who of ['author', 'viewer'] as const) {
        const { viewer, author, flash } = await trio();
        const target = who === 'author' ? author : viewer;
        const held = await h.hold(async (tx) => {
          await tx.user.delete({ where: { id: target.id } });
        });
        const opening = start(h.open(viewer, flash.id));
        await h.waiting(1);
        held.release();
        await held.finished;
        expect((await opening).status).toBe(404);
        expect(await h.prisma.swipeFlashView.count({ where: { flashId: flash.id } })).toBe(0);
      }
    });
  });

  // ---- Serving against the others ----------------------------------------------------------------------

  describe('serving against the others', () => {
    it('settle first: the author ends the Flash while the serve waits, and nothing is spent', async () => {
      const { viewer, flash } = await trio();
      const token = await h.tokenOf(viewer, flash.id);
      const held = await h.holdFlash(flash.id, async (tx) => {
        await tx.swipeFlash.update({
          where: { id: flash.id },
          data: { status: 'EXPIRED', endReason: 'AUTHOR', endedAt: new Date() },
        });
      });
      const serving = start(h.file(viewer, token));
      await h.waiting(1);
      held.release();
      await held.finished;
      expect((await serving).status).toBe(404);
      expect(await h.viewRow(flash.id, viewer.id)).toMatchObject({
        servedAt: null,
        listed: false,
        tokenHash: expect.any(String),
      });
    });

    it('serve first: the delete waits for the serve, which sends the bytes, and then ends the Flash', async () => {
      const { viewer, author, flash } = await trio();
      const token = await h.tokenOf(viewer, flash.id);
      const held = await h.holdView(flash.id, viewer.id);
      const serving = start(h.file(viewer, token));
      await h.waiting(1);
      const deleting = start(h.del(author, flash.id));
      await h.waiting(2);
      held.release();
      await held.finished;
      const [served, deleted] = [await serving, await deleting];
      expect([served.status, deleted.status]).toEqual([200, 204]);
      expect(Buffer.compare(served.body as Buffer, flash.bytes)).toBe(0);
      expect(await h.reload(flash.id)).toMatchObject({ status: 'EXPIRED', storageKey: null });
      expect(await h.storage.size(flash.storageKey!)).toBeUndefined();
    });

    it('block first: the serve waits for the pair, is a 404 and spends nothing', async () => {
      const { viewer, author, flash } = await trio();
      const token = await h.tokenOf(viewer, flash.id);
      const held = await h.holdPair(viewer.id, author.id, async (tx) => {
        await tx.swipeBlock.create({ data: { blockerId: viewer.id, blockedId: author.id } });
      });
      const serving = start(h.file(viewer, token));
      await h.waiting(1);
      held.release();
      await held.finished;
      expect((await serving).status).toBe(404);
      expect(await h.viewRow(flash.id, viewer.id)).toMatchObject({ servedAt: null, listed: false });
    });

    it('serve first: the block waits for the serve, which sends the file, and the pair is blocked after', async () => {
      const { viewer, author, flash } = await trio();
      const token = await h.tokenOf(viewer, flash.id);
      const held = await h.holdView(flash.id, viewer.id);
      const serving = start(h.file(viewer, token));
      await h.waiting(1);
      const blocking = h.app.get(AdultSafetyService).block(viewer.id, author.id, 'SWIPE');
      await h.waiting(2);
      held.release();
      await held.finished;
      await blocking;
      expect((await serving).status).toBe(200);
      expect((await h.open(viewer, flash.id)).status).toBe(404);
    });

    for (const who of ['author', 'viewer'] as const) {
      it(`deletion first: the serve waits for the account row of the ${who} and is a 404`, async () => {
        const { viewer, author, flash } = await trio();
        const token = await h.tokenOf(viewer, flash.id);
        const target = who === 'author' ? author : viewer;
        const held = await h.hold(async (tx) => {
          await tx.user.delete({ where: { id: target.id } });
        });
        const serving = start(h.file(viewer, token));
        await h.waiting(1);
        held.release();
        await held.finished;
        expect((await serving).status).toBe(404);
      });

      it(`serve first: the deletion of the ${who} waits for the serve and then goes through`, async () => {
        const { viewer, author, flash } = await trio();
        const token = await h.tokenOf(viewer, flash.id);
        const target = who === 'author' ? author : viewer;
        const held = await h.holdView(flash.id, viewer.id);
        const serving = start(h.file(viewer, token));
        await h.waiting(1);
        const deleting = Promise.resolve(h.prisma.user.delete({ where: { id: target.id } }));
        await h.waiting(2);
        held.release();
        await held.finished;
        expect([(await serving).status, (await deleting).id]).toEqual([200, target.id]);
        expect(await h.prisma.swipeFlashView.count({ where: { flashId: flash.id } })).toBe(0);
      });
    }

    it('a new opening while the serve waits: the old token is dead when the serve gets the row', async () => {
      const { viewer, flash } = await trio();
      const old = await h.tokenOf(viewer, flash.id);
      const held = await h.holdView(flash.id, viewer.id);
      // The opening waits for the view's row first, so it gets the row first when it is let go.
      const opening = start(h.open(viewer, flash.id));
      await h.waiting(1);
      const serving = start(h.file(viewer, old));
      await h.waiting(2);
      held.release();
      await held.finished;
      const [opened, served] = [await opening, await serving];
      expect([opened.status, served.status]).toEqual([200, 404]);
      expect(await h.viewRow(flash.id, viewer.id)).toMatchObject({ servedAt: null, listed: false });
      expect((await h.file(viewer, opened.body.token)).status).toBe(200);
    });

    it('the author own serve waits for their own new opening, which takes no pair lock: the old token is dead', async () => {
      const { author, flash } = await trio();
      const old = await h.tokenOf(author, flash.id);
      const held = await h.holdView(flash.id, author.id);
      const opening = start(h.open(author, flash.id));
      await h.waiting(1);
      const serving = start(h.file(author, old));
      await h.waiting(2);
      held.release();
      await held.finished;
      const [opened, served] = [await opening, await serving];
      expect([opened.status, served.status]).toEqual([200, 404]);
      expect((await h.viewRow(flash.id, author.id))?.servedAt).toBeNull();
    });

    it('the file is gone from the Flash between the read of its bytes and the transaction: nothing is spent', async () => {
      const { viewer, flash } = await trio();
      const token = await h.tokenOf(viewer, flash.id);
      // The Flash stays LIVE: only its key goes, as a job clearing it would do under the same lock.
      const held = await h.holdFlash(flash.id, async (tx) => {
        await tx.swipeFlash.update({ where: { id: flash.id }, data: { storageKey: null } });
      });
      const serving = start(h.file(viewer, token));
      await h.waiting(1);
      held.release();
      await held.finished;
      expect((await serving).status).toBe(404);
      expect((await h.viewRow(flash.id, viewer.id))?.servedAt).toBeNull();
    });

    it('does not leave a view served for a Flash that ended in the same instant', async () => {
      // Whatever the order of the end and the serve, never "served" on a Flash that was not live
      // when the serve committed: the serve is either before the end (HTTP 200) or after it (HTTP 404).
      const { viewer, author, flash } = await trio();
      const token = await h.tokenOf(viewer, flash.id);
      const [served, deleted] = await Promise.all([
        status(h.file(viewer, token)),
        status(h.del(author, flash.id)),
      ]);
      expect(deleted).toBe(204);
      expect([200, 404]).toContain(served);
      const row = await h.viewRow(flash.id, viewer.id);
      expect(row?.servedAt != null).toBe(served === 200);
    });
  });

  // ---- A person with a random id never gets a lock error ---------------------------------------------

  it('answers a viewer who is not who the token was given to with a 404, never an error', async () => {
    const { viewer, flash } = await trio();
    const token = await h.tokenOf(viewer, flash.id);
    const others = await Promise.all(Array.from({ length: 5 }, () => h.member()));
    const answers = await Promise.all(others.map((other) => h.file(other, token)));
    expect(answers.map((res) => res.status)).toEqual(times(5, 404));
    expect((await h.file(viewer, token)).status).toBe(200);
  });
});

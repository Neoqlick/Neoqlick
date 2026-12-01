import 'reflect-metadata';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { AdultSafetyService } from '../src/modules/adult/adult-safety.service.js';
import { bootFlash, type FlashHarness, type Person } from './flash-harness.js';

/** A request starts only when somebody waits for it: the barrier needs it running. */
const start = async <T>(call: PromiseLike<T>): Promise<T> => call.then((res) => res);

/**
 * The races of a reply to a Flash, with real transactions. The reply takes the pair's lock, the
 * accounts' rows (`FOR KEY SHARE`), the Flash `FOR SHARE` and the person's own view row, in that
 * order (6.2.1.5), and reads everything again under them. Each case holds the lock that the other
 * operation would hold and waits, on `pg_stat_activity`, for the reply to be waiting for it: no
 * clock decides anything. "Other first" holds the other's locks before the reply; "reply first"
 * holds the reply at its last lock (the view row) and sends the other behind it.
 */
describe('Flash: the reply under the locks (e2e)', () => {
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

  const reply = (who: Person, matchId: string, flashId: string) =>
    request(h.server())
      .post(`/v1/swipe/matches/${matchId}/messages`)
      .set(who.auth)
      .send({ text: 'reply', flashId });
  const rows = (matchId: string) => h.prisma.swipeMessage.findMany({ where: { matchId } });

  async function trio() {
    const viewer = await h.member();
    const author = await h.member();
    const match = await h.match(viewer, author);
    const flash = await h.flash(author);
    await h.serve(viewer, flash.id);
    return { viewer, author, match, flash };
  }

  describe('against the end of the Flash', () => {
    it('end first: the reply waits for the Flash, finds it ended and is the 409, with nothing saved', async () => {
      const { viewer, match, flash } = await trio();
      const held = await h.holdFlash(flash.id, async (tx) => {
        await tx.swipeFlash.update({
          where: { id: flash.id },
          data: { status: 'EXPIRED', endReason: 'AUTHOR', endedAt: new Date() },
        });
      });
      const replying = start(reply(viewer, match.id, flash.id));
      await h.waiting(1);
      held.release();
      await held.finished;
      const res = await replying;
      expect([res.status, res.body.code]).toEqual([409, 'FLASH_UNAVAILABLE']);
      expect(await rows(match.id)).toHaveLength(0);
    });

    it('reply first: the author deletes behind it, the reply is saved and the Flash ends after it', async () => {
      const { viewer, author, match, flash } = await trio();
      const held = await h.holdView(flash.id, viewer.id);
      const replying = start(reply(viewer, match.id, flash.id));
      await h.waiting(1);
      const deleting = start(h.del(author, flash.id));
      await h.waiting(2);
      held.release();
      await held.finished;
      expect([(await replying).status, (await deleting).status]).toEqual([201, 204]);
      expect(await rows(match.id)).toMatchObject([{ flashId: flash.id, flashReply: true }]);
      expect((await h.reload(flash.id))?.status).toBe('EXPIRED');
    });
  });

  describe('against a hide and a report of theirs', () => {
    it('the team hides first: the reply is a 409', async () => {
      const { viewer, match, flash } = await trio();
      const held = await h.holdFlash(flash.id, async (tx) => {
        await tx.swipeFlash.update({ where: { id: flash.id }, data: { status: 'HIDDEN' } });
      });
      const replying = start(reply(viewer, match.id, flash.id));
      await h.waiting(1);
      held.release();
      await held.finished;
      expect((await replying).status).toBe(409);
      expect(await rows(match.id)).toHaveLength(0);
    });

    it('their own report first: the reply waits for their view row and is a 409', async () => {
      const { viewer, match, flash } = await trio();
      const held = await h.hold(async (tx) => {
        await tx.swipeFlashView.update({
          where: { flashId_viewerId: { flashId: flash.id, viewerId: viewer.id } },
          data: { reportedAt: new Date() },
        });
      });
      const replying = start(reply(viewer, match.id, flash.id));
      await h.waiting(1);
      held.release();
      await held.finished;
      expect((await replying).status).toBe(409);
      expect(await rows(match.id)).toHaveLength(0);
    });
  });

  describe('against a block', () => {
    it('block first: the reply waits for the pair and is a 404 with nothing saved', async () => {
      const { viewer, author, match, flash } = await trio();
      const held = await h.holdPair(viewer.id, author.id, async (tx) => {
        await tx.swipeBlock.create({ data: { blockerId: author.id, blockedId: viewer.id } });
      });
      const replying = start(reply(viewer, match.id, flash.id));
      await h.waiting(1);
      held.release();
      await held.finished;
      const res = await replying;
      expect([res.status, res.body.code]).toEqual([404, undefined]);
      expect(await rows(match.id)).toHaveLength(0);
    });

    it('reply first: the block waits for the pair, the reply is saved and the block ends the chat after it', async () => {
      const { viewer, author, match, flash } = await trio();
      const held = await h.holdView(flash.id, viewer.id);
      const replying = start(reply(viewer, match.id, flash.id));
      await h.waiting(1);
      const blocking = h.app.get(AdultSafetyService).block(author.id, viewer.id, 'SWIPE');
      await h.waiting(2);
      held.release();
      await held.finished;
      await blocking;
      expect((await replying).status).toBe(201);
      expect(await rows(match.id)).toHaveLength(0);
      expect(await h.prisma.swipeMatch.count({ where: { id: match.id } })).toBe(0);
    });
  });

  describe('against the end of the match', () => {
    it('unmatch first: the reply waits for the pair and is a 404', async () => {
      const { viewer, author, match, flash } = await trio();
      const held = await h.holdPair(viewer.id, author.id, async (tx) => {
        await tx.swipeMatch.delete({ where: { id: match.id } });
      });
      const replying = start(reply(viewer, match.id, flash.id));
      await h.waiting(1);
      held.release();
      await held.finished;
      expect((await replying).status).toBe(404);
      expect(await h.prisma.swipeMessage.count({ where: { flashId: flash.id } })).toBe(0);
    });

    it('reply first: the unmatch waits for the pair and deletes the chat after the reply', async () => {
      const { viewer, author, match, flash } = await trio();
      const held = await h.holdView(flash.id, viewer.id);
      const replying = start(reply(viewer, match.id, flash.id));
      await h.waiting(1);
      const leaving = start(
        request(h.server()).delete(`/v1/swipe/matches/${match.id}`).set(author.auth),
      );
      await h.waiting(2);
      held.release();
      await held.finished;
      expect([(await replying).status, (await leaving).status]).toEqual([201, 204]);
      expect(await rows(match.id)).toHaveLength(0);
    });
  });

  describe('against the deletion of an account', () => {
    for (const who of ['author', 'viewer'] as const) {
      it(`deletion of the ${who} first: the reply waits for the account row and is a 404, never a 409`, async () => {
        const { viewer, author, match, flash } = await trio();
        const target = who === 'author' ? author : viewer;
        const held = await h.hold(async (tx) => {
          await tx.user.delete({ where: { id: target.id } });
        });
        const replying = start(reply(viewer, match.id, flash.id));
        await h.waiting(1);
        held.release();
        await held.finished;
        const res = await replying;
        expect(res.status).toBe(404);
        expect(res.body.code).toBeUndefined();
        expect(await rows(match.id)).toHaveLength(0);
      });

      it(`reply first: the deletion of the ${who} waits for the reply and takes the chat after it`, async () => {
        const { viewer, author, match, flash } = await trio();
        const target = who === 'author' ? author : viewer;
        const held = await h.holdView(flash.id, viewer.id);
        const replying = start(reply(viewer, match.id, flash.id));
        await h.waiting(1);
        const deleting = Promise.resolve(h.prisma.user.delete({ where: { id: target.id } }));
        await h.waiting(2);
        held.release();
        await held.finished;
        expect([(await replying).status, (await deleting).id]).toEqual([201, target.id]);
        expect(await rows(match.id)).toHaveLength(0);
      });
    }
  });
});

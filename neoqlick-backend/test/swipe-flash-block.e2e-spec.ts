import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { AdultSafetyService } from '../src/modules/adult/adult-safety.service.js';
import { SwipeFlashLifeService } from '../src/modules/swipe/swipe-flash-life.service.js';
import { viewerRef } from '../src/modules/swipe/swipe-flash-view.rules.js';
import { bootFlash, same, type FlashHarness, type Person } from './flash-harness.js';

type Made = Awaited<ReturnType<FlashHarness['flash']>>;

/** What a block row kept (undefined: no row). */
const pick = (row: { nameAtBlock: string | null } | null) =>
  row === null ? undefined : row.nameAtBlock;

/** A request starts only when somebody waits for it: the barrier needs it running. */
const start = async <T>(call: PromiseLike<T>): Promise<T> => call.then((res) => res);

/**
 * The block from a Flash and what every block ends of the Flashes between two people (design
 * flash-v3, 3.5, 14 and 15): the routes with no switch, the name the block keeps, both directions
 * and both orders, the cleanup that is live in the three apps with Flash off, and its races.
 */
describe('Flash: blocks (e2e)', () => {
  let h: FlashHarness;

  beforeAll(async () => {
    h = await bootFlash();
    await h.setStage('FLASH', 'EVERYONE');
  });

  afterEach(async () => {
    await h.setStage('FLASH', 'EVERYONE');
    await h.clean();
  });

  afterAll(async () => {
    await h?.close();
  });

  const safety = () => h.app.get(AdultSafetyService);

  /** An author, a Flash of theirs and one person it was served to. */
  async function pair() {
    const author = await h.member();
    const flash = await h.flash(author);
    const viewer = await h.member();
    await h.serve(viewer, flash.id);
    return { author, flash, viewer };
  }

  /** Two people, each with a Flash the other opened, reacted to and, apart, only began to open. */
  async function crossed() {
    const a = await h.member();
    const b = await h.member();
    const other = await h.member();
    const flashA = await h.flash(a);
    const flashB = await h.flash(b);
    const unservedA = await h.flash(a);
    const unservedB = await h.flash(b);
    const flashAC = await h.flash(a);
    await h.serve(b, flashA.id);
    await h.serve(a, flashB.id);
    await h.serve(other, flashAC.id);
    await h.react(b, flashA.id, { kind: 'FIRE' });
    await h.react(a, flashB.id, { kind: 'HEART' });
    await h.react(other, flashAC.id, { kind: 'WOW' });
    await h.tokenOf(b, unservedA.id);
    await h.tokenOf(a, unservedB.id);
    return { a, b, other, flashA, flashB, unservedA, unservedB, flashAC };
  }

  /** The rows a Flash that was on left behind, written directly: nothing can open one now. */
  async function leftBehind() {
    const author = await h.member();
    const viewer = await h.member();
    const flash = await h.flash(author);
    const unserved = await h.flash(author);
    await h.prisma.swipeFlashView.create({
      data: {
        flashId: flash.id,
        viewerId: viewer.id,
        servedAt: new Date(),
        listed: true,
        viewerName: 'seen-as',
        tokenHash: 'b'.repeat(64),
        tokenExpiresAt: new Date(Date.now() + 60_000),
      },
    });
    await h.prisma.swipeFlashView.create({ data: { flashId: unserved.id, viewerId: viewer.id } });
    await h.prisma.swipeFlashReaction.create({
      data: { flashId: flash.id, userId: viewer.id, kind: 'FIRE' },
    });
    return { author, viewer, flash, unserved };
  }

  async function ended(x: Awaited<ReturnType<typeof crossed>>) {
    const { a, b, other, flashA, flashB, unservedA, unservedB, flashAC } = x;
    // Reactions and the openings that never got the file: gone, both ways.
    expect(await h.reactionRow(flashA.id, b.id)).toBeNull();
    expect(await h.reactionRow(flashB.id, a.id)).toBeNull();
    expect(await view(unservedA, b)).toBeNull();
    expect(await view(unservedB, a)).toBeNull();
    // The ones that were served stay, off the list, with no token.
    expect(await view(flashA, b)).toMatchObject({ listed: false, tokenHash: null });
    expect(await view(flashB, a)).toMatchObject({ listed: false, tokenHash: null });
    expect(await view(flashA, b)).toMatchObject({ servedAt: expect.any(Date) });
    // Nobody else is touched.
    expect(await h.reactionRow(flashAC.id, other.id)).not.toBeNull();
    expect(await view(flashAC, other)).toMatchObject({ listed: true });
    expect(await listedNames(a, flashAC)).toEqual([other.nickname]);
  }

  const gone = async (x: Awaited<ReturnType<typeof leftBehind>>) => {
    expect(await h.reactionRow(x.flash.id, x.viewer.id)).toBeNull();
    expect(await view(x.unserved, x.viewer)).toBeNull();
    expect(await view(x.flash, x.viewer)).toMatchObject({ listed: false, tokenHash: null });
  };

  /** The name each app's row of the block kept (undefined: no row). */
  async function keptNames(blocker: Person, blocked: Person) {
    const where = { blockerId: blocker.id, blockedId: blocked.id };
    return {
      swipe: pick(await h.prisma.swipeBlock.findFirst({ where })),
      cruising: pick(await h.prisma.cruisingBlock.findFirst({ where })),
      videochat: pick(await h.prisma.videochatBlock.findFirst({ where })),
    };
  }

  const blocksIn = async (blocker: Person, blocked: Person) =>
    (await h.prisma.swipeBlock.count({
      where: { blockerId: blocker.id, blockedId: blocked.id },
    })) +
    (await h.prisma.cruisingBlock.count({
      where: { blockerId: blocker.id, blockedId: blocked.id },
    })) +
    (await h.prisma.videochatBlock.count({
      where: { blockerId: blocker.id, blockedId: blocked.id },
    }));

  const view = (flash: Made, who: Person) => h.viewRow(flash.id, who.id);
  const listedNames = async (author: Person, flash: Made) =>
    ((await h.viewers(author, flash.id)).body.items as { nickname: string }[]).map(
      (item) => item.nickname,
    );

  // ---- The routes -------------------------------------------------------------------------------------

  describe('POST /swipe/people/block with a Flash', () => {
    it('the author blocks a person of their list by the reference: 204, off the list at once, in the three apps', async () => {
      const { author, flash, viewer } = await pair();
      await h.react(viewer, flash.id, { kind: 'FIRE' });
      const res = await h.blockBy(author, {
        flashId: flash.id,
        viewerRef: viewerRef(flash.id, viewer.id),
      });
      expect(res.status).toBe(204);
      expect(await keptNames(author, viewer)).toEqual({
        swipe: viewer.nickname,
        cruising: viewer.nickname,
        videochat: viewer.nickname,
      });
      expect(await listedNames(author, flash)).toEqual([]);
      expect((await h.viewers(author, flash.id)).body.total).toBe(0);
      expect(await h.reactionRow(flash.id, viewer.id)).toBeNull();
      expect(await view(flash, viewer)).toMatchObject({ listed: false, tokenHash: null });
    });

    it('a person blocks the author of a Flash that was served to them: 204, with the name of the author they saw', async () => {
      const { author, flash, viewer } = await pair();
      await h.react(viewer, flash.id, { kind: 'FIRE' });
      const res = await h.blockBy(viewer, { flashId: flash.id });
      expect(res.status).toBe(204);
      expect(await keptNames(viewer, author)).toEqual({
        swipe: author.nickname,
        cruising: author.nickname,
        videochat: author.nickname,
      });
      expect(await listedNames(author, flash)).toEqual([]);
      expect(await h.reactionRow(flash.id, viewer.id)).toBeNull();
    });

    it('keeps the name the person opened it with when they renamed since, the same in the three rows, and the lists show that and nothing else', async () => {
      const { author, flash, viewer } = await pair();
      const opened = viewer.nickname!;
      await h.prisma.swipeProfile.update({
        where: { userId: viewer.id },
        data: { nickname: `${opened}_new` },
      });
      await h.blockBy(author, { flashId: flash.id, viewerRef: viewerRef(flash.id, viewer.id) });
      expect(await keptNames(author, viewer)).toEqual({
        swipe: opened,
        cruising: opened,
        videochat: opened,
      });
      for (const app of ['SWIPE', 'CRUISING', 'VIDEOCHAT']) {
        const list = await request(h.server()).get(`/v1/adult/blocks?app=${app}`).set(author.auth);
        expect(list.body.items.map((item: { name: string | null }) => item.name)).toEqual([opened]);
      }
      expect(
        JSON.stringify(
          (await request(h.server()).get('/v1/adult/blocks?app=SWIPE').set(author.auth)).body,
        ),
      ).not.toContain(`${opened}_new`);
    });

    it('passes the name in the row of the list, not the current one: a name written by hand there wins', async () => {
      const { author, flash, viewer } = await pair();
      await h.prisma.swipeFlashView.update({
        where: { flashId_viewerId: { flashId: flash.id, viewerId: viewer.id } },
        data: { viewerName: 'opened-as' },
      });
      await h.blockBy(author, { flashId: flash.id, viewerRef: viewerRef(flash.id, viewer.id) });
      expect(await keptNames(author, viewer)).toEqual({
        swipe: 'opened-as',
        cruising: 'opened-as',
        videochat: 'opened-as',
      });
    });

    it('repeating it is a 204 that changes nothing, by the reference and by the Flash, the name of the first block staying', async () => {
      const { author, flash, viewer } = await pair();
      const body = { flashId: flash.id, viewerRef: viewerRef(flash.id, viewer.id) };
      expect((await h.blockBy(author, body)).status).toBe(204);
      await h.prisma.swipeFlashView.update({
        where: { flashId_viewerId: { flashId: flash.id, viewerId: viewer.id } },
        data: { viewerName: 'someone-else' },
      });
      expect((await h.blockBy(author, body)).status).toBe(204);
      expect(await blocksIn(author, viewer)).toBe(3);
      expect((await keptNames(author, viewer)).swipe).toBe(viewer.nickname);
      expect((await h.blockBy(viewer, { flashId: flash.id })).status).toBe(204);
      expect((await h.blockBy(viewer, { flashId: flash.id })).status).toBe(204);
      expect(await blocksIn(viewer, author)).toBe(3);
    });

    it('finds the reference among every row that was served, the ones already taken off the list too', async () => {
      const { author, flash, viewer } = await pair();
      // Taken off by a block made somewhere else, and still a person of that Flash.
      await safety().block(author.id, viewer.id, 'CRUISING');
      expect(await listedNames(author, flash)).toEqual([]);
      const res = await h.blockBy(author, {
        flashId: flash.id,
        viewerRef: viewerRef(flash.id, viewer.id),
      });
      expect(res.status).toBe(204);
      expect(await blocksIn(author, viewer)).toBe(3);
    });

    it('does not need the Flash to be alive for a reference the author already holds', async () => {
      const { author, flash, viewer } = await pair();
      await h.prisma.swipeFlash.update({
        where: { id: flash.id },
        data: { status: 'EXPIRED', endedAt: new Date(), endReason: 'AUTHOR' },
      });
      expect((await h.viewers(author, flash.id)).status).toBe(404);
      const res = await h.blockBy(author, {
        flashId: flash.id,
        viewerRef: viewerRef(flash.id, viewer.id),
      });
      expect(res.status).toBe(204);
    });

    it('keeps the name of the author the viewer saw when the author blocked them and then changed their name, also after an unblock', async () => {
      const { author, flash, viewer } = await pair();
      const seen = author.nickname!;
      expect((await view(flash, viewer))?.authorName).toBe(seen);
      await safety().block(author.id, viewer.id, 'SWIPE');
      await h.prisma.swipeProfile.update({
        where: { userId: author.id },
        data: { nickname: `${seen}_new` },
      });
      expect((await h.blockBy(viewer, { flashId: flash.id })).status).toBe(204);
      expect(await keptNames(viewer, author)).toEqual({
        swipe: seen,
        cruising: seen,
        videochat: seen,
      });
      // Lifted and made again: the same name, nothing was served since.
      await safety().unblock(viewer.id, author.id);
      expect((await h.blockBy(viewer, { flashId: flash.id })).status).toBe(204);
      expect(await keptNames(viewer, author)).toEqual({
        swipe: seen,
        cruising: seen,
        videochat: seen,
      });
    });

    it('takes the name of the latest serve: a new opening after the author changed their name', async () => {
      const { author, flash, viewer } = await pair();
      await h.prisma.swipeProfile.update({
        where: { userId: author.id },
        data: { nickname: `${author.nickname}_new` },
      });
      await h.serve(viewer, flash.id);
      expect((await view(flash, viewer))?.authorName).toBe(`${author.nickname}_new`);
      await h.blockBy(viewer, { flashId: flash.id });
      const now = `${author.nickname}_new`;
      expect(await keptNames(viewer, author)).toEqual({
        swipe: now,
        cruising: now,
        videochat: now,
      });
    });

    it('a row served before the column existed falls back to the name the author has now, and the author own row has none', async () => {
      const { author, flash, viewer } = await pair();
      await h.serve(author, flash.id);
      expect((await view(flash, author))?.authorName).toBeNull();
      await h.prisma.swipeFlashView.update({
        where: { flashId_viewerId: { flashId: flash.id, viewerId: viewer.id } },
        data: { authorName: null },
      });
      await h.blockBy(viewer, { flashId: flash.id });
      expect((await keptNames(viewer, author)).swipe).toBe(author.nickname);
    });

    it('answers the same 404 to everything else, and blocks nobody', async () => {
      const { author, flash, viewer } = await pair();
      const lurker = await h.member();
      await h.tokenOf(lurker, flash.id);
      // The author opened their own Flash too: a row of theirs, served, that no way in may take.
      await h.serve(author, flash.id);
      const other = await h.flash(await h.member());
      const reference = viewerRef(flash.id, viewer.id);
      const stranger = await h.member();
      const cases: [Person, object][] = [
        // The author with no reference: they are the author, nobody served them.
        [author, { flashId: flash.id }],
        // A person whose file was never served (a token only).
        [author, { flashId: flash.id, viewerRef: viewerRef(flash.id, lurker.id) }],
        [lurker, { flashId: flash.id }],
        // A reference of another Flash, a made-up one, the author's own, and a stranger's use of the list.
        [author, { flashId: other.id, viewerRef: reference }],
        [author, { flashId: flash.id, viewerRef: 'a'.repeat(24) }],
        [author, { flashId: flash.id, viewerRef: viewerRef(flash.id, author.id) }],
        [stranger, { flashId: flash.id, viewerRef: reference }],
        [viewer, { flashId: flash.id, viewerRef: reference }],
        [stranger, { flashId: flash.id }],
        [author, { flashId: randomUUID() }],
        [author, { flashId: randomUUID(), viewerRef: reference }],
      ];
      const answers = [];
      for (const [who, body] of cases) answers.push(await h.blockBy(who, body));
      expect(answers.map((res) => res.status)).toEqual(cases.map(() => 404));
      expect(new Set(answers.map((res) => JSON.stringify(same(res.body)))).size).toBe(1);
      for (const who of [author, viewer, lurker, stranger]) {
        expect(await h.prisma.swipeBlock.count({ where: { blockerId: who.id } })).toBe(0);
      }
    });

    it('answers 400 to a body that is not one of the three ways in, and keeps the ones of before', async () => {
      const { author, flash, viewer } = await pair();
      const reference = viewerRef(flash.id, viewer.id);
      const bad: object[] = [
        {},
        { viewerRef: reference },
        { flashId: flash.id, photoId: randomUUID() },
        { flashId: flash.id, matchId: randomUUID() },
        { photoId: randomUUID(), viewerRef: reference },
        { flashId: flash.id, viewerRef: 'nope' },
        { flashId: flash.id, viewerRef: reference.toUpperCase() },
        { flashId: 'x' },
        { flashId: flash.id, userId: viewer.id },
      ];
      for (const body of bad) {
        expect([body, (await h.blockBy(author, body)).status]).toEqual([body, 400]);
      }
    });

    it('asks the entry like the other ways in: 409 for a person who has not entered, 403 for one who is suspended', async () => {
      const { flash } = await pair();
      const stranger = await h.member({ entered: false });
      const suspended = await h.member({ suspended: true });
      expect((await h.blockBy(stranger, { flashId: flash.id })).status).toBe(409);
      expect((await h.blockBy(suspended, { flashId: flash.id })).status).toBe(403);
    });

    it('is a block of a person who reported the Flash too: they stay in the list for the author until then', async () => {
      const { author, flash, viewer } = await pair();
      await h.prisma.swipeFlashView.update({
        where: { flashId_viewerId: { flashId: flash.id, viewerId: viewer.id } },
        data: { reportedAt: new Date() },
      });
      expect(await listedNames(author, flash)).toEqual([viewer.nickname]);
      expect(
        (await h.blockBy(author, { flashId: flash.id, viewerRef: viewerRef(flash.id, viewer.id) }))
          .status,
      ).toBe(204);
      expect(await listedNames(author, flash)).toEqual([]);
    });
  });

  // ---- What a block ends, both ways, in both orders --------------------------------------------------

  describe('what a block ends of the Flashes between two people', () => {
    it('the author blocks: every tie of the pair goes, the ones of anybody else stay', async () => {
      const x = await crossed();
      await h.blockBy(x.a, { flashId: x.flashA.id, viewerRef: viewerRef(x.flashA.id, x.b.id) });
      await expect(ended(x)).resolves.toBeUndefined();
    });

    it('the other one blocks: the same, whoever made it', async () => {
      const x = await crossed();
      await h.blockBy(x.b, { flashId: x.flashA.id });
      await expect(ended(x)).resolves.toBeUndefined();
    });

    it('both block, one after the other, in either order: the second changes nothing, nothing comes back', async () => {
      for (const first of ['a', 'b'] as const) {
        const x = await crossed();
        const [one, two] = first === 'a' ? [x.a, x.b] : [x.b, x.a];
        await safety().block(one.id, two.id, 'SWIPE');
        await safety().block(two.id, one.id, 'SWIPE');
        await expect(ended(x)).resolves.toBeUndefined();
        await safety().block(one.id, two.id, 'SWIPE');
        await expect(ended(x)).resolves.toBeUndefined();
      }
    });

    it.each(['CRUISING', 'VIDEOCHAT', 'SWIPE'] as const)(
      'a block made in %s ends the same: the cleanup is the block`s, not Swipe`s route`s',
      async (app) => {
        const x = await crossed();
        await safety().block(x.a.id, x.b.id, app);
        await expect(ended(x)).resolves.toBeUndefined();
      },
    );

    it('unblocking brings nobody back: not the reactions, not the list, and an ONCE one stays seen', async () => {
      const a = await h.member();
      const b = await h.member();
      const once = await h.flash(a, { viewMode: 'ONCE' });
      const window = await h.flash(a);
      await h.serve(b, once.id);
      await h.serve(b, window.id);
      await h.react(b, window.id, { kind: 'CLAP' });
      await safety().block(a.id, b.id, 'SWIPE');
      expect(await safety().unblock(a.id, b.id)).toBe(true);
      expect(await listedNames(a, window)).toEqual([]);
      expect(await h.reactionRow(window.id, b.id)).toBeNull();
      expect((await h.react(b, window.id, { kind: 'CLAP' })).status).toBe(404);
      expect((await h.open(b, once.id)).status).toBe(404);
      expect((await h.closed(b, once.id)).status).toBe(404);
    });

    it('lists a person again only on a new opening of a WINDOW Flash, with the name they have then', async () => {
      const { author, flash, viewer } = await pair();
      const first = viewer.nickname!;
      await safety().block(author.id, viewer.id, 'SWIPE');
      await safety().unblock(author.id, viewer.id);
      await h.prisma.swipeProfile.update({
        where: { userId: viewer.id },
        data: { nickname: `${first}_new` },
      });
      expect(await listedNames(author, flash)).toEqual([]);
      expect((await view(flash, viewer))?.listed).toBe(false);
      await h.serve(viewer, flash.id);
      expect(await listedNames(author, flash)).toEqual([`${first}_new`]);
      expect((await h.react(viewer, flash.id, { kind: 'EYES' })).status).toBe(204);
    });

    it('a person who was only given a token and is blocked has no row, and is opened again as a new one', async () => {
      const author = await h.member();
      const flash = await h.flash(author);
      const viewer = await h.member();
      await h.tokenOf(viewer, flash.id);
      await safety().block(author.id, viewer.id, 'SWIPE');
      expect(await view(flash, viewer)).toBeNull();
      await safety().unblock(author.id, viewer.id);
      await h.serve(viewer, flash.id);
      expect(await listedNames(author, flash)).toEqual([viewer.nickname]);
    });
  });

  // ---- With everything off ---------------------------------------------------------------------------

  describe('with Flash off: the block is the one of the three apps', () => {
    for (const where of ['the switch is OFF', 'the app as shipped, READY false'] as const) {
      const target = () => (where === 'the switch is OFF' ? h.app : h.shipped);
      const prepare = async () => {
        if (where === 'the switch is OFF') await h.setStage('FLASH', 'OFF');
      };

      it(`${where}: the author blocks by the reference, and the cleanup is done`, async () => {
        await prepare();
        const x = await leftBehind();
        expect((await h.viewers(x.author, x.flash.id, '', target())).status).toBe(404);
        const res = await h.blockBy(
          x.author,
          { flashId: x.flash.id, viewerRef: viewerRef(x.flash.id, x.viewer.id) },
          target(),
        );
        expect(res.status).toBe(204);
        await gone(x);
        expect(await keptNames(x.author, x.viewer)).toEqual({
          swipe: 'seen-as',
          cruising: 'seen-as',
          videochat: 'seen-as',
        });
      });

      it(`${where}: the viewer blocks the author by the Flash, and the cleanup is done`, async () => {
        await prepare();
        const x = await leftBehind();
        const res = await h.blockBy(x.viewer, { flashId: x.flash.id }, target());
        expect(res.status).toBe(204);
        await gone(x);
      });

      it(`${where}: a block made in any app does the same, and so does the one repeated`, async () => {
        await prepare();
        const x = await leftBehind();
        const service = target().get(AdultSafetyService);
        await service.block(x.viewer.id, x.author.id, 'VIDEOCHAT');
        await gone(x);
        await service.block(x.viewer.id, x.author.id, 'CRUISING');
        await gone(x);
        expect(await blocksIn(x.viewer, x.author)).toBe(3);
      });
    }

    it('answers the one 404 to what is not there, switch or no switch', async () => {
      await h.setStage('FLASH', 'OFF');
      const x = await leftBehind();
      const res = await h.blockBy(x.author, { flashId: x.flash.id }, h.shipped);
      expect(res.status).toBe(404);
    });
  });

  // ---- Races -----------------------------------------------------------------------------------------

  describe('races, with real transactions and a barrier on the locks', () => {
    it('re-block x deletion, the account row held: the block waits, the person is gone, a 404 and no row of a block', async () => {
      for (const target of ['viewer', 'author'] as const) {
        await h.setStage('FLASH', 'OFF');
        const author = await h.member();
        const viewer = await h.member();
        const flash = await h.flash(author);
        await h.prisma.swipeFlashView.create({
          data: {
            flashId: flash.id,
            viewerId: viewer.id,
            servedAt: new Date(),
            listed: true,
            viewerName: 'n',
          },
        });
        const deleted = target === 'viewer' ? viewer : author;
        const held = await h.hold(async (tx) => {
          await tx.user.delete({ where: { id: deleted.id } });
        });
        const blocking = start(
          h.blockBy(
            author,
            { flashId: flash.id, viewerRef: viewerRef(flash.id, viewer.id) },
            h.shipped,
          ),
        );
        await h.waiting(1);
        held.release();
        await held.finished;
        // The reference was read before the deletion: the answer is the 404 of a person that is gone.
        expect((await blocking).status).toBe(404);
        expect(
          await h.prisma.swipeBlock.count({
            where: { OR: [{ blockerId: deleted.id }, { blockedId: deleted.id }] },
          }),
        ).toBe(0);
        expect(await h.prisma.swipeFlashView.count({ where: { flashId: flash.id } })).toBe(0);
        await h.clean();
      }
    });

    it('block x deletion, the block first: the deletion waits for the block, and both go through with nothing left over', async () => {
      for (const target of ['viewer', 'author'] as const) {
        await h.setStage('FLASH', 'OFF');
        const author = await h.member();
        const viewer = await h.member();
        const flash = await h.flash(author);
        await h.prisma.swipeFlashView.create({
          data: {
            flashId: flash.id,
            viewerId: viewer.id,
            servedAt: new Date(),
            listed: true,
            viewerName: 'n',
          },
        });
        // The row the block's cleanup needs is held: the block has the pair and the accounts and waits for it.
        const held = await h.holdView(flash.id, viewer.id);
        const blocking = start(
          h.blockBy(
            author,
            { flashId: flash.id, viewerRef: viewerRef(flash.id, viewer.id) },
            h.shipped,
          ),
        );
        await h.waiting(1);
        const deleted = target === 'viewer' ? viewer : author;
        const deleting = Promise.resolve(h.prisma.user.delete({ where: { id: deleted.id } }));
        await h.waiting(2);
        held.release();
        await held.finished;
        expect([(await blocking).status, (await deleting).id]).toEqual([204, deleted.id]);
        expect(await h.prisma.swipeFlashView.count({ where: { flashId: flash.id } })).toBe(0);
        await h.clean();
      }
    });

    it('block first, a reaction waiting: it is a 404 and leaves no row', async () => {
      const { author, flash, viewer } = await pair();
      const held = await h.holdPair(viewer.id, author.id, async (tx) => {
        await tx.swipeBlock.create({ data: { blockerId: author.id, blockedId: viewer.id } });
        await tx.swipeFlashView.update({
          where: { flashId_viewerId: { flashId: flash.id, viewerId: viewer.id } },
          data: { listed: false },
        });
      });
      const reacting = start(h.react(viewer, flash.id, { kind: 'FIRE' }));
      await h.waiting(1);
      held.release();
      await held.finished;
      expect((await reacting).status).toBe(404);
      expect(await h.reactionRow(flash.id, viewer.id)).toBeNull();
    });

    it('reaction first, a block waiting: the reaction is made and the block takes it away', async () => {
      const { author, flash, viewer } = await pair();
      // The person's own view row is held: the reaction has the pair and the Flash and waits for it.
      const held = await h.holdView(flash.id, viewer.id);
      const reacting = start(h.react(viewer, flash.id, { kind: 'FIRE' }));
      await h.waiting(1);
      const blocking = safety().block(author.id, viewer.id, 'SWIPE');
      await h.waiting(2);
      held.release();
      await held.finished;
      await blocking;
      expect((await reacting).status).toBe(204);
      expect(await h.reactionRow(flash.id, viewer.id)).toBeNull();
      expect((await view(flash, viewer))?.listed).toBe(false);
      expect(await listedNames(author, flash)).toEqual([]);
    });

    it('the Flash ended first, a reaction waiting: it is a 404 and leaves no row', async () => {
      const { flash, viewer } = await pair();
      const held = await h.holdFlash(flash.id, async (tx) => {
        await tx.swipeFlash.update({
          where: { id: flash.id },
          data: { status: 'EXPIRED', endReason: 'AUTHOR', endedAt: new Date() },
        });
      });
      const reacting = start(h.react(viewer, flash.id, { kind: 'FIRE' }));
      await h.waiting(1);
      held.release();
      await held.finished;
      expect((await reacting).status).toBe(404);
      expect(await h.reactionRow(flash.id, viewer.id)).toBeNull();
    });

    it('reaction first, the end waiting: the reaction is made, the end follows, and the job takes the row', async () => {
      const { author, flash, viewer } = await pair();
      const held = await h.holdView(flash.id, viewer.id);
      const reacting = start(h.react(viewer, flash.id, { kind: 'FIRE' }));
      await h.waiting(1);
      const ending = start(h.del(author, flash.id));
      await h.waiting(2);
      held.release();
      await held.finished;
      expect([(await reacting).status, (await ending).status]).toEqual([204, 204]);
      expect(await h.reactionRow(flash.id, viewer.id)).not.toBeNull();
      await h.app.get(SwipeFlashLifeService).expireFlashes();
      expect(await h.reactionRow(flash.id, viewer.id)).toBeNull();
      expect(await view(flash, viewer)).toBeNull();
    });

    it('the removal first, while the reaction waits for its row: the removal finds nothing and the reaction stands', async () => {
      const { flash, viewer } = await pair();
      const held = await h.holdView(flash.id, viewer.id);
      const reacting = start(h.react(viewer, flash.id, { kind: 'FIRE' }));
      await h.waiting(1);
      expect((await h.unreact(viewer, flash.id)).status).toBe(204);
      expect(await h.reactionRow(flash.id, viewer.id)).toBeNull();
      held.release();
      await held.finished;
      expect((await reacting).status).toBe(204);
      expect((await h.reactionRow(flash.id, viewer.id))?.kind).toBe('FIRE');
    });

    it('the reaction first, then its removal: the removal wins', async () => {
      const { flash, viewer } = await pair();
      const held = await h.holdView(flash.id, viewer.id);
      const reacting = start(h.react(viewer, flash.id, { kind: 'FIRE' }));
      await h.waiting(1);
      held.release();
      await held.finished;
      expect((await reacting).status).toBe(204);
      expect((await h.reactionRow(flash.id, viewer.id))?.kind).toBe('FIRE');
      expect((await h.unreact(viewer, flash.id)).status).toBe(204);
      expect(await h.reactionRow(flash.id, viewer.id)).toBeNull();
    });

    it('a block and the job that takes the rows of an ended Flash: the job leaves the row a block holds, the block waits for it, and nothing is left', async () => {
      const { author, flash, viewer } = await pair();
      await h.react(viewer, flash.id, { kind: 'FIRE' });
      await h.prisma.swipeFlash.update({
        where: { id: flash.id },
        data: { status: 'EXPIRED', endReason: 'AUTHOR', endedAt: new Date() },
      });
      // A reaction row somebody holds is retained by the job (SKIP LOCKED); a block that comes then waits for it.
      const held = await h.hold(async (tx) => {
        await tx.$queryRaw`SELECT 1 FROM swipe_flash_reactions
          WHERE flash_id = ${flash.id}::uuid AND user_id = ${viewer.id}::uuid FOR UPDATE`;
      });
      const counts = await h.app.get(SwipeFlashLifeService).expireFlashes();
      expect(counts.reactions ?? 0).toBe(0);
      expect(await h.prisma.swipeFlashReaction.count({ where: { flashId: flash.id } })).toBe(1);
      const blocking = safety().block(author.id, viewer.id, 'SWIPE');
      await h.waiting(1);
      held.release();
      await held.finished;
      await blocking;
      expect(await h.reactionRow(flash.id, viewer.id)).toBeNull();
      await h.app.get(SwipeFlashLifeService).expireFlashes();
      expect(await view(flash, viewer)).toBeNull();
    });

    it('the pair lock held, a reaction, an opening and a block wait together, in that order, and none ends in an error', async () => {
      const { author, flash, viewer } = await pair();
      const held = await h.holdPair(author.id, viewer.id);
      const reacting = start(h.react(viewer, flash.id, { kind: 'FIRE' }));
      await h.waiting(1);
      const opening = start(h.open(viewer, flash.id));
      await h.waiting(2);
      const blocking = safety().block(author.id, viewer.id, 'SWIPE');
      await h.waiting(3);
      held.release();
      await held.finished;
      await blocking;
      expect([(await reacting).status, (await opening).status]).toEqual([204, 200]);
      // The block came last: nothing of the pair is left alive, and the token the opening gave is dead.
      expect(await h.reactionRow(flash.id, viewer.id)).toBeNull();
      expect(await h.viewRow(flash.id, viewer.id)).toMatchObject({
        listed: false,
        tokenHash: null,
      });
    });

    it('takes the pair first and the accounts after: a deletion is not held up by a block that is waiting for the pair', async () => {
      const { author, viewer } = await pair();
      const held = await h.holdPair(author.id, viewer.id);
      const outcome = safety()
        .block(author.id, viewer.id, 'SWIPE')
        .then(
          () => 'blocked',
          (error: { status?: number }) => error.status,
        );
      await h.waiting(1);
      // If the block already held the account row, this would wait for it, and it for the pair: no end.
      await h.prisma.user.delete({ where: { id: viewer.id } });
      held.release();
      await held.finished;
      expect(await outcome).toBe(404);
    });
  });
});

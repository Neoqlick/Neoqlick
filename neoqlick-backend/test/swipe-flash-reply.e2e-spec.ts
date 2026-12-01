import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppConfigService } from '../src/config/app-config.service.js';
import { Role } from '../src/generated/prisma/client.js';
import { MailService } from '../src/modules/mail/mail.service.js';
import { SwipePushService } from '../src/modules/swipe/swipe-push.service.js';
import { SWIPE_TERMS_VERSION } from '../src/modules/swipe/swipe.schemas.js';
import { bootFlash, HOUR, same, type FlashHarness, type Person } from './flash-harness.js';

type Made = Awaited<ReturnType<FlashHarness['flash']>>;

/** What every 409 of a reply must say, word for word. */
const UNAVAILABLE = {
  status: 409,
  title: 'Conflict',
  detail: 'That Flash is not available any more',
  type: 'about:blank',
};

/**
 * The reply to a Flash (design flash-v3, 3.3): a chat message of a match that carries the partner's
 * Flash, end to end against the real database. Without `flashId` the route is the live one.
 */
describe('Flash: the reply in the chat (e2e)', () => {
  let h: FlashHarness;

  beforeAll(async () => {
    h = await bootFlash();
    await h.setStage('FLASH', 'EVERYONE');
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    h.arrange();
    await h.setStage('FLASH', 'EVERYONE');
    await h.clean();
  });

  afterAll(async () => {
    await h?.close();
  });

  const send = (who: Person, matchId: string, body: object, target = h.app) =>
    request(target.getHttpServer())
      .post(`/v1/swipe/matches/${matchId}/messages`)
      .set(who.auth)
      .send(body);
  const chat = (who: Person, matchId: string, query = '') =>
    request(h.server()).get(`/v1/swipe/matches/${matchId}/messages${query}`).set(who.auth);
  const rows = (matchId: string) =>
    h.prisma.swipeMessage.findMany({ where: { matchId }, orderBy: { createdAt: 'asc' } });
  const exported = async (who: Person) =>
    (await request(h.server()).get('/v1/auth/me/export').set(who.auth)).body.swipe as {
      messagesSent: Record<string, unknown>[];
    };

  /** A match, the partner's Flash and the viewer, to whom the file was served: they may reply. */
  async function pair(extra: Parameters<FlashHarness['flash']>[1] = {}) {
    const viewer = await h.member();
    const author = await h.member();
    const match = await h.match(viewer, author);
    const flash = await h.flash(author, extra);
    await h.serve(viewer, flash.id);
    return { viewer, author, match, flash };
  }

  /** A reply that must be refused with the one 409 and leave nothing behind. */
  async function refused(who: Person, matchId: string, flash: { id: string }) {
    const before = await rows(matchId);
    const res = await send(who, matchId, { text: 'hello', flashId: flash.id });
    expect(res.status).toBe(409);
    expect({ ...same(res.body), code: res.body.code }).toEqual({
      ...UNAVAILABLE,
      code: 'FLASH_UNAVAILABLE',
    });
    expect(await rows(matchId)).toEqual(before);
    return res;
  }

  async function replied() {
    const made = await pair();
    const res = await send(made.viewer, made.match.id, { text: 'kept', flashId: made.flash.id });
    expect(res.status).toBe(201);
    return made;
  }

  async function stays(made: Awaited<ReturnType<typeof pair>>, flashId: string | null) {
    expect(await rows(made.match.id)).toMatchObject([{ text: 'kept', flashId, flashReply: true }]);
    for (const who of [made.viewer, made.author]) {
      expect((await chat(who, made.match.id)).body.items).toEqual([
        expect.objectContaining({ text: 'kept', flashReply: true }),
      ]);
    }
  }

  // ---- Without a Flash: the route as it was ------------------------------------------------------------

  describe('without flashId', () => {
    it('is the plain message: 201, no Flash, and a reply flag that is false in the chat of both', async () => {
      const { viewer, author, match } = await pair();
      const res = await send(viewer, match.id, { text: 'hola' });
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ mine: true, text: 'hola', flashReply: false });
      expect(Object.keys(res.body).toSorted()).toEqual([
        'createdAt',
        'flashReply',
        'id',
        'mine',
        'text',
      ]);
      expect(await rows(match.id)).toMatchObject([{ flashId: null, flashReply: false }]);
      for (const who of [viewer, author]) {
        expect((await chat(who, match.id)).body.items).toEqual([
          expect.objectContaining({ text: 'hola', flashReply: false }),
        ]);
      }
    });

    it('answers the same with Flash off for the person, and with a Flash that does not exist', async () => {
      const { viewer, match } = await pair();
      await h.setStage('FLASH', 'OFF');
      expect((await send(viewer, match.id, { text: 'one' })).status).toBe(201);
      await h.setStage('FLASH', 'EVERYONE');
      expect((await send(viewer, match.id, { text: 'two' })).status).toBe(201);
      expect((await rows(match.id)).map((row) => row.flashReply)).toEqual([false, false]);
    });

    it('a body with an unknown key is the plain message, and a flashId that is not an id is a 400 that saves nothing', async () => {
      const { viewer, match } = await pair();
      expect((await send(viewer, match.id, { text: 'x', other: 1 })).status).toBe(201);
      for (const flashId of ['nope', '', 5, null, {}]) {
        expect((await send(viewer, match.id, { text: 'bad', flashId })).status).toBe(400);
      }
      expect(await rows(match.id)).toHaveLength(1);
    });

    it('keeps the 404 of a match that is not theirs, the 400 of the safety rule and the push of a message', async () => {
      const { viewer, match } = await pair();
      const stranger = await h.member();
      expect((await send(stranger, match.id, { text: 'x' })).status).toBe(404);
      const push = vi.spyOn(h.app.get(SwipePushService), 'notify').mockResolvedValue();
      expect((await send(viewer, match.id, { text: 'my number is 612 345 678' })).status).toBe(400);
      expect(push).not.toHaveBeenCalled();
    });
  });

  // ---- The reply that works ---------------------------------------------------------------------------

  describe('the partner Flash, opened by the person', () => {
    it('is saved with the Flash and the flag, and both read the flag and never the Flash', async () => {
      const { viewer, author, match, flash } = await pair();
      const res = await send(viewer, match.id, { text: 'nice one', flashId: flash.id });
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ mine: true, text: 'nice one', flashReply: true });
      expect(await rows(match.id)).toMatchObject([
        { senderId: viewer.id, flashId: flash.id, flashReply: true },
      ]);
      // The match list shows it as the last message, as any message.
      const list = await request(h.server()).get('/v1/swipe/matches').set(author.auth);
      expect(list.body.items[0]).toMatchObject({
        lastMessage: { text: 'nice one', mine: false },
        unread: 1,
      });
      for (const who of [viewer, author]) {
        const read = await chat(who, match.id);
        expect(read.body.items).toEqual([
          expect.objectContaining({ text: 'nice one', mine: who === viewer, flashReply: true }),
        ]);
        const polled = await chat(
          who,
          match.id,
          `?after=${encodeURIComponent(new Date(Date.now() - HOUR).toISOString())}`,
        );
        expect(polled.body.items).toEqual([
          expect.objectContaining({ text: 'nice one', mine: who === viewer, flashReply: true }),
        ]);
        const text = JSON.stringify(read.body) + JSON.stringify(res.body);
        expect(text).not.toContain(flash.id);
        expect(text).not.toContain(flash.ref);
      }
    });

    it.each([['WINDOW' as const], ['ONCE' as const]])(
      'works for %s, once served',
      async (viewMode) => {
        const { viewer, match, flash } = await pair({ viewMode });
        expect((await send(viewer, match.id, { text: 'a', flashId: flash.id })).status).toBe(201);
        // An ONCE Flash the person already saw stays answerable: the file was served.
        expect((await send(viewer, match.id, { text: 'b', flashId: flash.id })).status).toBe(201);
      },
    );

    it.each([['DECK' as const], ['MATCHES' as const]])(
      'works for the audience %s',
      async (audience) => {
        const { viewer, match, flash } = await pair({ audience });
        expect((await send(viewer, match.id, { text: 'a', flashId: flash.id })).status).toBe(201);
      },
    );

    it('writes nothing about the Flash: the view, the list, the reaction and the number are as they were', async () => {
      const { viewer, author, match, flash } = await pair();
      await h.react(viewer, flash.id, { kind: 'WOW' });
      const before = {
        view: await h.viewRow(flash.id, viewer.id),
        reaction: await h.reactionRow(flash.id, viewer.id),
        flash: await h.reload(flash.id),
        list: (await h.viewers(author, flash.id)).body,
        mine: (await h.mine(author)).body,
      };
      expect((await send(viewer, match.id, { text: 'x', flashId: flash.id })).status).toBe(201);
      expect(await h.viewRow(flash.id, viewer.id)).toEqual(before.view);
      expect(await h.reactionRow(flash.id, viewer.id)).toEqual(before.reaction);
      expect(await h.reload(flash.id)).toEqual(before.flash);
      expect((await h.viewers(author, flash.id)).body).toEqual(before.list);
      expect((await h.mine(author)).body).toEqual(before.mine);
    });

    it('saves 15 concurrent replies at once', async () => {
      const { viewer, match, flash } = await pair();
      const answers = await Promise.all(
        Array.from({ length: 15 }, (_, i) =>
          send(viewer, match.id, { text: `r${i}`, flashId: flash.id }),
        ),
      );
      expect(answers.map((res) => res.status)).toEqual(Array.from({ length: 15 }, () => 201));
      expect((await rows(match.id)).filter((row) => row.flashId === flash.id)).toHaveLength(15);
    });

    it('a match beats a card report: the reported pair still replies', async () => {
      const { viewer, author, match, flash } = await pair();
      await h.card(viewer, author);
      expect((await send(viewer, match.id, { text: 'x', flashId: flash.id })).status).toBe(201);
    });

    it('lets a Flash of the author, answered by the author in the same match, be a reply of the other direction', async () => {
      const { viewer, author, match } = await pair();
      const theirs = await h.flash(viewer);
      await h.serve(author, theirs.id);
      expect((await send(author, match.id, { text: 'back', flashId: theirs.id })).status).toBe(201);
    });

    it('still replies when servedAt is set and listed was cleared (a reply goes to the chat, not the list)', async () => {
      const { viewer, match, flash } = await pair();
      await h.prisma.swipeFlashView.update({
        where: { flashId_viewerId: { flashId: flash.id, viewerId: viewer.id } },
        data: { listed: false },
      });
      expect((await send(viewer, match.id, { text: 'still ok', flashId: flash.id })).status).toBe(
        201,
      );
    });
  });

  // ---- Every way it is refused ------------------------------------------------------------------------

  describe('the one 409', () => {
    const states: [string, Partial<Made>][] = [
      ['HIDDEN', { status: 'HIDDEN', hiddenCause: 'REPORT' }],
      ['HELD', { status: 'HELD', hiddenCause: 'REPORT' }],
      ['REMOVED', { status: 'REMOVED' }],
      ['EXPIRED', { status: 'EXPIRED', endReason: 'AUTHOR', endedAt: new Date() }],
      ['past its time with status LIVE', { expiresAt: new Date(Date.now() - HOUR) }],
    ];

    it.each(states)('a Flash that is %s', async (_name, data) => {
      const { viewer, match, flash } = await pair();
      await h.prisma.swipeFlash.update({ where: { id: flash.id }, data: data as object });
      expect((await refused(viewer, match.id, flash)).status).toBe(409);
    });

    it('a Flash that is gone, an id nobody has, and a Flash of another match', async () => {
      const { viewer, author, match, flash } = await pair();
      await h.prisma.swipeFlash.delete({ where: { id: flash.id } });
      expect((await refused(viewer, match.id, flash)).status).toBe(409);
      expect((await refused(viewer, match.id, { id: randomUUID() })).status).toBe(409);
      // The viewer's own Flash (even after opening it), and one of a third person they are matched with.
      const own = await h.flash(viewer);
      await h.serve(viewer, own.id);
      expect((await refused(viewer, match.id, own)).status).toBe(409);
      const third = await h.member();
      await h.match(viewer, third);
      const elsewhere = await h.flash(third);
      await h.serve(viewer, elsewhere.id);
      expect((await refused(viewer, match.id, elsewhere)).status).toBe(409);
      // The author cannot reply to their own either, even after opening it.
      const mine = await h.flash(author);
      await h.serve(author, mine.id);
      expect((await refused(author, match.id, mine)).status).toBe(409);
    });

    it('never opened, a token never used, a Flash they reported', async () => {
      const viewer = await h.member();
      const author = await h.member();
      const match = await h.match(viewer, author);
      const flash = await h.flash(author);
      expect((await refused(viewer, match.id, flash)).status).toBe(409);
      await h.tokenOf(viewer, flash.id);
      expect((await refused(viewer, match.id, flash)).status).toBe(409);
      await h.serve(viewer, flash.id);
      expect((await send(viewer, match.id, { text: 'ok', flashId: flash.id })).status).toBe(201);
      await h.prisma.swipeFlashView.update({
        where: { flashId_viewerId: { flashId: flash.id, viewerId: viewer.id } },
        data: { reportedAt: new Date() },
      });
      expect((await refused(viewer, match.id, flash)).status).toBe(409);
    });

    it('an author who is no longer in good standing: inactive, suspended, shared suspension, no nickname', async () => {
      for (const change of ['inactive', 'suspended', 'shared', 'nickname'] as const) {
        const { viewer, author, match, flash } = await pair();
        if (change === 'inactive') {
          await h.prisma.user.update({ where: { id: author.id }, data: { isActive: false } });
        } else if (change === 'suspended') {
          await h.prisma.swipeProfile.update({
            where: { userId: author.id },
            data: { suspendedAt: new Date(), suspensionReason: 'x' },
          });
        } else if (change === 'shared') {
          await h.prisma.adultSuspension.create({
            data: { userId: author.id, category: 'MINOR', sourceApp: 'SWIPE', reason: 'x' },
          });
        } else {
          await h.prisma.swipeProfile.update({
            where: { userId: author.id },
            data: { nickname: null },
          });
        }
        expect((await refused(viewer, match.id, flash)).status).toBe(409);
      }
    });

    it('a viewer whose own filters no longer fit a DECK Flash, and who has no nickname', async () => {
      const { viewer, author, match, flash } = await pair({ audience: 'DECK' });
      const matches = await h.flash(author, { audience: 'MATCHES' });
      await h.serve(viewer, matches.id);
      await h.prisma.swipeProfile.update({
        where: { userId: viewer.id },
        data: { seeking: ['WOMAN'] },
      });
      expect((await refused(viewer, match.id, flash)).status).toBe(409);
      // MATCHES needs the match only.
      expect((await send(viewer, match.id, { text: 'ok', flashId: matches.id })).status).toBe(201);
      await h.prisma.swipeProfile.update({
        where: { userId: viewer.id },
        data: { nickname: null },
      });
      expect((await refused(viewer, match.id, matches)).status).toBe(409);
    });

    it('Flash closed to the person: off, team only, invited, kill list, not ready; the plain message still goes', async () => {
      const { viewer, author, match, flash } = await pair();
      const admin = await h.member({ role: Role.ADMIN });
      const adminMatch = await h.match(admin, author);
      await h.serve(admin, flash.id);
      for (const stage of ['OFF', 'TEAM', 'INVITED'] as const) {
        await h.setStage('FLASH', stage);
        expect((await refused(viewer, match.id, flash)).status).toBe(409);
        expect((await send(viewer, match.id, { text: `plain ${stage}` })).status).toBe(201);
      }
      // TEAM lets an admin in; INVITED lets an invited member in.
      await h.setStage('FLASH', 'TEAM');
      expect((await send(admin, adminMatch.id, { text: 'admin', flashId: flash.id })).status).toBe(
        201,
      );
      await h.setStage('FLASH', 'INVITED');
      await h.prisma.swipeSocialInvite.create({ data: { userId: viewer.id, feature: 'FLASH' } });
      expect((await send(viewer, match.id, { text: 'invited', flashId: flash.id })).status).toBe(
        201,
      );
      // Kill list closes Flash even at EVERYONE.
      await h.setStage('FLASH', 'EVERYONE');
      const kill = vi
        .spyOn(h.app.get(AppConfigService), 'socialKill', 'get')
        .mockReturnValue(['flash']);
      expect((await refused(viewer, match.id, flash)).status).toBe(409);
      kill.mockRestore();
      expect((await send(viewer, match.id, { text: 'back', flashId: flash.id })).status).toBe(201);
      // The app as shipped has Flash not ready: closed for everybody.
      const shipped = await send(
        viewer,
        match.id,
        { text: 'shipped', flashId: flash.id },
        h.shipped,
      );
      expect(shipped.status).toBe(409);
      expect({ ...same(shipped.body), code: shipped.body.code }).toEqual({
        ...UNAVAILABLE,
        code: 'FLASH_UNAVAILABLE',
      });
      expect(await rows(match.id)).toHaveLength(5);
    });

    it('is the same answer for every cause, to the word', async () => {
      const bodies: unknown[] = [];
      const collect = async (who: Person, matchId: string, id: string) => {
        const res = await send(who, matchId, { text: 'x', flashId: id });
        expect(res.status).toBe(409);
        const { instance: _a, requestId: _b, ...rest } = res.body as Record<string, unknown>;
        bodies.push(rest);
      };
      const a = await pair();
      await h.prisma.swipeFlash.update({ where: { id: a.flash.id }, data: { status: 'HIDDEN' } });
      await collect(a.viewer, a.match.id, a.flash.id);
      const b = await pair();
      await collect(b.viewer, b.match.id, randomUUID());
      const c = await pair();
      await h.setStage('FLASH', 'OFF');
      await collect(c.viewer, c.match.id, c.flash.id);
      await h.setStage('FLASH', 'EVERYONE');
      const d = await pair();
      await h.prisma.swipeFlashView.update({
        where: { flashId_viewerId: { flashId: d.flash.id, viewerId: d.viewer.id } },
        data: { reportedAt: new Date() },
      });
      await collect(d.viewer, d.match.id, d.flash.id);
      for (const body of bodies) expect(body).toEqual(bodies[0]);
    });
  });

  // ---- What comes before the 409 ----------------------------------------------------------------------

  describe('what comes first', () => {
    it('a block either way, a match that is not theirs or does not exist: the 404 of today, whatever the Flash', async () => {
      for (const direction of ['viewer blocks', 'author blocks'] as const) {
        const { viewer, author, match, flash } = await pair();
        await (direction === 'viewer blocks' ? h.block(viewer, author) : h.block(author, viewer));
        const res = await send(viewer, match.id, { text: 'x', flashId: flash.id });
        expect(res.status).toBe(404);
        expect(res.body.code).toBeUndefined();
        expect((await send(viewer, match.id, { text: 'x', flashId: randomUUID() })).status).toBe(
          404,
        );
        expect(await rows(match.id)).toHaveLength(0);
      }
      const { flash } = await pair();
      const stranger = await h.member();
      const other = await pair();
      expect((await send(stranger, other.match.id, { text: 'x', flashId: flash.id })).status).toBe(
        404,
      );
      expect((await send(stranger, randomUUID(), { text: 'x', flashId: flash.id })).status).toBe(
        404,
      );
      // Not matched: a Flash of a person they are not matched with has no chat to go in.
      const loose = await h.member();
      expect(
        (await send(stranger, other.match.id, { text: 'x', flashId: (await h.flash(loose)).id }))
          .status,
      ).toBe(404);
    });

    it('the gate of today: old terms 409, suspended 403, before anything about the Flash', async () => {
      const { viewer, match, flash } = await pair();
      await h.prisma.swipeProfile.update({
        where: { userId: viewer.id },
        data: { termsVersion: 'old' },
      });
      const old = await send(viewer, match.id, { text: 'x', flashId: flash.id });
      expect(old.status).toBe(409);
      expect(old.body.code).not.toBe('FLASH_UNAVAILABLE');
      expect(same(old.body)).toEqual(same((await send(viewer, match.id, { text: 'x' })).body));
      await h.prisma.swipeProfile.update({
        where: { userId: viewer.id },
        data: { termsVersion: SWIPE_TERMS_VERSION, suspendedAt: new Date(), suspensionReason: 'x' },
      });
      const suspended = await send(viewer, match.id, { text: 'x', flashId: flash.id });
      expect(suspended.status).toBe(403);
      expect(suspended.status).toBe((await send(viewer, match.id, { text: 'x' })).status);
    });

    it('the safety rule of the chat is a 400 whatever the Flash, and nothing is spent', async () => {
      const { viewer, author, match, flash } = await pair();
      const dead = await h.flash(author, { status: 'HIDDEN' });
      for (const id of [flash.id, dead.id, randomUUID()]) {
        const res = await send(viewer, match.id, { text: 'write me at a@b.co', flashId: id });
        expect(res.status).toBe(400);
      }
      expect(await rows(match.id)).toHaveLength(0);
    });
  });

  // ---- What stays, and what goes ----------------------------------------------------------------------

  describe('after the reply', () => {
    it.each([
      ['hidden', { status: 'HIDDEN' }],
      ['held', { status: 'HELD' }],
      ['removed', { status: 'REMOVED' }],
      ['ended by its author', { status: 'EXPIRED', endReason: 'AUTHOR', endedAt: new Date() }],
    ] as const)('the author still reads it when the Flash is %s', async (_name, data) => {
      const made = await replied();
      await h.prisma.swipeFlash.update({ where: { id: made.flash.id }, data: data as object });
      await stays(made, made.flash.id);
      expect(await rows(made.match.id)).toHaveLength(1);
    });

    it('the author still reads it once the Flash is deleted: the link goes, the flag stays', async () => {
      const made = await replied();
      expect((await h.del(made.author, made.flash.id)).status).toBe(204);
      await stays(made, made.flash.id);
      await h.prisma.swipeFlash.delete({ where: { id: made.flash.id } });
      await stays(made, null);
    });

    it('the Flash ending in a block of the pair takes the chat with it, as any chat', async () => {
      const made = await replied();
      expect((await h.blockBy(made.viewer, { flashId: made.flash.id })).status).toBe(204);
      expect(await rows(made.match.id)).toHaveLength(0);
      expect((await chat(made.viewer, made.match.id)).status).toBe(404);
    });

    it('unmatching and either account going take the reply with the chat', async () => {
      const first = await replied();
      expect(
        (
          await request(h.server())
            .delete(`/v1/swipe/matches/${first.match.id}`)
            .set(first.author.auth)
        ).status,
      ).toBe(204);
      expect(await rows(first.match.id)).toHaveLength(0);
      for (const who of ['author', 'viewer'] as const) {
        const made = await replied();
        await h.prisma.user.delete({ where: { id: made[who].id } });
        expect(await rows(made.match.id)).toHaveLength(0);
        expect(await h.prisma.swipeMessage.count({ where: { flashId: made.flash.id } })).toBe(0);
      }
    });

    it('a Flash row deleted by the cleanup leaves the message and the match whole', async () => {
      const made = await replied();
      await h.prisma.swipeFlash.deleteMany({ where: { ownerId: made.author.id } });
      await stays(made, null);
      expect(await h.prisma.swipeMatch.count({ where: { id: made.match.id } })).toBe(1);
    });
  });

  // ---- Pushes, emails and the export ------------------------------------------------------------------

  describe('pushes, emails and the export', () => {
    it('a reply notifies the partner as any message does, once, and sends no email and no other push', async () => {
      const { viewer, author, match, flash } = await pair();
      const push = vi.spyOn(h.app.get(SwipePushService), 'notify').mockResolvedValue();
      const mail = vi.spyOn(h.app.get(MailService), 'send').mockResolvedValue();
      expect((await send(viewer, match.id, { text: 'one', flashId: flash.id })).status).toBe(201);
      expect(push.mock.calls).toEqual([[author.id, 'message']]);
      // The plain one in the same gap pushes nothing more, as today.
      expect((await send(viewer, match.id, { text: 'two' })).status).toBe(201);
      expect(push).toHaveBeenCalledTimes(1);
      // A refused reply pushes nothing.
      await h.prisma.swipeFlash.update({ where: { id: flash.id }, data: { status: 'HIDDEN' } });
      await refused(viewer, match.id, flash);
      expect(push).toHaveBeenCalledTimes(1);
      expect(mail).not.toHaveBeenCalled();
    });

    it('a reply and a plain message push the same way for a fresh chat', async () => {
      const first = await pair();
      const second = await pair();
      const push = vi.spyOn(h.app.get(SwipePushService), 'notify').mockResolvedValue();
      await send(first.viewer, first.match.id, { text: 'plain' });
      await send(second.viewer, second.match.id, { text: 'reply', flashId: second.flash.id });
      expect(push.mock.calls.map(([, kind]) => kind)).toEqual(['message', 'message']);
    });

    it('the export has the flag on the messages the person sent and never the Flash', async () => {
      const { viewer, author, match, flash } = await pair();
      await send(viewer, match.id, { text: 'with', flashId: flash.id });
      await send(viewer, match.id, { text: 'without' });
      await send(author, match.id, { text: 'theirs' });
      const mine = await exported(viewer);
      expect(mine.messagesSent.map((row) => [row.text, row.flashReply])).toEqual([
        ['with', true],
        ['without', false],
      ]);
      expect(JSON.stringify(mine)).not.toContain(flash.id);
      const theirs = await exported(author);
      expect(theirs.messagesSent.map((row) => [row.text, row.flashReply])).toEqual([
        ['theirs', false],
      ]);
      expect(JSON.stringify(theirs)).not.toContain('with');
      // Flash closed to the person: the export of the message is the same.
      await h.setStage('FLASH', 'OFF');
      expect((await exported(viewer)).messagesSent.map((row) => row.flashReply)).toEqual([
        true,
        false,
      ]);
    });
  });
});

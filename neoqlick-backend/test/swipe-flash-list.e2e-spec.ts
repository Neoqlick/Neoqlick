import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { AdultSafetyService } from '../src/modules/adult/adult-safety.service.js';
import { Role } from '../src/generated/prisma/client.js';
import { blockRef } from '../src/modules/adult/adult.rules.js';
import { SwipeFlashLifeRepository } from '../src/modules/swipe/swipe-flash-life.repository.js';
import { SwipeFlashLifeService } from '../src/modules/swipe/swipe-flash-life.service.js';
import { REACTION_KINDS, viewerRef } from '../src/modules/swipe/swipe-flash-view.rules.js';
import { SwipeStorage } from '../src/modules/swipe/swipe.storage.js';
import { bootFlash, HOUR, same, times, type FlashHarness, type Person } from './flash-harness.js';

type Made = Awaited<ReturnType<FlashHarness['flash']>>;

/** The names of a list's answer. */
const names = (body: { items: { nickname: string }[] }) => body.items.map((item) => item.nickname);

/** How many statements the database got while `work` ran (every one goes through a client). */
async function statements(work: () => Promise<unknown>): Promise<number> {
  const spy = vi.spyOn(Client.prototype, 'query');
  try {
    await work();
    return spy.mock.calls.length;
  } finally {
    spy.mockRestore();
  }
}

/** `hours` ago. */
const hoursAgo = (hours: number) => new Date(Date.now() - hours * HOUR);

const past = () => new Date(Date.now() - 2 * HOUR);

/**
 * The live list of who opened a Flash, its number, the reactions and what they leave in the export,
 * end to end against the real database.
 */
describe('Flash: the live list, its number and the reactions (e2e)', () => {
  let h: FlashHarness;

  beforeAll(async () => {
    h = await bootFlash();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    h.arrange();
    await h.clean();
  });

  afterAll(async () => {
    await h?.close();
  });

  /** An author with a Flash, and `count` people it was served to. */
  async function crowd(count: number, extra: Parameters<FlashHarness['flash']>[1] = {}) {
    const author = await h.member();
    const flash = await h.flash(author, extra);
    const people: Person[] = [];
    for (let i = 0; i < count; i += 1) {
      const viewer = await h.member();
      await h.serve(viewer, flash.id);
      people.push(viewer);
    }
    return { author, flash, people };
  }

  /** A row of the list written directly, with the name it was opened with. */
  async function listedAs(flash: Made, name: string, id?: string, servedAt: Date | null = null) {
    const viewer = await h.member();
    await h.prisma.swipeFlashView.create({
      data: {
        flashId: flash.id,
        viewerId: id ?? viewer.id,
        servedAt: servedAt ?? new Date(),
        listed: true,
        viewerName: name,
      },
    });
    return viewer;
  }

  /** A LIVE public photo of a person (what the tray shows as theirs). */
  async function photoOf(owner: Person, extra: Record<string, unknown> = {}) {
    const key = await h.app.get(SwipeStorage).write(Buffer.from(`photo-${randomUUID()}`));
    return h.prisma.swipePhoto.create({
      data: {
        ref: `S${randomUUID().replaceAll('-', '').slice(0, 7).toUpperCase()}`,
        ownerId: owner.id,
        storageKey: key,
        width: 10,
        height: 10,
        hash: 'f0f0f0f00f0f0f0f',
        status: 'LIVE',
        ...extra,
      },
    });
  }

  const served = async (
    data: Parameters<FlashHarness['flash']>[1] = {},
    viewer?: Parameters<FlashHarness['member']>[0],
    owner?: Parameters<FlashHarness['member']>[0],
  ) => {
    const author = await h.member(owner);
    const flash = await h.flash(author, data);
    const person = await h.member(viewer);
    await h.serve(person, flash.id);
    return { author, viewer: person, flash };
  };

  const life = () => h.app.get(SwipeFlashLifeService);

  // ---- The list ---------------------------------------------------------------------------------------

  describe('the list of the author', () => {
    it('shows each person by the reference, the name they opened it with and their reaction, and nothing else', async () => {
      const { author, flash, people } = await crowd(2);
      await h.react(people[0]!, flash.id, { kind: 'FIRE' });
      const res = await h.viewers(author, flash.id);
      expect(res.status).toBe(200);
      expect(Object.keys(res.body).toSorted()).toEqual([
        'items',
        'page',
        'pageSize',
        'total',
        'totalPages',
      ]);
      expect(res.body).toMatchObject({ page: 1, pageSize: 20, total: 2, totalPages: 1 });
      const byName = new Map<
        string,
        { ref: string; nickname: string; photoId: string | null; reaction: string | null }
      >(res.body.items.map((item: { nickname: string }) => [item.nickname, item]));
      for (const person of people) {
        const item = byName.get(person.nickname!);
        expect(Object.keys(item!).toSorted()).toEqual(['nickname', 'photoId', 'reaction', 'ref']);
        expect(item!.ref).toBe(viewerRef(flash.id, person.id));
        expect(item!.ref).toMatch(/^[0-9a-f]{24}$/);
      }
      expect(byName.get(people[0]!.nickname!)?.reaction).toBe('FIRE');
      expect(byName.get(people[1]!.nickname!)?.reaction).toBeNull();
      // No id, no time and no link of anybody (the photo id is the photo's, not the person's).
      const text = JSON.stringify(res.body);
      for (const person of [author, ...people]) expect(text).not.toContain(person.id);
      expect(text).not.toMatch(/servedAt|viewedAt|tokenHash|createdAt|viewerId|reportedAt/);
    });

    it('gives the same references for the id of the Flash in capitals', async () => {
      const { author, flash, people } = await crowd(1);
      const upper = await h.viewers(author, flash.id.toUpperCase());
      expect(upper.status).toBe(200);
      expect(upper.body.items[0].ref).toBe(viewerRef(flash.id, people[0]!.id));
    });

    it('orders newest first by the first serve, then by id, and never sends the time', async () => {
      const author = await h.member();
      const flash = await h.flash(author);
      const newest = await listedAs(flash, 'zed', undefined, hoursAgo(1));
      const older = await listedAs(flash, 'abel', undefined, hoursAgo(3));
      const tied = hoursAgo(2);
      const tieA = await listedAs(flash, 'mia', undefined, tied);
      const tieB = await listedAs(flash, 'mia', undefined, tied);
      const res = await h.viewers(author, flash.id);
      const tie = [tieA.id, tieB.id].toSorted();
      expect(res.body.items.map((item: { ref: string }) => item.ref)).toEqual(
        [newest.id, ...tie, older.id].map((id) => viewerRef(flash.id, id)),
      );
      // The time itself never leaves.
      expect(JSON.stringify(res.body)).not.toMatch(/servedAt|ageMinutes|ageHours|T\d\d:\d\d/);
    });

    it('lists nobody whose file was never served, though the row says listed, and does not count them', async () => {
      const author = await h.member();
      const flash = await h.flash(author);
      const real = await listedAs(flash, 'real');
      const ghost = await h.member();
      await h.prisma.swipeFlashView.create({
        data: {
          flashId: flash.id,
          viewerId: ghost.id,
          servedAt: null,
          listed: true,
          viewerName: 'ghost',
        },
      });
      const res = await h.viewers(author, flash.id);
      expect(res.body.items.map((item: { ref: string }) => item.ref)).toEqual([
        viewerRef(flash.id, real.id),
      ]);
      expect(res.body.total).toBe(1);
      const mine = (await h.mine(author)).body.items as { views: number }[];
      expect(mine[0]!.views).toBe(1);
    });

    it('keeps a person where their first serve put them when the file is served to them again', async () => {
      const author = await h.member();
      const flash = await h.flash(author);
      const first = await h.member();
      await h.serve(first, flash.id);
      const second = await h.member();
      await h.serve(second, flash.id);
      const order = async () =>
        (await h.viewers(author, flash.id)).body.items.map((item: { ref: string }) => item.ref);
      const expected = [second.id, first.id].map((id) => viewerRef(flash.id, id));
      expect(await order()).toEqual(expected);
      await new Promise((resolve) => setTimeout(resolve, 20));
      // The first person opens it again: still the older one, not moved to the top.
      await h.serve(first, flash.id);
      expect(await order()).toEqual(expected);
    });

    it('gives each person their first LIVE public photo, or null, and never one hidden from the deck', async () => {
      const author = await h.member();
      const flash = await h.flash(author);
      const none = await listedAs(flash, 'none');
      const two = await listedAs(flash, 'two');
      const hidden = await listedAs(flash, 'hidden');
      await photoOf(two, { createdAt: new Date(Date.now() - 3 * HOUR) });
      const newest = await photoOf(two, { createdAt: new Date(Date.now() - 1 * HOUR) });
      await photoOf(two, { createdAt: new Date(Date.now() - 0.5 * HOUR), inAlbum: true });
      await photoOf(two, { createdAt: new Date(Date.now() - 0.2 * HOUR), status: 'HIDDEN' });
      await photoOf(hidden, { inAlbum: true });
      await photoOf(hidden, { deletedAt: new Date() });
      const res = await h.viewers(author, flash.id);
      const photoOfName = (name: string) =>
        res.body.items.find((item: { nickname: string }) => item.nickname === name).photoId;
      expect([photoOfName('none'), photoOfName('two'), photoOfName('hidden')]).toEqual([
        null,
        newest.id,
        null,
      ]);
      void none;
    });

    it('pages: 20 by default, up to 100, the pages whole and apart, and a 400 beyond', async () => {
      const author = await h.member();
      const flash = await h.flash(author);
      for (let i = 0; i < 25; i += 1) await listedAs(flash, `n${String(i).padStart(2, '0')}`);
      const one = await h.viewers(author, flash.id);
      const two = await h.viewers(author, flash.id, '?page=2');
      const all = await h.viewers(author, flash.id, '?pageSize=100');
      expect(one.body).toMatchObject({ page: 1, pageSize: 20, total: 25, totalPages: 2 });
      expect(one.body.items).toHaveLength(20);
      expect(two.body.items).toHaveLength(5);
      expect([...one.body.items, ...two.body.items]).toEqual(all.body.items);
      expect(all.body.items).toHaveLength(25);
      expect(new Set(all.body.items.map((item: { ref: string }) => item.ref)).size).toBe(25);
      expect((await h.viewers(author, flash.id, '?pageSize=101')).status).toBe(400);
      expect((await h.viewers(author, flash.id, '?page=0')).status).toBe(400);
      expect((await h.viewers(author, flash.id, '?page=3')).body.items).toEqual([]);
    });

    it('keeps the name they opened it with after a rename, in the list and in the number', async () => {
      const { author, flash, people } = await crowd(1);
      const first = people[0]!.nickname!;
      await h.prisma.swipeProfile.update({
        where: { userId: people[0]!.id },
        data: { nickname: `${first}_new` },
      });
      expect(names((await h.viewers(author, flash.id)).body)).toEqual([first]);
      // Opened again: still listed, still the name they were listed with.
      await h.serve(people[0]!, flash.id);
      expect(names((await h.viewers(author, flash.id)).body)).toEqual([first]);
    });

    it('lists a person once with one name, never the old and the new one together', async () => {
      const { author, flash, people } = await crowd(1);
      const first = people[0]!.nickname!;
      await h.blockBy(author, {
        flashId: flash.id,
        viewerRef: viewerRef(flash.id, people[0]!.id),
      });
      await h.prisma.swipeProfile.update({
        where: { userId: people[0]!.id },
        data: { nickname: `${first}_new` },
      });
      await request(h.server())
        .delete(`/v1/adult/blocks/${blockRef(author.id, people[0]!.id)}`)
        .set(author.auth);
      // Taken off by the block and listed again only by a new opening, with the name of then.
      expect((await h.viewers(author, flash.id)).body.items).toEqual([]);
      await h.serve(people[0]!, flash.id);
      const listed = names((await h.viewers(author, flash.id)).body);
      expect(listed).toEqual([`${first}_new`]);
    });

    it('lists only the people it was served to: an opening whose file was not fetched is not there, nor is the author', async () => {
      const { author, flash, people } = await crowd(1);
      const lurker = await h.member();
      await h.tokenOf(lurker, flash.id);
      await h.serve(author, flash.id);
      const res = await h.viewers(author, flash.id);
      expect(names(res.body)).toEqual([people[0]!.nickname]);
      expect(res.body.total).toBe(1);
    });

    it('never lists the author, whatever a row of theirs says', async () => {
      const author = await h.member();
      const flash = await h.flash(author);
      await h.prisma.swipeFlashView.create({
        data: {
          flashId: flash.id,
          viewerId: author.id,
          servedAt: new Date(),
          listed: true,
          viewerName: 'self',
        },
      });
      expect((await h.viewers(author, flash.id)).body.total).toBe(0);
      expect((await h.mine(author)).body.items[0].views).toBe(0);
    });

    it.each(['the author blocked them', 'they blocked the author'])(
      'leaves a person out as soon as a block row says so, before anything has unlisted them: %s',
      async (who) => {
        const { author, flash, people } = await crowd(2);
        if (who === 'the author blocked them') await h.block(author, people[0]!);
        else await h.block(people[0]!, author);
        expect(names((await h.viewers(author, flash.id)).body)).toEqual([people[1]!.nickname]);
        expect((await h.mine(author)).body.items[0].views).toBe(1);
      },
    );

    it('lists a person who reported the Flash, and an ONCE one they saw', async () => {
      const author = await h.member();
      const flash = await h.flash(author, { viewMode: 'ONCE' });
      const viewer = await h.member();
      await h.serve(viewer, flash.id);
      await h.prisma.swipeFlashView.update({
        where: { flashId_viewerId: { flashId: flash.id, viewerId: viewer.id } },
        data: { reportedAt: new Date() },
      });
      expect(names((await h.viewers(author, flash.id)).body)).toEqual([viewer.nickname]);
    });

    it('is the author`s alone: a stranger, a viewer, an admin and a garbage id are the one empty 404', async () => {
      const { flash, people } = await crowd(1);
      const stranger = await h.member();
      const admin = await h.member({ role: Role.ADMIN });
      const answers = [
        await h.viewers(stranger, flash.id),
        await h.viewers(people[0]!, flash.id),
        await h.viewers(admin, flash.id),
        await h.viewers(stranger, 'garbage'),
        await h.viewers(stranger, randomUUID()),
      ];
      expect(answers.map((res) => res.status)).toEqual(times(5, 404));
      expect(new Set(answers.map((res) => JSON.stringify(same(res.body)))).size).toBe(1);
    });

    it('asks a session and answers 429 over 30 a minute', async () => {
      const { author, flash } = await crowd(0);
      expect((await request(h.server()).get(`/v1/swipe/flashes/${flash.id}/viewers`)).status).toBe(
        401,
      );
      const limited = await Promise.all(times(31, 0).map(() => h.viewers(author, flash.id)));
      expect(limited.filter((res) => res.status === 429)).toHaveLength(1);
    });

    it('answers an author on old terms and without the gate, as the author of a Flash that is theirs', async () => {
      const author = await h.member({ terms: 'old-terms' });
      const flash = await h.flash(author);
      await listedAs(flash, 'abel');
      const res = await h.viewers(author, flash.id);
      expect(res.status).toBe(200);
      expect(names(res.body)).toEqual(['abel']);
      expect((await h.mine(author)).body.items[0].views).toBe(1);
    });
  });

  // ---- views = the length of the list, through every exit ---------------------------------------------

  describe('views is the length of the list', () => {
    const EXITS: {
      name: string;
      apply: (ctx: { author: Person; flash: Made; out: Person }) => Promise<unknown>;
    }[] = [
      {
        name: 'the author blocks them from the list',
        apply: ({ author, flash, out }) =>
          h.blockBy(author, { flashId: flash.id, viewerRef: viewerRef(flash.id, out.id) }),
      },
      {
        name: 'they block the author',
        apply: ({ flash, out }) => h.blockBy(out, { flashId: flash.id }),
      },
      {
        name: 'the author blocks them in Cruising',
        apply: ({ author, out }) =>
          h.app.get(AdultSafetyService).block(author.id, out.id, 'CRUISING'),
      },
      {
        name: 'they block the author in the video chat',
        apply: ({ author, out }) =>
          h.app.get(AdultSafetyService).block(out.id, author.id, 'VIDEOCHAT'),
      },
      {
        name: 'they are suspended in Swipe',
        apply: ({ out }) =>
          h.prisma.swipeProfile.update({
            where: { userId: out.id },
            data: { suspendedAt: new Date(), suspensionReason: 't' },
          }),
      },
      {
        name: 'a shared suspension of theirs is in force',
        apply: ({ out }) =>
          h.prisma.adultSuspension.create({
            data: {
              userId: out.id,
              category: 'MINOR',
              sourceApp: 'SWIPE',
              reason: 't',
              until: null,
            },
          }),
      },
      {
        name: 'their account is made inactive',
        apply: ({ out }) =>
          h.prisma.user.update({ where: { id: out.id }, data: { isActive: false } }),
      },
      {
        name: 'their account is deleted',
        apply: ({ out }) => h.prisma.user.delete({ where: { id: out.id } }),
      },
    ];

    it.each(EXITS)('$name: the number and the list lose them together', async ({ apply }) => {
      const { author, flash, people } = await crowd(3);
      const before = await h.viewers(author, flash.id);
      const number = async () =>
        (await h.mine(author)).body.items.find((item: { id: string }) => item.id === flash.id)
          .views as number;
      expect([before.body.total, await number()]).toEqual([3, 3]);
      const out = people[1]!;
      await apply({ author, flash, out });
      const after = await h.viewers(author, flash.id);
      expect(after.status).toBe(200);
      expect(after.body.items).toHaveLength(2);
      expect(after.body.total).toBe(2);
      expect(await number()).toBe(2);
      expect(after.body.items.map((item: { ref: string }) => item.ref)).not.toContain(
        viewerRef(flash.id, out.id),
      );
    });

    it('a person who is suspended and then lifted before the end is back in the list, with their reaction', async () => {
      const { author, flash, people } = await crowd(2);
      await h.react(people[0]!, flash.id, { kind: 'WOW' });
      await h.prisma.swipeProfile.update({
        where: { userId: people[0]!.id },
        data: { suspendedAt: new Date(), suspensionReason: 't' },
      });
      expect((await h.viewers(author, flash.id)).body.total).toBe(1);
      await h.prisma.swipeProfile.update({
        where: { userId: people[0]!.id },
        data: { suspendedAt: null, suspensionReason: null },
      });
      const back = await h.viewers(author, flash.id);
      expect(back.body.total).toBe(2);
      expect(
        back.body.items.find((i: { nickname: string }) => i.nickname === people[0]!.nickname),
      ).toMatchObject({ reaction: 'WOW' });
    });

    it('a suspension that ended by itself puts the person back', async () => {
      const { author, flash, people } = await crowd(1);
      await h.prisma.swipeProfile.update({
        where: { userId: people[0]!.id },
        data: { suspendedAt: past(), suspendedUntil: new Date(Date.now() + HOUR) },
      });
      expect((await h.viewers(author, flash.id)).body.total).toBe(0);
      await h.prisma.swipeProfile.update({
        where: { userId: people[0]!.id },
        data: { suspendedUntil: new Date(Date.now() - 1000) },
      });
      expect((await h.viewers(author, flash.id)).body.total).toBe(1);
    });

    it('counts null for a LIVE Flash past its time even beside one that is alive', async () => {
      const { author, flash } = await crowd(1);
      const late = await h.flash(author, { expiresAt: past() });
      await h.prisma.swipeFlashView.create({
        data: {
          flashId: late.id,
          viewerId: (await h.member()).id,
          servedAt: new Date(),
          listed: true,
        },
      });
      const items = (await h.mine(author)).body.items as { id: string; views: number | null }[];
      expect(items.find((item) => item.id === flash.id)?.views).toBe(1);
      expect(items.find((item) => item.id === late.id)?.views).toBeNull();
    });

    it('counts for an author whose suspension ended and for none whose account is inactive', async () => {
      const { author, flash } = await crowd(1);
      const service = h.app.get(SwipeFlashLifeService);
      const views = async () =>
        (await service.mine(author.id)).items.find((item) => item.id === flash.id)?.views;
      await h.prisma.swipeProfile.update({
        where: { userId: author.id },
        data: { suspendedAt: past(), suspendedUntil: new Date(Date.now() - 1000) },
      });
      expect(await views()).toBe(1);
      await h.prisma.user.update({ where: { id: author.id }, data: { isActive: false } });
      expect(await views()).toBeNull();
    });

    it('counts 0 for a Flash nobody opened, and null for one that is not alive', async () => {
      const author = await h.member();
      const live = await h.flash(author);
      const ended = await h.flash(author, { status: 'EXPIRED', endedAt: new Date() });
      const items = (await h.mine(author)).body.items as { id: string; views: number | null }[];
      expect(items.find((item) => item.id === live.id)?.views).toBe(0);
      expect(items.find((item) => item.id === ended.id)?.views).toBeNull();
    });
  });

  // ---- The list is gone in every state ----------------------------------------------------------------

  describe('the list and the number are gone', () => {
    interface Gone {
      name: string;
      data?: Parameters<FlashHarness['flash']>[1];
      author?: (author: Person) => Promise<unknown>;
    }
    const STATES: Gone[] = [
      { name: 'HIDDEN by a report', data: { status: 'HIDDEN', hiddenCause: 'REPORT' } },
      { name: 'HIDDEN by the team', data: { status: 'HIDDEN', hiddenCause: 'TEAM' } },
      { name: 'HIDDEN by a suspension', data: { status: 'HIDDEN', hiddenCause: 'SUSPENSION' } },
      { name: 'HELD', data: { status: 'HELD', hiddenCause: 'REPORT' } },
      { name: 'REMOVED', data: { status: 'REMOVED', endedAt: new Date() } },
      // A hidden Flash that has an end time is a case of its own.
      { name: 'HIDDEN with an end time', data: { status: 'HIDDEN', endedAt: new Date() } },
      {
        name: 'EXPIRED by the author',
        data: { status: 'EXPIRED', endReason: 'AUTHOR', endedAt: new Date() },
      },
      {
        name: 'EXPIRED by its time',
        data: { status: 'EXPIRED', endReason: 'TIME', endedAt: new Date() },
      },
      { name: 'LIVE but past its time, no job yet', data: { expiresAt: past() } },
      {
        name: 'the author lost the username',
        author: (author) =>
          h.prisma.swipeProfile.update({ where: { userId: author.id }, data: { nickname: null } }),
      },
      {
        name: 'the author is suspended in Swipe',
        author: (author) =>
          h.prisma.swipeProfile.update({
            where: { userId: author.id },
            data: { suspendedAt: new Date(), suspensionReason: 't' },
          }),
      },
      {
        name: 'the author has a shared suspension in force',
        author: (author) =>
          h.prisma.adultSuspension.create({
            data: {
              userId: author.id,
              category: 'MINOR',
              sourceApp: 'SWIPE',
              reason: 't',
              until: null,
            },
          }),
      },
    ];

    it.each(STATES)('$name', async ({ data, author: change }) => {
      const { author, flash } = await crowd(2);
      expect((await h.viewers(author, flash.id)).status).toBe(200);
      if (data) await h.prisma.swipeFlash.update({ where: { id: flash.id }, data });
      if (change) await change(author);
      expect((await h.viewers(author, flash.id)).status).toBe(404);
      const row = (await h.mine(author)).body.items.find(
        (item: { id: string }) => item.id === flash.id,
      );
      expect(row?.views ?? null).toBeNull();
    });

    it('the same list comes back when a hidden Flash returns to LIVE', async () => {
      const { author, flash, people } = await crowd(2);
      await h.react(people[0]!, flash.id, { kind: 'HEART' });
      const before = (await h.viewers(author, flash.id)).body;
      await h.prisma.swipeFlash.update({
        where: { id: flash.id },
        data: { status: 'HIDDEN', hiddenCause: 'REPORT' },
      });
      expect((await h.viewers(author, flash.id)).status).toBe(404);
      await h.prisma.swipeFlash.update({
        where: { id: flash.id },
        data: { status: 'LIVE', hiddenCause: null },
      });
      expect((await h.viewers(author, flash.id)).body).toEqual(before);
    });

    it('is gone when the author deletes the Flash, and the job takes the rows away', async () => {
      const { author, flash, people } = await crowd(2);
      await h.react(people[0]!, flash.id, { kind: 'CLAP' });
      expect((await h.del(author, flash.id)).status).toBe(204);
      expect((await h.viewers(author, flash.id)).status).toBe(404);
      await h.app.get(SwipeFlashLifeService).expireFlashes();
      expect(await h.prisma.swipeFlashView.count({ where: { flashId: flash.id } })).toBe(0);
      expect(await h.prisma.swipeFlashReaction.count({ where: { flashId: flash.id } })).toBe(0);
    });
  });

  // ---- Reactions ----------------------------------------------------------------------------------------

  describe('reactions', () => {
    it('are one per person: set, changed to each of the six, and live in the list', async () => {
      const { author, flash, people } = await crowd(1);
      const [viewer] = people;
      for (const kind of REACTION_KINDS) {
        expect((await h.react(viewer!, flash.id, { kind })).status).toBe(204);
        expect(await h.prisma.swipeFlashReaction.count({ where: { flashId: flash.id } })).toBe(1);
        expect((await h.reactionRow(flash.id, viewer!.id))?.kind).toBe(kind);
        expect((await h.viewers(author, flash.id)).body.items[0].reaction).toBe(kind);
      }
    });

    it('are removed by their author, always 204 and with no gate', async () => {
      const { author, flash, people } = await crowd(2);
      const [one, two] = people;
      await h.react(one!, flash.id, { kind: 'EYES' });
      await h.react(two!, flash.id, { kind: 'EYES' });
      expect((await h.unreact(one!, flash.id)).status).toBe(204);
      expect(await h.reactionRow(flash.id, one!.id)).toBeNull();
      expect(await h.reactionRow(flash.id, two!.id)).not.toBeNull();
      // Again, with nothing to remove, a garbage id, a Flash that is not theirs: 204 all of them.
      for (const id of [flash.id, 'garbage', randomUUID()]) {
        expect([id, (await h.unreact(one!, id)).status]).toEqual([id, 204]);
      }
      expect((await h.unreact(author, flash.id)).status).toBe(204);
      // Suspended, on old terms and not entered: still 204, and the row goes.
      expect((await h.unreact(two!, flash.id)).status).toBe(204);
      expect(await h.reactionRow(flash.id, two!.id)).toBeNull();
      const old = await h.member({ terms: 'old-terms' });
      const stranger = await h.member({ entered: false });
      const suspended = await h.member({ suspended: true });
      for (const who of [old, stranger, suspended]) {
        expect((await h.unreact(who, flash.id)).status).toBe(204);
      }
      expect(
        (await request(h.server()).delete(`/v1/swipe/flashes/${flash.id}/reaction`)).status,
      ).toBe(401);
    });

    it('removing mine from one Flash leaves the ones I gave to the others', async () => {
      const { flash, people } = await crowd(1);
      const second = await h.flash(await h.member());
      await h.serve(people[0]!, second.id);
      await h.react(people[0]!, flash.id, { kind: 'FIRE' });
      await h.react(people[0]!, second.id, { kind: 'FIRE' });
      await h.unreact(people[0]!, flash.id);
      expect(await h.reactionRow(flash.id, people[0]!.id)).toBeNull();
      expect(await h.reactionRow(second.id, people[0]!.id)).not.toBeNull();
    });

    it('removing one does not touch anybody else`s', async () => {
      const { flash, people } = await crowd(2);
      await h.react(people[0]!, flash.id, { kind: 'FIRE' });
      await h.react(people[1]!, flash.id, { kind: 'FIRE' });
      await h.unreact(people[0]!, flash.id);
      expect(await h.prisma.swipeFlashReaction.count({ where: { flashId: flash.id } })).toBe(1);
    });

    it('are never told to the author who opens their own Flash, whatever a row says', async () => {
      const { author, flash } = await crowd(0);
      await h.prisma.swipeFlashReaction.create({
        data: { flashId: flash.id, userId: author.id, kind: 'FIRE' },
      });
      expect((await h.open(author, flash.id)).body.myReaction).toBeNull();
    });

    it('are told to the viewer when they open it again, and gone from it when removed', async () => {
      const { author, flash, people } = await crowd(1);
      const [viewer] = people;
      expect((await h.open(viewer!, flash.id)).body.myReaction).toBeNull();
      await h.react(viewer!, flash.id, { kind: 'LAUGH' });
      expect((await h.open(viewer!, flash.id)).body.myReaction).toBe('LAUGH');
      await h.unreact(viewer!, flash.id);
      expect((await h.open(viewer!, flash.id)).body.myReaction).toBeNull();
      expect((await h.open(author, flash.id)).body.myReaction).toBeNull();
    });

    it('are accepted for an ONCE Flash after it was served, and the ONCE one cannot be opened again', async () => {
      const { flash, people } = await crowd(1, { viewMode: 'ONCE' });
      expect((await h.react(people[0]!, flash.id, { kind: 'WOW' })).status).toBe(204);
      expect((await h.open(people[0]!, flash.id)).status).toBe(404);
    });

    interface Refused {
      name: string;
      build: () => Promise<{ viewer: Person; flash: Made }>;
    }
    const REFUSED: Refused[] = [
      {
        name: 'the file was never served (a token only)',
        build: async () => {
          const author = await h.member();
          const flash = await h.flash(author);
          const viewer = await h.member();
          await h.tokenOf(viewer, flash.id);
          return { viewer, flash };
        },
      },
      {
        name: 'the person was served and then taken off the list',
        build: async () => {
          const { viewer, flash } = await served();
          await h.prisma.swipeFlashView.update({
            where: { flashId_viewerId: { flashId: flash.id, viewerId: viewer.id } },
            data: { listed: false },
          });
          return { viewer, flash };
        },
      },
      {
        name: 'the Flash is theirs',
        build: async () => {
          const { author, flash } = await served();
          return { viewer: author, flash };
        },
      },
      {
        name: 'the Flash is hidden',
        build: async () => {
          const { viewer, flash } = await served();
          await h.prisma.swipeFlash.update({
            where: { id: flash.id },
            data: { status: 'HIDDEN', hiddenCause: 'REPORT' },
          });
          return { viewer, flash };
        },
      },
      {
        name: 'the Flash ended',
        build: async () => {
          const { viewer, flash } = await served();
          await h.prisma.swipeFlash.update({
            where: { id: flash.id },
            data: { status: 'EXPIRED', endedAt: new Date(), endReason: 'AUTHOR' },
          });
          return { viewer, flash };
        },
      },
      {
        name: 'the Flash is past its time and no job has run',
        build: async () => {
          const { viewer, flash } = await served();
          await h.prisma.swipeFlash.update({
            where: { id: flash.id },
            data: { expiresAt: past() },
          });
          return { viewer, flash };
        },
      },
      {
        name: 'the author blocked them',
        build: async () => {
          const { author, viewer, flash } = await served();
          await h.block(author, viewer);
          return { viewer, flash };
        },
      },
      {
        name: 'they blocked the author',
        build: async () => {
          const { author, viewer, flash } = await served();
          await h.block(viewer, author);
          return { viewer, flash };
        },
      },
      {
        name: 'they reported this Flash',
        build: async () => {
          const { viewer, flash } = await served();
          await h.prisma.swipeFlashView.update({
            where: { flashId_viewerId: { flashId: flash.id, viewerId: viewer.id } },
            data: { reportedAt: new Date() },
          });
          return { viewer, flash };
        },
      },
      {
        name: 'the author is suspended',
        build: async () => {
          const { author, viewer, flash } = await served();
          await h.prisma.swipeProfile.update({
            where: { userId: author.id },
            data: { suspendedAt: new Date(), suspensionReason: 't' },
          });
          return { viewer, flash };
        },
      },
      {
        name: 'the author lost the username',
        build: async () => {
          const { author, viewer, flash } = await served();
          await h.prisma.swipeProfile.update({
            where: { userId: author.id },
            data: { nickname: null },
          });
          return { viewer, flash };
        },
      },
      {
        name: 'the viewer`s filters no longer fit the author',
        build: async () => {
          const { viewer, flash } = await served({}, { seeking: ['MAN'] }, { gender: 'MAN' });
          await h.prisma.swipeProfile.update({
            where: { userId: viewer.id },
            data: { seeking: ['WOMAN'] },
          });
          return { viewer, flash };
        },
      },
      {
        name: 'the match that allowed a MATCHES Flash is over',
        build: async () => {
          const author = await h.member();
          const viewer = await h.member();
          const flash = await h.flash(author, { audience: 'MATCHES' });
          await h.match(author, viewer);
          await h.serve(viewer, flash.id);
          await h.prisma.swipeMatch.deleteMany({
            where: { OR: [{ userAId: author.id }, { userBId: author.id }] },
          });
          return { viewer, flash };
        },
      },
      {
        name: 'the person never opened it: no row at all',
        build: async () => {
          const author = await h.member();
          const flash = await h.flash(author);
          return { viewer: await h.member(), flash };
        },
      },
      {
        name: 'a row marked listed whose file was never served',
        build: async () => {
          const author = await h.member();
          const flash = await h.flash(author);
          const viewer = await h.member();
          await h.prisma.swipeFlashView.create({
            data: { flashId: flash.id, viewerId: viewer.id, listed: true, viewerName: 'x' },
          });
          return { viewer, flash };
        },
      },
      {
        name: 'the author, with a row of their own marked served and listed',
        build: async () => {
          const author = await h.member();
          const flash = await h.flash(author);
          await h.prisma.swipeFlashView.create({
            data: {
              flashId: flash.id,
              viewerId: author.id,
              servedAt: new Date(),
              listed: true,
              viewerName: 'self',
            },
          });
          return { viewer: author, flash };
        },
      },
      {
        name: 'the Flash does not exist',
        build: async () => {
          const viewer = await h.member();
          return { viewer, flash: { id: randomUUID() } as Made };
        },
      },
    ];

    it.each(REFUSED)('refuses with the one 404 and leaves no row: $name', async ({ build }) => {
      const { viewer, flash } = await build();
      const res = await h.react(viewer, flash.id, { kind: 'HEART' });
      expect(res.status).toBe(404);
      // The one 404 of the feature: the body of a Flash that never existed.
      const nothing = await h.react(viewer, randomUUID(), { kind: 'HEART' });
      expect(same(res.body)).toEqual(same(nothing.body));
      expect(await h.reactionRow(flash.id, viewer.id)).toBeNull();
    });

    it('is refused with a 403 to a person who is suspended and a 409 to one who left the rules, and a garbage id is a 404', async () => {
      const { viewer, flash } = await served();
      await h.prisma.swipeProfile.update({
        where: { userId: viewer.id },
        data: { suspendedAt: new Date(), suspensionReason: 't' },
      });
      expect((await h.react(viewer, flash.id, { kind: 'FIRE' })).status).toBe(403);
      const old = await h.member({ terms: 'old-terms' });
      expect((await h.react(old, flash.id, { kind: 'FIRE' })).status).toBe(409);
      const stranger = await h.member({ entered: false });
      expect((await h.react(stranger, flash.id, { kind: 'FIRE' })).status).toBe(409);
      const nameless = await h.member({ nickname: false });
      expect((await h.react(nameless, flash.id, { kind: 'FIRE' })).status).toBe(409);
      const fine = await h.member();
      expect((await h.react(fine, 'garbage', { kind: 'FIRE' })).status).toBe(404);
      for (const who of [old, stranger, nameless, fine]) {
        expect(await h.reactionRow(flash.id, who.id)).toBeNull();
      }
    });

    it('answers 400 to a kind that is not one of the six, after the entry and before the 404', async () => {
      const { viewer, flash } = await served();
      for (const body of [
        undefined,
        {},
        { kind: 'fire' },
        { kind: 'LOVE' },
        { kind: 1 },
        { kind: null },
      ]) {
        const res = await h.react(viewer, flash.id, body);
        expect([body, res.status]).toEqual([body, 400]);
      }
      // The same for a Flash that is not there: the body is looked at first.
      expect((await h.react(viewer, randomUUID(), { kind: 'LOVE' })).status).toBe(400);
      expect(await h.reactionRow(flash.id, viewer.id)).toBeNull();
    });

    it('answers 401 with no session, and 429 over 60 a minute', async () => {
      const { flash } = await served();
      expect(
        (
          await request(h.server())
            .put(`/v1/swipe/flashes/${flash.id}/reaction`)
            .send({ kind: 'FIRE' })
        ).status,
      ).toBe(401);
      const busy = await h.member();
      await h.serve(busy, flash.id);
      const answers = await Promise.all(
        times(61, 0).map(() => h.react(busy, flash.id, { kind: 'FIRE' })),
      );
      expect(answers.filter((res) => res.status === 429)).toHaveLength(1);
      expect(answers.filter((res) => res.status === 204)).toHaveLength(60);
    });

    it('goes with the person and with the Flash', async () => {
      const { flash, people } = await crowd(2);
      await h.react(people[0]!, flash.id, { kind: 'FIRE' });
      await h.react(people[1]!, flash.id, { kind: 'FIRE' });
      await h.prisma.user.delete({ where: { id: people[0]!.id } });
      expect(await h.prisma.swipeFlashReaction.count({ where: { flashId: flash.id } })).toBe(1);
      await h.prisma.swipeFlash.delete({ where: { id: flash.id } });
      expect(await h.prisma.swipeFlashReaction.count({ where: { userId: people[1]!.id } })).toBe(0);
    });
  });

  // ---- Retention: the reactions leave with the views --------------------------------------------------

  describe('what the job takes away when a Flash ends', () => {
    it('deletes the reactions of what ended, whichever way, and keeps the ones of a live Flash', async () => {
      const cells = [
        { data: { status: 'LIVE' as const }, gone: false },
        { data: { status: 'HIDDEN' as const, hiddenCause: 'REPORT' as const }, gone: false },
        { data: { status: 'LIVE' as const, expiresAt: past() }, gone: true },
        {
          data: { status: 'EXPIRED' as const, endReason: 'TEAM' as const, endedAt: new Date() },
          gone: true,
        },
        {
          data: {
            status: 'HELD' as const,
            endReason: 'AUTHOR' as const,
            hiddenCause: 'REPORT' as const,
          },
          gone: true,
        },
        {
          data: {
            status: 'HELD' as const,
            endReason: 'STANDING' as const,
            hiddenCause: 'REPORT' as const,
          },
          gone: true,
        },
        { data: { status: 'HELD' as const, hiddenCause: 'REPORT' as const }, gone: false },
        {
          data: { status: 'EXPIRED' as const, endReason: 'AUTHOR' as const, endedAt: new Date() },
          gone: true,
        },
        {
          data: { status: 'EXPIRED' as const, endReason: 'STANDING' as const, endedAt: new Date() },
          gone: true,
        },
      ];
      const made: { flash: Made; gone: boolean }[] = [];
      for (const cell of cells) {
        const author = await h.member();
        const viewer = await h.member();
        const flash = await h.flash(author, { file: false, ...cell.data });
        await h.prisma.swipeFlashView.create({
          data: { flashId: flash.id, viewerId: viewer.id, servedAt: new Date(), listed: true },
        });
        await h.prisma.swipeFlashReaction.create({
          data: { flashId: flash.id, userId: viewer.id, kind: 'FIRE' },
        });
        made.push({ flash, gone: cell.gone });
      }
      const counts = await life().expireFlashes();
      for (const { flash, gone } of made) {
        const left = await h.prisma.swipeFlashReaction.count({ where: { flashId: flash.id } });
        expect([flash.status, left]).toEqual([flash.status, gone ? 0 : 1]);
      }
      expect(counts.reactions).toBeGreaterThanOrEqual(3);
    });

    it('takes the reactions of a LIVE Flash past its time by that alone, whatever the other phases did', async () => {
      const author = await h.member();
      const viewer = await h.member();
      const flash = await h.flash(author, { file: false, expiresAt: past() });
      await h.prisma.swipeFlashReaction.create({
        data: { flashId: flash.id, userId: viewer.id, kind: 'CLAP' },
      });
      expect(await h.app.get(SwipeFlashLifeRepository).deleteEndedReactions(new Date(), 10)).toBe(
        1,
      );
      expect(await h.reactionRow(flash.id, viewer.id)).toBeNull();
    });

    it('skips a reaction somebody holds, waits for nobody, and takes it on the next run', async () => {
      const author = await h.member();
      const viewer = await h.member();
      const flash = await h.flash(author, {
        file: false,
        status: 'EXPIRED',
        endReason: 'AUTHOR',
        endedAt: new Date(),
      });
      await h.prisma.swipeFlashReaction.create({
        data: { flashId: flash.id, userId: viewer.id, kind: 'EYES' },
      });
      const held = await h.hold(async (tx) => {
        await tx.$queryRaw`SELECT 1 FROM swipe_flash_reactions
          WHERE flash_id = ${flash.id}::uuid AND user_id = ${viewer.id}::uuid FOR UPDATE`;
      });
      await life().expireFlashes();
      expect(await h.reactionRow(flash.id, viewer.id)).not.toBeNull();
      held.release();
      await held.finished;
      await life().expireFlashes();
      expect(await h.reactionRow(flash.id, viewer.id)).toBeNull();
    });

    it('never stops the other phases when the reactions fail, and logs it', async () => {
      const author = await h.member();
      const flash = await h.flash(author, { file: false, expiresAt: past() });
      const failing = vi
        .spyOn(h.app.get(SwipeFlashLifeRepository), 'deleteEndedReactions')
        .mockRejectedValue(new Error('boom'));
      const counts = await life().expireFlashes();
      expect(failing).toHaveBeenCalled();
      expect(counts.ended).toBe(1);
      expect((await h.reload(flash.id))?.status).toBe('EXPIRED');
    });
  });

  // ---- N+1 --------------------------------------------------------------------------------------------

  describe('the number of queries', () => {
    it("the count of my Flashes is limited to my own Flashes in the SQL, so other people's views are never scanned", async () => {
      const author = await h.member();
      await h.flash(author);
      await h.mine(author);
      const spy = vi.spyOn(Client.prototype, 'query');
      try {
        await h.mine(author);
        const texts = spy.mock.calls.map((call) =>
          typeof call[0] === 'string' ? call[0] : (call[0] as { text: string }).text,
        );
        const counting = texts.filter((text) => text.includes('_aggr_count_views'));
        // One read for the live and hidden ones, one for the newest others.
        expect(counting).toHaveLength(2);
        for (const text of counting) {
          expect(text).toMatch(/LEFT JOIN \(SELECT[\s\S]*?"owner_id" = \$\d[\s\S]*?GROUP BY/);
        }
      } finally {
        spy.mockRestore();
      }
    });

    it('the list is read in one repeatable-read snapshot', async () => {
      const { author, flash } = await crowd(1);
      const spy = vi.spyOn(h.prisma, '$transaction');
      try {
        expect((await h.viewers(author, flash.id)).status).toBe(200);
        const options = spy.mock.calls.map((call) => call[1] as { isolationLevel?: string });
        expect(options.map((option) => option?.isolationLevel)).toContain('RepeatableRead');
      } finally {
        spy.mockRestore();
      }
    });

    it('the list asks the same however many people are in it', async () => {
      const author = await h.member();
      const flash = await h.flash(author);
      const add = async (count: number) => {
        for (let i = 0; i < count; i += 1) {
          const viewer = await listedAs(flash, `p${randomUUID().slice(0, 8)}`);
          await h.prisma.swipeFlashReaction.create({
            data: { flashId: flash.id, userId: viewer.id, kind: 'CLAP' },
          });
        }
      };
      await add(2);
      await h.viewers(author, flash.id);
      const few = await statements(() => h.viewers(author, flash.id, '?pageSize=100'));
      await add(30);
      const many = await statements(() => h.viewers(author, flash.id, '?pageSize=100'));
      expect(few).toBeGreaterThan(0);
      expect(many).toBe(few);
      expect((await h.viewers(author, flash.id, '?pageSize=100')).body.items).toHaveLength(32);
    });

    it('my Flashes ask the same however many Flashes and people there are', async () => {
      const author = await h.member();
      const one = await h.flash(author);
      await listedAs(one, 'abel');
      await h.mine(author);
      const few = await statements(() => h.mine(author));
      for (let i = 0; i < 5; i += 1) {
        const more = await h.flash(author, { status: 'LIVE' });
        for (let j = 0; j < 4; j += 1) await listedAs(more, `q${i}${j}`);
      }
      const many = await statements(() => h.mine(author));
      expect(many).toBe(few);
      const items = (await h.mine(author)).body.items as { views: number }[];
      expect(items.map((item) => item.views).toSorted()).toEqual([1, 4, 4, 4, 4, 4]);
    });

    it('the export asks the same however many reactions the person gave', async () => {
      const author = await h.member();
      const mineFor = async (count: number, who: Person) => {
        for (let i = 0; i < count; i += 1) {
          const flash = await h.flash(author);
          await h.serve(who, flash.id);
          await h.react(who, flash.id, { kind: 'FIRE' });
        }
      };
      const warm = await h.member();
      await request(h.server()).get('/v1/auth/me/export').set(warm.auth);
      const first = await h.member();
      await mineFor(1, first);
      const few = await statements(() =>
        request(h.server()).get('/v1/auth/me/export').set(first.auth),
      );
      const second = await h.member();
      await mineFor(6, second);
      const many = await statements(() =>
        request(h.server()).get('/v1/auth/me/export').set(second.auth),
      );
      expect(many).toBe(few);
    });
  });

  describe('private answers', () => {
    it('are carried by the list and the reactions, whatever they answer', async () => {
      const { author, flash, people } = await crowd(1);
      const answers = [
        await h.viewers(author, flash.id),
        await h.viewers(author, randomUUID()),
        await h.viewers(author, flash.id, '?pageSize=101'),
        await h.react(people[0]!, flash.id, { kind: 'FIRE' }),
        await h.react(people[0]!, flash.id, { kind: 'NO' }),
        await h.react(people[0]!, randomUUID(), { kind: 'FIRE' }),
        await h.unreact(people[0]!, flash.id),
        await request(h.server()).get(`/v1/swipe/flashes/${flash.id}/viewers`),
        await request(h.server()).put(`/v1/swipe/flashes/${flash.id}/reaction`),
      ];
      expect(answers.map((res) => res.status)).toEqual([
        200, 404, 400, 204, 400, 404, 204, 401, 401,
      ]);
      for (const res of answers) {
        expect(res.headers['cache-control']).toBe('no-store, private');
        expect(res.headers['x-robots-tag']).toBe('noindex');
        expect(res.headers['referrer-policy']).toBe('no-referrer');
      }
    });
  });

  // ---- The export -------------------------------------------------------------------------------------

  describe('the export', () => {
    it('lists the reactions the person gave, by the Flash`s reference and kind, only for what they can still open', async () => {
      const viewer = await h.member({ seeking: ['MAN'] });
      const author = await h.member({ gender: 'MAN' });
      const reacted = async (data: Parameters<FlashHarness['flash']>[1] = {}, by = author) => {
        const flash = await h.flash(by, data);
        await h.serve(viewer, flash.id);
        await h.react(viewer, flash.id, { kind: 'WOW' });
        return flash;
      };
      const kept = await reacted();
      const once = await reacted({ viewMode: 'ONCE' });
      const hidden = await reacted();
      const ended = await reacted();
      const reportedFlash = await reacted();
      const blockedAuthor = await h.member({ gender: 'MAN' });
      const blocked = await reacted({}, blockedAuthor);
      await h.prisma.swipeFlash.update({ where: { id: hidden.id }, data: { status: 'HIDDEN' } });
      await h.prisma.swipeFlash.update({ where: { id: ended.id }, data: { status: 'EXPIRED' } });
      await h.prisma.swipeFlashView.update({
        where: { flashId_viewerId: { flashId: reportedFlash.id, viewerId: viewer.id } },
        data: { reportedAt: new Date() },
      });
      await h.block(viewer, blockedAuthor);
      const exported = await request(h.server()).get('/v1/auth/me/export').set(viewer.auth);
      expect(exported.status).toBe(200);
      const given = exported.body.swipe.reactionsGiven as Record<string, unknown>[];
      expect(given.map((row) => row.flashRef).toSorted()).toEqual([kept.ref, once.ref].toSorted());
      for (const row of given) {
        expect(Object.keys(row).toSorted()).toEqual(['flashRef', 'kind']);
        expect(row.kind).toBe('WOW');
      }
      const text = JSON.stringify(exported.body.swipe.reactionsGiven);
      for (const row of [hidden, ended, reportedFlash, blocked])
        expect(text).not.toContain(row.ref);
    });

    it('is empty while Flash is closed to the person and whole when it is open, and never says who reacted to theirs', async () => {
      const author = await h.member();
      const flash = await h.flash(author);
      const viewer = await h.member();
      await h.serve(viewer, flash.id);
      await h.react(viewer, flash.id, { kind: 'HEART' });
      const asViewer = async () =>
        (await request(h.server()).get('/v1/auth/me/export').set(viewer.auth)).body.swipe
          .reactionsGiven as unknown[];
      expect(await asViewer()).toHaveLength(1);
      const asAuthor = await request(h.server()).get('/v1/auth/me/export').set(author.auth);
      const text = JSON.stringify(asAuthor.body);
      expect(text).not.toContain(viewer.nickname!);
      expect(text).not.toContain('HEART');
    });
  });
});

import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { mkdir, rm } from 'node:fs/promises';
import { Logger } from '@nestjs/common';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { SwipeFlashViewService } from '../src/modules/swipe/swipe-flash-view.service.js';
import {
  bootFlash,
  same,
  times,
  trayFlashes,
  type FlashHarness,
  type Person,
} from './flash-harness.js';

type Made = Awaited<ReturnType<FlashHarness['flash']>>;

const bodyOf = (body: unknown) =>
  Buffer.isBuffer(body)
    ? (JSON.parse(body.toString()) as Record<string, unknown>)
    : (body as Record<string, unknown>);

interface Case {
  name: string;
  /** Whether the viewer may open the Flash: listed in the circles, opened, shown closed. */
  openable: boolean;
  build: (h: FlashHarness) => Promise<{ viewer: Person; flash: Made }>;
}

const FILTERS_FIT = { seeking: ['MAN' as const] };
const FILTERS_MISS = { seeking: ['WOMAN' as const] };

/** Every way the predicate of "who can open" says yes or no (design 4), each with its own people. */
const CASES: Case[] = [
  {
    name: 'DECK, the viewer filters fit the author',
    openable: true,
    build: async (h) => {
      const viewer = await h.member(FILTERS_FIT);
      const owner = await h.member({ gender: 'MAN' });
      return { viewer, flash: await h.flash(owner) };
    },
  },
  {
    name: 'DECK, the viewer filters do not fit the author',
    openable: false,
    build: async (h) => {
      const viewer = await h.member(FILTERS_MISS);
      const owner = await h.member({ gender: 'MAN' });
      return { viewer, flash: await h.flash(owner) };
    },
  },
  {
    name: 'DECK, the author has a live photo too',
    openable: true,
    build: async (h) => {
      const viewer = await h.member(FILTERS_FIT);
      const owner = await h.member({ gender: 'MAN' });
      await h.prisma.swipePhoto.create({
        data: {
          ref: `P${randomUUID().slice(0, 7).toUpperCase()}`,
          ownerId: owner.id,
          storageKey: `${randomUUID()}.webp`,
          width: 1,
          height: 1,
          hash: 'f0f0f0f00f0f0f0f',
          status: 'LIVE',
        },
      });
      return { viewer, flash: await h.flash(owner) };
    },
  },
  {
    name: 'MATCHES, the two are matched',
    openable: true,
    build: async (h) => {
      const viewer = await h.member();
      const owner = await h.member();
      await h.match(viewer, owner);
      return { viewer, flash: await h.flash(owner, { audience: 'MATCHES' }) };
    },
  },
  {
    name: 'MATCHES, no match',
    openable: false,
    build: async (h) => {
      const viewer = await h.member();
      const owner = await h.member();
      return { viewer, flash: await h.flash(owner, { audience: 'MATCHES' }) };
    },
  },
  {
    name: 'DECK, filters do not fit, also when they are matched (design 4)',
    openable: false,
    build: async (h) => {
      const viewer = await h.member(FILTERS_MISS);
      const owner = await h.member({ gender: 'MAN' });
      await h.match(viewer, owner);
      return { viewer, flash: await h.flash(owner) };
    },
  },
  {
    name: 'MATCHES, matched, the viewer filters do not fit (never applied to MATCHES)',
    openable: true,
    build: async (h) => {
      const viewer = await h.member(FILTERS_MISS);
      const owner = await h.member({ gender: 'MAN' });
      await h.match(viewer, owner);
      return { viewer, flash: await h.flash(owner, { audience: 'MATCHES' }) };
    },
  },
  {
    name: 'blocked by the viewer',
    openable: false,
    build: async (h) => {
      const viewer = await h.member();
      const owner = await h.member();
      await h.block(viewer, owner);
      return { viewer, flash: await h.flash(owner) };
    },
  },
  {
    name: 'blocked by the author',
    openable: false,
    build: async (h) => {
      const viewer = await h.member();
      const owner = await h.member();
      await h.block(owner, viewer);
      return { viewer, flash: await h.flash(owner) };
    },
  },
  {
    name: 'the viewer reported the author from a card, no match',
    openable: false,
    build: async (h) => {
      const viewer = await h.member();
      const owner = await h.member();
      await h.card(viewer, owner);
      return { viewer, flash: await h.flash(owner) };
    },
  },
  {
    name: 'the author reported the viewer from a card, no match',
    openable: false,
    build: async (h) => {
      const viewer = await h.member();
      const owner = await h.member();
      await h.card(owner, viewer);
      return { viewer, flash: await h.flash(owner) };
    },
  },
  {
    name: 'a card report and a match: the match beats it',
    openable: true,
    build: async (h) => {
      const viewer = await h.member();
      const owner = await h.member();
      await h.card(viewer, owner);
      await h.match(viewer, owner);
      return { viewer, flash: await h.flash(owner) };
    },
  },
  {
    name: 'the author is suspended in Swipe',
    openable: false,
    build: async (h) => {
      const viewer = await h.member();
      const owner = await h.member({ suspended: true });
      return { viewer, flash: await h.flash(owner) };
    },
  },
  {
    name: 'the author has a shared suspension in force',
    openable: false,
    build: async (h) => {
      const viewer = await h.member();
      const owner = await h.member();
      await h.prisma.adultSuspension.create({
        data: {
          userId: owner.id,
          category: 'MINOR',
          sourceApp: 'SWIPE',
          reason: 'test',
          until: null,
        },
      });
      return { viewer, flash: await h.flash(owner) };
    },
  },
  {
    name: 'the author account is inactive',
    openable: false,
    build: async (h) => {
      const viewer = await h.member();
      const owner = await h.member({ active: false });
      return { viewer, flash: await h.flash(owner) };
    },
  },
  {
    name: 'the author has no username',
    openable: false,
    build: async (h) => {
      const viewer = await h.member();
      const owner = await h.member({ nickname: false });
      return { viewer, flash: await h.flash(owner) };
    },
  },
  {
    name: 'the author never entered Swipe',
    openable: false,
    build: async (h) => {
      const viewer = await h.member();
      const owner = await h.member({ entered: false });
      return { viewer, flash: await h.flash(owner) };
    },
  },
  {
    name: 'the author is on an older version of the terms (a new version hides nothing)',
    openable: true,
    build: async (h) => {
      const viewer = await h.member();
      const owner = await h.member({ terms: 'old' });
      return { viewer, flash: await h.flash(owner) };
    },
  },
  {
    name: 'LIVE but past its time, with no job',
    openable: false,
    build: async (h) => {
      const viewer = await h.member();
      const owner = await h.member();
      return { viewer, flash: await h.flash(owner, { expiresAt: new Date(Date.now() - 1000) }) };
    },
  },
  ...(['EXPIRED', 'HIDDEN', 'HELD', 'REMOVED'] as const).map((status): Case => ({
    name: `status ${status}`,
    openable: false,
    build: async (h) => {
      const viewer = await h.member();
      const owner = await h.member();
      return { viewer, flash: await h.flash(owner, { status }) };
    },
  })),
  {
    name: 'the viewer reported this Flash',
    openable: false,
    build: async (h) => {
      const viewer = await h.member();
      const owner = await h.member();
      const flash = await h.flash(owner);
      await h.prisma.swipeFlashView.create({
        data: { flashId: flash.id, viewerId: viewer.id, reportedAt: new Date() },
      });
      return { viewer, flash };
    },
  },
  {
    name: 'ONCE, the file was already served to the viewer',
    openable: false,
    build: async (h) => {
      const viewer = await h.member();
      const owner = await h.member();
      const flash = await h.flash(owner, { viewMode: 'ONCE' });
      await h.prisma.swipeFlashView.create({
        data: { flashId: flash.id, viewerId: viewer.id, servedAt: new Date(), listed: true },
      });
      return { viewer, flash };
    },
  },
  {
    name: 'ONCE, matched, the file was already served to the viewer',
    openable: false,
    build: async (h) => {
      const viewer = await h.member();
      const owner = await h.member();
      await h.match(viewer, owner);
      const flash = await h.flash(owner, { viewMode: 'ONCE', audience: 'MATCHES' });
      await h.prisma.swipeFlashView.create({
        data: { flashId: flash.id, viewerId: viewer.id, servedAt: new Date(), listed: true },
      });
      return { viewer, flash };
    },
  },
  {
    name: 'the viewer reported this Flash, and they are matched',
    openable: false,
    build: async (h) => {
      const viewer = await h.member();
      const owner = await h.member();
      await h.match(viewer, owner);
      const flash = await h.flash(owner, { audience: 'MATCHES' });
      await h.prisma.swipeFlashView.create({
        data: { flashId: flash.id, viewerId: viewer.id, reportedAt: new Date() },
      });
      return { viewer, flash };
    },
  },
  {
    name: 'WINDOW, the file was already served to the viewer',
    openable: true,
    build: async (h) => {
      const viewer = await h.member();
      const owner = await h.member();
      const flash = await h.flash(owner);
      await h.prisma.swipeFlashView.create({
        data: { flashId: flash.id, viewerId: viewer.id, servedAt: new Date(), listed: true },
      });
      return { viewer, flash };
    },
  },
];

describe('Flash: opening and serving (e2e)', () => {
  let h: FlashHarness;

  beforeAll(async () => {
    h = await bootFlash();
  });

  afterEach(async () => {
    await h.clean();
  });

  afterAll(async () => {
    await h?.close();
  });

  // ---- Who can open: the circles and the opening are one predicate ----------------------------------

  describe('who can open', () => {
    it.each(CASES)('$name', async ({ build, openable }) => {
      const { viewer, flash } = await build(h);
      const listed = trayFlashes((await h.circles(viewer)).body).some(
        (item) => item.id === flash.id,
      );
      const opened = await h.open(viewer, flash.id);
      const shown = await h.closed(viewer, flash.id);
      // What is listed is what can be opened, and the closed viewer shows exactly that.
      expect({ listed, opened: opened.status, shown: shown.status }).toEqual({
        listed: openable,
        opened: openable ? 200 : 404,
        shown: openable ? 200 : 404,
      });
      // A view that was there before (reported, served) is not given a token by a refusal.
      const row = await h.viewRow(flash.id, viewer.id);
      expect(openable || (row?.tokenHash ?? null) === null).toBe(true);
    });

    it('lists a matched Flash once, marked as from the match, and shows it closed as such', async () => {
      const viewer = await h.member();
      const owner = await h.member();
      const stranger = await h.member();
      await h.match(viewer, owner);
      const matched = await h.flash(owner);
      const others = await h.flash(stranger);
      const items = trayFlashes((await h.circles(viewer)).body);
      expect(items.filter((item) => item.id === matched.id)).toEqual([
        {
          id: matched.id,
          fromMatch: true,
          nickname: owner.nickname,
          verified: false,
          once: false,
          seen: false,
        },
      ]);
      expect(items.find((item) => item.id === others.id)?.fromMatch).toBe(false);
      expect((await h.closed(viewer, matched.id)).body).toMatchObject({ fromMatch: true });
      expect((await h.closed(viewer, others.id)).body).toMatchObject({ fromMatch: false });
    });

    it('lets the author open their own Flash although it is not in their circles', async () => {
      const owner = await h.member();
      const flash = await h.flash(owner, { viewMode: 'ONCE' });
      const listed = trayFlashes((await h.circles(owner)).body).map((i) => i.id);
      expect(listed).not.toContain(flash.id);
      for (let i = 0; i < 2; i += 1) {
        const token = await h.tokenOf(owner, flash.id);
        expect((await h.file(owner, token)).status).toBe(200);
      }
      // Never listed, whatever they open: no name of theirs for anyone to see.
      expect(await h.viewRow(flash.id, owner.id)).toMatchObject({
        listed: false,
        viewerName: null,
        tokenHash: null,
      });
      const shown = await h.closed(owner, flash.id);
      expect(shown.body).toMatchObject({ mine: true, fromMatch: false, seen: true, once: true });
    });

    it('does not let the author open their own Flash once it is hidden, ended or past its time', async () => {
      const owner = await h.member();
      const rows = [
        await h.flash(owner, { status: 'HIDDEN' }),
        await h.flash(owner, { status: 'EXPIRED' }),
        await h.flash(owner, { expiresAt: new Date(Date.now() - 1000) }),
      ];
      for (const row of rows) expect((await h.open(owner, row.id)).status).toBe(404);
    });

    it('lets an author with no username open their own, and nobody else', async () => {
      const owner = await h.member({ nickname: false });
      const other = await h.member({ nickname: false });
      const flash = await h.flash(owner);
      expect((await h.open(owner, flash.id)).status).toBe(200);
      const res = await h.open(other, flash.id);
      expect([res.status, res.body.code]).toEqual([409, 'ACCOUNT_INCOMPLETE']);
      expect((await h.closed(other, flash.id)).status).toBe(409);
    });

    describe('the author looks at their own Flash (GET /swipe/flashes/:id/file, not a view)', () => {
      it('serves the file every time while it is LIVE, whole, never stored, and records no view', async () => {
        const owner = await h.member();
        const viewer = await h.member();
        const flash = await h.flash(owner, { viewMode: 'ONCE' });
        for (let i = 0; i < 3; i += 1) {
          const res = await h.ownFile(owner, flash.id);
          expect(res.status).toBe(200);
          expect(res.headers['content-type']).toContain('image/webp');
          expect(res.headers['cache-control']).toBe('no-store, private');
          expect(Buffer.from(res.body as Buffer).equals(flash.bytes)).toBe(true);
        }
        expect(await h.prisma.swipeFlashView.count({ where: { flashId: flash.id } })).toBe(0);
        expect((await h.reload(flash.id))?.viewCount).toBe(0);
        expect((await h.viewers(owner, flash.id)).body).toMatchObject({ total: 0 });
        // The ONCE Flash is still unspent for everybody else: they open it once, as always.
        const opened = await h.open(viewer, flash.id);
        expect(opened.status).toBe(200);
        const body = opened.body as { token: string };
        expect((await h.file(viewer, body.token)).status).toBe(200);
        expect((await h.open(viewer, flash.id)).status).toBe(404);
        expect((await h.viewers(owner, flash.id)).body).toMatchObject({ total: 1 });
        expect((await h.ownFile(owner, flash.id)).status).toBe(200);
        expect(await h.prisma.swipeFlashView.count({ where: { flashId: flash.id } })).toBe(1);
        expect((await h.reload(flash.id))?.viewCount).toBe(0);
      });

      it('needs no username', async () => {
        const owner = await h.member({ nickname: false });
        const flash = await h.flash(owner);
        expect((await h.ownFile(owner, flash.id)).status).toBe(200);
      });

      it('is a 404 once the Flash is hidden, held, ended, removed, past its time or has no file', async () => {
        const owner = await h.member();
        const rows = [
          await h.flash(owner, { status: 'HIDDEN' }),
          await h.flash(owner, { status: 'HELD' }),
          await h.flash(owner, { status: 'EXPIRED' }),
          await h.flash(owner, { status: 'REMOVED' }),
          await h.flash(owner, { expiresAt: new Date(Date.now() - 1000) }),
          await h.flash(owner, { file: false }),
        ];
        for (const row of rows) expect((await h.ownFile(owner, row.id)).status).toBe(404);
        const live = await h.flash(owner);
        expect((await h.ownFile(owner, live.id)).status).toBe(200);
        await h.del(owner, live.id);
        expect((await h.ownFile(owner, live.id)).status).toBe(404);
      });

      it('is the same empty 404 for somebody else, an unknown id and a garbage id', async () => {
        const owner = await h.member();
        const other = await h.member();
        const flash = await h.flash(owner);
        const answers = [
          await h.ownFile(other, flash.id),
          await h.ownFile(other, randomUUID()),
          await h.ownFile(other, 'garbage'),
        ];
        for (const res of answers) expect(res.status).toBe(404);
        for (const res of answers) expect(same(res.body)).toEqual(same(answers[0]!.body));
        // The author's own answer for the same Flash differs only by being theirs.
        expect((await h.ownFile(owner, flash.id)).status).toBe(200);
        expect(await h.prisma.swipeFlashView.count({ where: { flashId: flash.id } })).toBe(0);
      });

      it('asks the entry gate and takes no HEAD', async () => {
        const gated = [
          [{ entered: false }, 409],
          [{ terms: 'old' }, 409],
          [{ suspended: true }, 403],
          [{ active: false }, 403],
        ] as const;
        for (const [options, status] of gated) {
          const owner = await h.member(options);
          const flash = await h.flash(owner);
          expect((await h.ownFile(owner, flash.id)).status).toBe(status);
        }
        const owner = await h.member();
        const flash = await h.flash(owner);
        const head = await request(h.app.getHttpServer())
          .head(`/v1/swipe/flashes/${flash.id}/file`)
          .set(owner.auth);
        expect(head.status).toBe(404);
        expect(
          (await request(h.app.getHttpServer()).get(`/v1/swipe/flashes/${flash.id}/file`)).status,
        ).toBe(401);
      });
    });

    it.each([
      ['has not entered Swipe', { entered: false }, 409],
      ['is on an older version of the terms', { terms: 'old' }, 409],
      ['is suspended in Swipe', { suspended: true }, 403],
      ['has an inactive account', { active: false }, 403],
    ] as const)(
      'asks the entry of a viewer who %s, as the circles do',
      async (_n, options, code) => {
        const viewer = await h.member(options);
        const owner = await h.member();
        const flash = await h.flash(owner);
        const statuses = [
          (await h.circles(viewer)).status,
          (await h.open(viewer, flash.id)).status,
          (await h.closed(viewer, flash.id)).status,
        ];
        expect(statuses).toEqual([code, code, code]);
        expect(await h.viewRow(flash.id, viewer.id)).toBeNull();
      },
    );

    it('asks the entry of a viewer with a shared suspension in force', async () => {
      const viewer = await h.member();
      const owner = await h.member();
      const flash = await h.flash(owner);
      await h.prisma.adultSuspension.create({
        data: {
          userId: viewer.id,
          category: 'MINOR',
          sourceApp: 'SWIPE',
          reason: 't',
          until: null,
        },
      });
      expect((await h.open(viewer, flash.id)).status).toBe(403);
      expect((await h.closed(viewer, flash.id)).status).toBe(403);
    });

    it('asks a viewer with no username for it before anything says the Flash exists', async () => {
      const viewer = await h.member({ nickname: false });
      const owner = await h.member();
      const flash = await h.flash(owner);
      for (const id of [flash.id, randomUUID(), 'garbage']) {
        const res = await h.open(viewer, id, { ackListed: true });
        expect([res.status, res.body.code]).toEqual([409, 'ACCOUNT_INCOMPLETE']);
        const shown = await h.closed(viewer, id);
        expect([shown.status, shown.body.code]).toEqual([409, 'ACCOUNT_INCOMPLETE']);
      }
      expect(await h.viewRow(flash.id, viewer.id)).toBeNull();
    });
  });

  // ---- The order of the answers --------------------------------------------------------

  describe('the order of the answers', () => {
    it('answers 401 with no session, and the 409 and 403 of the gate before the 400 of the body', async () => {
      const owner = await h.member();
      const flash = await h.flash(owner);
      expect(
        (await request(h.server()).post(`/v1/swipe/flashes/${flash.id}/view`).send({})).status,
      ).toBe(401);
      const old = await h.member({ terms: 'old' });
      const suspended = await h.member({ suspended: true });
      expect((await h.open(old, flash.id, {})).status).toBe(409);
      expect((await h.open(suspended, flash.id, {})).status).toBe(403);
    });

    it('answers 400 to a body that does not say ackListed: true, before the 404 of anything', async () => {
      const viewer = await h.member();
      const owner = await h.member();
      const flash = await h.flash(owner);
      for (const body of [
        undefined,
        {},
        { ackListed: false },
        { ackListed: 'true' },
        { ackListed: 1 },
      ]) {
        expect((await h.openRaw(viewer, flash.id, body)).status).toBe(400);
        // Not even a Flash that does not exist is told apart from one that does.
        expect((await h.openRaw(viewer, randomUUID(), body)).status).toBe(400);
      }
      expect(await h.viewRow(flash.id, viewer.id)).toBeNull();
    });

    it('answers 429 over 120 a minute per route before anything else, the 409 included', async () => {
      const viewer = await h.member({ terms: 'old' });
      const id = randomUUID();
      const statuses: number[] = [];
      for (let i = 0; i < 121; i += 1) statuses.push((await h.open(viewer, id)).status);
      expect(statuses.slice(0, 120)).toEqual(times(120, 409));
      expect(statuses[120]).toBe(429);
    });

    it('lets a person vote 120 times a minute, with no count by the hour', async () => {
      const viewer = await h.member({ terms: 'old' });
      const statuses: number[] = [];
      const resets: number[] = [];
      for (let i = 0; i < 121; i += 1) {
        const answer = await request(h.app.getHttpServer())
          .post('/v1/swipe/votes')
          .set(viewer.auth)
          .send({ photoId: randomUUID(), like: false });
        statuses.push(answer.status);
        resets.push(Number(answer.headers['x-ratelimit-reset']));
      }
      expect(statuses.slice(0, 120)).not.toContain(429);
      expect(resets[0]).toBeLessThanOrEqual(60);
      expect(statuses[120]).toBe(429);
    });

    it('limits the closed view to 60 a minute and the file to 120', async () => {
      const viewer = await h.member();
      const id = randomUUID();
      const closed: number[] = [];
      for (let i = 0; i < 61; i += 1) closed.push((await h.closed(viewer, id)).status);
      expect(closed.slice(0, 60)).toEqual(times(60, 404));
      expect(closed[60]).toBe(429);
      const reader = await h.member();
      const files: number[] = [];
      for (let i = 0; i < 121; i += 1) files.push((await h.file(reader, 'a'.repeat(43))).status);
      expect(files.slice(0, 120)).toEqual(times(120, 404));
      expect(files[120]).toBe(429);
    });

    it('has no count of opens an hour per member: far past the old 60, each open still answers its 404', async () => {
      const viewer = await h.member();
      const service = h.app.get(SwipeFlashViewService);
      const at = new Date();
      for (let i = 0; i < 150; i += 1) {
        await expect(service.open(viewer.id, randomUUID(), true, at)).rejects.toMatchObject({
          status: 404,
        });
      }
    }, 60_000);
  });

  // ---- Opening: the token ------------------------------------------------------------------------------

  describe('the opening and its token', () => {
    it('answers what the viewer needs and keeps only the hash of the token', async () => {
      const viewer = await h.member();
      const owner = await h.member();
      const flash = await h.flash(owner, { viewMode: 'ONCE', width: 7, height: 9 });
      const res = await h.open(viewer, flash.id);
      expect(res.status).toBe(200);
      expect(Object.keys(res.body).toSorted()).toEqual([
        'altText',
        'expiresIn',
        'height',
        'myReaction',
        'once',
        'place',
        'ref',
        'stickers',
        'token',
        'width',
      ]);
      expect(res.body.place).toBeNull();
      expect(res.body).toMatchObject({
        ref: flash.ref,
        expiresIn: 60,
        width: 7,
        height: 9,
        once: true,
      });
      expect(res.body.myReaction).toBeNull();
      const row = await h.viewRow(flash.id, viewer.id);
      expect(res.body.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(row?.tokenHash).toMatch(/^[0-9a-f]{64}$/);
      expect(JSON.stringify(row)).not.toContain(res.body.token);
      // Not listed, not served, and for 60 seconds: whatever time it was read at.
      expect(row).toMatchObject({ listed: false, servedAt: null, viewerName: null });
      const left = row!.tokenExpiresAt!.getTime() - Date.now();
      expect(left).toBeGreaterThan(55_000);
      expect(left).toBeLessThanOrEqual(60_000);
    });

    it('ONCE: a second opening while the token lives is a 404, and it is not renewed', async () => {
      const viewer = await h.member();
      const owner = await h.member();
      const flash = await h.flash(owner, { viewMode: 'ONCE' });
      const token = await h.tokenOf(viewer, flash.id);
      const before = await h.viewRow(flash.id, viewer.id);
      expect((await h.open(viewer, flash.id)).status).toBe(404);
      expect(await h.viewRow(flash.id, viewer.id)).toEqual(before);
      expect((await h.file(viewer, token)).status).toBe(200);
    });

    it('ONCE: a token that ran out without the file being served is replaced, and the old one is dead', async () => {
      const viewer = await h.member();
      const owner = await h.member();
      const flash = await h.flash(owner, { viewMode: 'ONCE' });
      const first = await h.tokenOf(viewer, flash.id);
      await h.prisma.swipeFlashView.update({
        where: { flashId_viewerId: { flashId: flash.id, viewerId: viewer.id } },
        data: { tokenExpiresAt: new Date(Date.now() - 1000) },
      });
      expect((await h.file(viewer, first)).status).toBe(404);
      const second = await h.tokenOf(viewer, flash.id);
      expect(second).not.toBe(first);
      expect((await h.file(viewer, first)).status).toBe(404);
      expect((await h.file(viewer, second)).status).toBe(200);
    });

    it('ONCE: after the file was served every opening is a 404 and the row is as it was', async () => {
      const viewer = await h.member();
      const owner = await h.member();
      const flash = await h.flash(owner, { viewMode: 'ONCE' });
      expect((await h.file(viewer, await h.tokenOf(viewer, flash.id))).status).toBe(200);
      const served = await h.viewRow(flash.id, viewer.id);
      for (let i = 0; i < 3; i += 1) expect((await h.open(viewer, flash.id)).status).toBe(404);
      expect(await h.viewRow(flash.id, viewer.id)).toEqual(served);
    });

    it('WINDOW: an opening at any time gives a new token and kills the old one, served or not', async () => {
      const viewer = await h.member();
      const owner = await h.member();
      const flash = await h.flash(owner);
      const first = await h.tokenOf(viewer, flash.id);
      const second = await h.tokenOf(viewer, flash.id);
      expect((await h.file(viewer, first)).status).toBe(404);
      expect((await h.file(viewer, second)).status).toBe(200);
      const served = await h.viewRow(flash.id, viewer.id);
      const third = await h.tokenOf(viewer, flash.id);
      // After it was served only the token changes: the list and the name stay as they were.
      expect(await h.viewRow(flash.id, viewer.id)).toMatchObject({
        servedAt: served!.servedAt,
        listed: true,
        viewerName: viewer.nickname,
        tokenHash: expect.stringMatching(/^[0-9a-f]{64}$/),
      });
      expect((await h.file(viewer, third)).status).toBe(200);
    });

    it('answers a very long id and a very long token with the one 404, not a 400', async () => {
      const viewer = await h.member();
      const long = 'a'.repeat(200);
      const longer = 'b'.repeat(2000);
      const answers = [
        await h.open(viewer, randomUUID()),
        await h.open(viewer, long),
        await h.closed(viewer, long),
        await h.open(viewer, longer),
        await h.file(viewer, long),
        await h.file(viewer, longer),
      ];
      expect(answers.map((res) => res.status)).toEqual([404, 404, 404, 404, 404, 404]);
      for (const res of answers)
        expect(same(bodyOf(res.body))).toEqual(same(bodyOf(answers[0]!.body)));
    });

    it('answers a Flash that does not exist, a garbage id and one not allowed with one body', async () => {
      const viewer = await h.member();
      const owner = await h.member();
      const hidden = await h.flash(owner, { status: 'HIDDEN' });
      const matches = await h.flash(owner, { audience: 'MATCHES' });
      const blocker = await h.member();
      await h.block(blocker, viewer);
      const blocked = await h.flash(blocker);
      const ended = await h.flash(owner, { expiresAt: new Date(Date.now() - 5000) });
      const ids = [randomUUID(), 'not-a-uuid', hidden.id, matches.id, blocked.id, ended.id];
      const opens = await Promise.all(ids.map((id) => h.open(viewer, id)));
      const shows = await Promise.all(ids.map((id) => h.closed(viewer, id)));
      for (const res of [...opens, ...shows]) {
        expect(res.status).toBe(404);
        expect(same(res.body)).toEqual(same(opens[0]!.body));
      }
    });
  });

  // ---- The file ----------------------------------------------------------------------------------------

  describe('the file', () => {
    it('serves the bytes whole, once, and lists the viewer with the name they opened it with', async () => {
      const viewer = await h.member();
      const owner = await h.member();
      const flash = await h.flash(owner);
      const token = await h.tokenOf(viewer, flash.id);
      const res = await h.file(viewer, token);
      expect(res.status).toBe(200);
      expect(Buffer.compare(res.body as Buffer, flash.bytes)).toBe(0);
      expect(res.headers['content-type']).toBe('image/webp');
      expect(res.headers['content-length']).toBe(String(flash.bytes.length));
      expect(res.headers['accept-ranges']).toBeUndefined();
      const row = await h.viewRow(flash.id, viewer.id);
      expect(row).toMatchObject({
        listed: true,
        viewerName: viewer.nickname,
        tokenHash: null,
        tokenExpiresAt: null,
      });
      expect(row?.servedAt).toBeInstanceOf(Date);
      // Spent: the same URL again is a 404 and changes nothing.
      expect((await h.file(viewer, token)).status).toBe(404);
      expect(await h.viewRow(flash.id, viewer.id)).toEqual(row);
    });

    it('ignores a Range header: the whole file, with a 200', async () => {
      const viewer = await h.member();
      const owner = await h.member();
      const flash = await h.flash(owner);
      const token = await h.tokenOf(viewer, flash.id);
      const res = await request(h.server())
        .get(`/v1/swipe/flash-files/${token}`)
        .set(viewer.auth)
        .set('Range', 'bytes=0-3')
        .buffer(true)
        .parse((r, done) => {
          const chunks: Buffer[] = [];
          r.on('data', (chunk: Buffer) => chunks.push(chunk));
          r.on('end', () => done(null, Buffer.concat(chunks)));
        });
      expect(res.status).toBe(200);
      expect((res.body as Buffer).length).toBe(flash.bytes.length);
    });

    it('answers the same 404 for everything that is not a success, and spends nothing', async () => {
      const viewer = await h.member();
      const stranger = await h.member();
      const owner = await h.member();
      const flash = await h.flash(owner);
      const token = await h.tokenOf(viewer, flash.id);
      const before = await h.viewRow(flash.id, viewer.id);
      const bodies: Record<string, unknown>[] = [];
      const attempts = [
        ['garbage', await h.file(viewer, 'garbage')],
        ['short', await h.file(viewer, 'a'.repeat(42))],
        ['unknown', await h.file(viewer, 'a'.repeat(43))],
        ['foreign', await h.file(stranger, token)],
        ['HEAD', await request(h.server()).head(`/v1/swipe/flash-files/${token}`).set(viewer.auth)],
      ] as const;
      for (const [name, res] of attempts) {
        expect([name, res.status]).toEqual([name, 404]);
        if (name !== 'HEAD') bodies.push(res.body as Record<string, unknown>);
      }
      for (const body of bodies) expect(same(body)).toEqual(same(bodies[0]!));
      // Nothing was spent: the token still serves.
      expect(await h.viewRow(flash.id, viewer.id)).toEqual(before);
      expect((await h.file(viewer, token)).status).toBe(200);
      expect((await h.file(viewer, token)).status).toBe(404);
    });

    it('answers 401 with no session, and a stranger with the right token spends nothing', async () => {
      const viewer = await h.member();
      const owner = await h.member();
      const flash = await h.flash(owner);
      const token = await h.tokenOf(viewer, flash.id);
      expect((await request(h.server()).get(`/v1/swipe/flash-files/${token}`)).status).toBe(401);
      expect((await h.viewRow(flash.id, viewer.id))?.servedAt).toBeNull();
    });

    it('answers 404 and spends nothing when the file is missing on disk or its key is gone', async () => {
      const viewer = await h.member();
      const owner = await h.member();
      const gone = await h.flash(owner);
      const token = await h.tokenOf(viewer, gone.id);
      await h.storage.remove(gone.storageKey);
      expect((await h.file(viewer, token)).status).toBe(404);
      expect(await h.viewRow(gone.id, viewer.id)).toMatchObject({
        servedAt: null,
        listed: false,
        tokenHash: expect.any(String),
      });
      const keyless = await h.flash(owner);
      const keylessToken = await h.tokenOf(viewer, keyless.id);
      await h.prisma.swipeFlash.update({ where: { id: keyless.id }, data: { storageKey: null } });
      expect((await h.file(viewer, keylessToken)).status).toBe(404);
      expect((await h.viewRow(keyless.id, viewer.id))?.servedAt).toBeNull();
    });

    it('answers the same 404 for a file that cannot be read, logs it with no id or token, and spends nothing', async () => {
      const viewer = await h.member();
      const owner = await h.member();
      const flash = await h.flash(owner);
      const token = await h.tokenOf(viewer, flash.id);
      // A directory where the file was: reading it fails with EISDIR, as EIO or EACCES would.
      const path = h.storage.path(flash.storageKey!);
      await rm(path, { force: true });
      await mkdir(path);
      const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      const res = await h.file(viewer, token);
      await rm(path, { recursive: true, force: true });
      expect(res.status).toBe(404);
      expect(same(res.body)).toEqual(same((await h.file(viewer, 'garbage')).body));
      expect(warn).toHaveBeenCalledTimes(1);
      const said = JSON.stringify(warn.mock.calls);
      for (const secret of [token, flash.id, flash.ref, flash.storageKey!, viewer.nickname!]) {
        expect(said).not.toContain(secret);
      }
      expect((await h.viewRow(flash.id, viewer.id))?.servedAt).toBeNull();
      warn.mockRestore();
    });

    it('answers 404 once the token has run out, and the row keeps it for the next opening', async () => {
      const viewer = await h.member();
      const owner = await h.member();
      const flash = await h.flash(owner, { viewMode: 'ONCE' });
      const token = await h.tokenOf(viewer, flash.id);
      await h.prisma.swipeFlashView.update({
        where: { flashId_viewerId: { flashId: flash.id, viewerId: viewer.id } },
        data: { tokenExpiresAt: new Date(Date.now() - 1) },
      });
      expect((await h.file(viewer, token)).status).toBe(404);
      expect((await h.viewRow(flash.id, viewer.id))?.servedAt).toBeNull();
    });

    // Everything that can change between the opening and the file, one by one: the file is not
    // served, nothing is spent, and the row is as the opening left it.
    const CHANGES: {
      name: string;
      change: (c: { viewer: Person; owner: Person; flash: Made }) => Promise<unknown>;
    }[] = [
      { name: 'the viewer blocks the author', change: (c) => h.block(c.viewer, c.owner) },
      { name: 'the author blocks the viewer', change: (c) => h.block(c.owner, c.viewer) },
      {
        name: 'the Flash is hidden',
        change: (c) =>
          h.prisma.swipeFlash.update({ where: { id: c.flash.id }, data: { status: 'HIDDEN' } }),
      },
      {
        name: 'the Flash is held',
        change: (c) =>
          h.prisma.swipeFlash.update({ where: { id: c.flash.id }, data: { status: 'HELD' } }),
      },
      {
        name: 'the Flash is ended',
        change: (c) =>
          h.prisma.swipeFlash.update({ where: { id: c.flash.id }, data: { status: 'EXPIRED' } }),
      },
      {
        name: 'the Flash is removed',
        change: (c) =>
          h.prisma.swipeFlash.update({ where: { id: c.flash.id }, data: { status: 'REMOVED' } }),
      },
      {
        name: 'the time of the Flash passes, with no job',
        change: (c) =>
          h.prisma.swipeFlash.update({
            where: { id: c.flash.id },
            data: { expiresAt: new Date(Date.now() - 1000) },
          }),
      },
      {
        name: 'the author is suspended in Swipe',
        change: (c) =>
          h.prisma.swipeProfile.update({
            where: { userId: c.owner.id },
            data: { suspendedAt: new Date(), suspensionReason: 'test' },
          }),
      },
      {
        name: 'the author gets a shared suspension',
        change: (c) =>
          h.prisma.adultSuspension.create({
            data: {
              userId: c.owner.id,
              category: 'MINOR',
              sourceApp: 'SWIPE',
              reason: 't',
              until: null,
            },
          }),
      },
      {
        name: 'the author account is deactivated',
        change: (c) =>
          h.prisma.user.update({ where: { id: c.owner.id }, data: { isActive: false } }),
      },
      {
        name: 'the author loses the username',
        change: (c) =>
          h.prisma.swipeProfile.update({ where: { userId: c.owner.id }, data: { nickname: null } }),
      },
      {
        name: 'the viewer is suspended in Swipe',
        change: (c) =>
          h.prisma.swipeProfile.update({
            where: { userId: c.viewer.id },
            data: { suspendedAt: new Date(), suspensionReason: 'test' },
          }),
      },
      {
        name: 'the viewer gets a shared suspension',
        change: (c) =>
          h.prisma.adultSuspension.create({
            data: {
              userId: c.viewer.id,
              category: 'MINOR',
              sourceApp: 'SWIPE',
              reason: 't',
              until: null,
            },
          }),
      },
      {
        name: 'the viewer account is deactivated',
        change: (c) =>
          h.prisma.user.update({ where: { id: c.viewer.id }, data: { isActive: false } }),
      },
      {
        name: 'the viewer is on a new version of the terms',
        change: (c) =>
          h.prisma.swipeProfile.update({
            where: { userId: c.viewer.id },
            data: { termsVersion: 'newer' },
          }),
      },
      {
        name: 'the viewer loses the username',
        change: (c) =>
          h.prisma.swipeProfile.update({
            where: { userId: c.viewer.id },
            data: { nickname: null },
          }),
      },
      {
        name: 'the viewer reports the Flash',
        change: (c) =>
          h.prisma.swipeFlashView.update({
            where: { flashId_viewerId: { flashId: c.flash.id, viewerId: c.viewer.id } },
            data: { reportedAt: new Date() },
          }),
      },
      {
        name: 'the viewer filters stop fitting the author',
        change: (c) =>
          h.prisma.swipeProfile.update({
            where: { userId: c.viewer.id },
            data: { seeking: ['WOMAN'] },
          }),
      },
      {
        name: 'the viewer reports the author from a card, with no match',
        change: (c) => h.card(c.viewer, c.owner),
      },
      {
        name: 'the author reports the viewer from a card, with no match',
        change: (c) => h.card(c.owner, c.viewer),
      },
    ];

    it.each(CHANGES)(
      'is not served when $name between the token and the file',
      async ({ change }) => {
        const viewer = await h.member({ seeking: ['MAN'] });
        const owner = await h.member({ gender: 'MAN' });
        const flash = await h.flash(owner);
        const token = await h.tokenOf(viewer, flash.id);
        const before = await h.viewRow(flash.id, viewer.id);
        await change({ viewer, owner, flash });
        const res = await h.file(viewer, token);
        expect(res.status).toBe(404);
        expect(await h.viewRow(flash.id, viewer.id)).toEqual(
          // A change of the view itself (a report) is the only difference from before.
          expect.objectContaining({ servedAt: null, listed: false, tokenHash: before!.tokenHash }),
        );
      },
    );

    it('is not served when the match that allowed a MATCHES Flash ends between the token and the file', async () => {
      const viewer = await h.member();
      const owner = await h.member();
      const matched = await h.match(viewer, owner);
      const flash = await h.flash(owner, { audience: 'MATCHES' });
      const token = await h.tokenOf(viewer, flash.id);
      await h.prisma.swipeMatch.delete({ where: { id: matched.id } });
      expect((await h.file(viewer, token)).status).toBe(404);
      expect((await h.viewRow(flash.id, viewer.id))?.servedAt).toBeNull();
    });
  });

  // ---- The name the viewer opens it with -------------------------------------------------------------

  describe('the name and the list', () => {
    it('keeps the name they were listed with when they rename, also on a new opening', async () => {
      const viewer = await h.member();
      const owner = await h.member();
      const flash = await h.flash(owner);
      await h.file(viewer, await h.tokenOf(viewer, flash.id));
      const first = viewer.nickname;
      await h.prisma.swipeProfile.update({
        where: { userId: viewer.id },
        data: { nickname: `${first}x` },
      });
      expect((await h.viewRow(flash.id, viewer.id))?.viewerName).toBe(first);
      // Still listed: a new opening of a WINDOW Flash changes nothing of the list.
      await h.file(viewer, await h.tokenOf(viewer, flash.id));
      expect(await h.viewRow(flash.id, viewer.id)).toMatchObject({
        viewerName: first,
        listed: true,
      });
    });

    it('takes the name they have now when they were taken off the list, and are listed again', async () => {
      const viewer = await h.member();
      const owner = await h.member();
      const flash = await h.flash(owner);
      await h.file(viewer, await h.tokenOf(viewer, flash.id));
      const first = viewer.nickname;
      await h.prisma.swipeProfile.update({
        where: { userId: viewer.id },
        data: { nickname: `${first}x` },
      });
      await h.prisma.swipeFlashView.update({
        where: { flashId_viewerId: { flashId: flash.id, viewerId: viewer.id } },
        data: { listed: false },
      });
      await h.file(viewer, await h.tokenOf(viewer, flash.id));
      expect(await h.viewRow(flash.id, viewer.id)).toMatchObject({
        viewerName: `${first}x`,
        listed: true,
      });
    });

    it('keeps the time of the first serve when the same person is served again', async () => {
      const viewer = await h.member();
      const owner = await h.member();
      const flash = await h.flash(owner);
      await h.file(viewer, await h.tokenOf(viewer, flash.id));
      const first = (await h.viewRow(flash.id, viewer.id))?.servedAt;
      await h.prisma.swipeFlashView.update({
        where: { flashId_viewerId: { flashId: flash.id, viewerId: viewer.id } },
        data: { servedAt: new Date(Date.now() - 5 * 60_000) },
      });
      const earlier = (await h.viewRow(flash.id, viewer.id))?.servedAt;
      await h.file(viewer, await h.tokenOf(viewer, flash.id));
      expect(first).toBeInstanceOf(Date);
      expect((await h.viewRow(flash.id, viewer.id))?.servedAt).toEqual(earlier);
    });

    it('lists a viewer again on a new opening of a WINDOW Flash whose row was unlisted', async () => {
      const viewer = await h.member();
      const owner = await h.member();
      const flash = await h.flash(owner);
      await h.file(viewer, await h.tokenOf(viewer, flash.id));
      await h.prisma.swipeFlashView.update({
        where: { flashId_viewerId: { flashId: flash.id, viewerId: viewer.id } },
        data: { listed: false },
      });
      await h.file(viewer, await h.tokenOf(viewer, flash.id));
      expect((await h.viewRow(flash.id, viewer.id))?.listed).toBe(true);
    });

    it('shows `seen` in the circles after the file was served, and an ONCE one is no longer there', async () => {
      const country = await h.newCountry();
      const viewer = await h.member({ country, onlyCountry: true });
      const owner = await h.member({ country });
      const window = await h.flash(owner);
      const once = await h.flash(owner, { viewMode: 'ONCE' });
      const seenOf = async () =>
        Object.fromEntries(
          trayFlashes((await h.circles(viewer)).body).map((item) => [item.id, item.seen]),
        );
      expect(await seenOf()).toEqual({ [window.id]: false, [once.id]: false });
      // An opening that was not served is not "seen".
      await h.tokenOf(viewer, window.id);
      expect(await seenOf()).toEqual({ [window.id]: false, [once.id]: false });
      await h.file(viewer, await h.tokenOf(viewer, window.id));
      await h.file(viewer, await h.tokenOf(viewer, once.id));
      expect(await seenOf()).toEqual({ [window.id]: true });
      const shown = await h.closed(viewer, window.id);
      expect(shown.body).toMatchObject({ seen: true, mine: false, once: false });
    });

    it('goes with either account: the views are deleted with the viewer and with the author', async () => {
      const viewer = await h.member();
      const other = await h.member();
      const owner = await h.member();
      const flash = await h.flash(owner);
      await h.file(viewer, await h.tokenOf(viewer, flash.id));
      await h.file(other, await h.tokenOf(other, flash.id));
      await h.prisma.user.delete({ where: { id: viewer.id } });
      expect(await h.prisma.swipeFlashView.count({ where: { flashId: flash.id } })).toBe(1);
      await h.prisma.user.delete({ where: { id: owner.id } });
      expect(await h.prisma.swipeFlashView.count({ where: { flashId: flash.id } })).toBe(0);
    });
  });

  // ---- Headers -----------------------------------------------------------------------------------------

  describe('private answers', () => {
    const PRIVATE = {
      'cache-control': 'no-store, private',
      'x-robots-tag': 'noindex',
      'referrer-policy': 'no-referrer',
    };

    it('carries them on every Flash answer, the guards and the errors included', async () => {
      const viewer = await h.member();
      const owner = await h.member();
      const flash = await h.flash(owner);
      const token = await h.tokenOf(viewer, flash.id);
      const answers = [
        await h.circles(viewer),
        await h.closed(viewer, flash.id),
        await h.open(viewer, flash.id),
        await h.open(viewer, randomUUID()),
        await h.file(viewer, token),
        await h.file(viewer, token),
        await h.file(viewer, 'garbage'),
        await request(h.server()).get('/v1/swipe/flashes'),
        await request(h.server()).post(`/v1/swipe/flashes/${flash.id}/view`).send({}),
        await request(h.server()).get(`/v1/swipe/flash-files/${token}`),
        await request(h.server()).get('/v1/SWIPE/Flashes/mine').set(viewer.auth),
      ];
      for (const res of answers) {
        for (const [name, value] of Object.entries(PRIVATE)) {
          expect([res.status, name, res.headers[name]]).toEqual([res.status, name, value]);
        }
      }
    });

    it('carries them on a 404 and when the throttle answers', async () => {
      const viewer = await h.member();
      const off = await h.open(viewer, randomUUID());
      expect(off.status).toBe(404);
      expect(off.headers['cache-control']).toBe('no-store, private');
      let last = off;
      for (let i = 0; i < 121; i += 1) last = await h.open(viewer, randomUUID(), {});
      expect(last.status).toBe(429);
      for (const [name, value] of Object.entries(PRIVATE)) expect(last.headers[name]).toBe(value);
    });

    it('does not put them on what is not Flash', async () => {
      const viewer = await h.member();
      const res = await request(h.server()).get('/v1/swipe/push').set(viewer.auth);
      expect(res.headers['x-robots-tag']).toBeUndefined();
    });
  });

  // ---- The export --------------------------------------------------------------------------------------

  describe('the export', () => {
    it('lists what the person opened and can still open, an ONCE one seen included, and nothing else', async () => {
      const viewer = await h.member({ seeking: ['MAN'] });
      const author = await h.member({ gender: 'MAN', nickname: true });
      const kept = await h.flash(author);
      const once = await h.flash(author, { viewMode: 'ONCE', audience: 'DECK' });
      const hidden = await h.flash(author);
      const ended = await h.flash(author);
      const blockedAuthor = await h.member({ gender: 'MAN' });
      const blocked = await h.flash(blockedAuthor);
      const unopened = await h.flash(author);
      const unserved = await h.flash(author);
      await h.tokenOf(viewer, unserved.id);
      const own = await h.flash(viewer);
      for (const row of [kept, once, hidden, ended, blocked, own]) {
        await h.file(viewer, await h.tokenOf(viewer, row.id));
      }
      await h.prisma.swipeFlash.update({ where: { id: hidden.id }, data: { status: 'HIDDEN' } });
      await h.prisma.swipeFlash.update({ where: { id: ended.id }, data: { status: 'EXPIRED' } });
      await h.block(viewer, blockedAuthor);
      const exported = await request(h.server()).get('/v1/auth/me/export').set(viewer.auth);
      expect(exported.status).toBe(200);
      const opened = exported.body.swipe.flashesOpened as Record<string, unknown>[];
      expect(opened.map((row) => row.ref).toSorted()).toEqual([kept.ref, once.ref].toSorted());
      for (const row of opened) {
        expect(Object.keys(row).toSorted()).toEqual([
          'audience',
          'author',
          'openedAs',
          'ref',
          'viewMode',
        ]);
        expect(row).toMatchObject({ author: author.nickname, openedAs: viewer.nickname });
      }
      const text = JSON.stringify(exported.body);
      for (const row of [hidden, ended, blocked, unopened, unserved]) {
        expect(text).not.toContain(row.ref);
      }
      // Their own is in "flashes", not in what they opened.
      expect(opened.map((row) => row.ref)).not.toContain(own.ref);
      expect(text).not.toContain('tokenHash');
    });

    it('lists what the person opened', async () => {
      const author = await h.member();
      const flash = await h.flash(author);
      const viewer = await h.member();
      await h.file(viewer, await h.tokenOf(viewer, flash.id));
      const res = await request(h.server()).get('/v1/auth/me/export').set(viewer.auth);
      expect(res.body.swipe.flashesOpened as unknown[]).toHaveLength(1);
    });

    it('never says who opened the Flashes of the person', async () => {
      const author = await h.member();
      const viewer = await h.member();
      const flash = await h.flash(author);
      await h.file(viewer, await h.tokenOf(viewer, flash.id));
      const exported = await request(h.server()).get('/v1/auth/me/export').set(author.auth);
      const text = JSON.stringify(exported.body);
      expect(text).not.toContain(viewer.nickname!);
      expect(text).not.toContain('openedAs');
    });
  });
});

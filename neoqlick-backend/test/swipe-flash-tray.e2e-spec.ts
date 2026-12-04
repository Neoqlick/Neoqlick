import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { SwipeStorage } from '../src/modules/swipe/swipe.storage.js';
import { bootFlash, HOUR, type FlashHarness, type Person } from './flash-harness.js';

interface TrayPerson {
  nickname: string | null;
  verified: boolean;
  fromMatch: boolean;
  photoId: string | null;
  unseen: number;
  ageHours: number;
  flashes: { id: string; once: boolean; seen: boolean; ageHours: number }[];
}

interface Tray {
  items: {
    id: string;
    nickname: string | null;
    fromMatch: boolean;
    once: boolean;
    seen: boolean;
  }[];
  people: TrayPerson[];
  mine: { photoId: string | null; nickname: string | null; live: number };
}

const nicknames = (body: Tray) => body.people.map((person) => person.nickname);
const flashIds = (body: Tray) => body.people.flatMap((person) => person.flashes.map((f) => f.id));

const ago = (hours: number) => new Date(Date.now() - hours * HOUR);

/**
 * `people` and `mine` of `GET /swipe/flashes` (6.2.1.18), end to end against the real database:
 * the grouping per author, the order, the caps, the photo, what is never counted, `ONCE` against
 * `WINDOW`, the caller's own circle and `items` as it always was.
 */
describe('Flash tray: people and mine of GET /swipe/flashes (e2e)', () => {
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

  /** A viewer who sees only the people of a country of their own, and authors of that country. */
  async function world() {
    const country = await h.newCountry();
    const viewer = await h.member({ country, onlyCountry: true });
    const author = (extra: Parameters<FlashHarness['member']>[0] = {}) =>
      h.member({ country, ...extra });
    return { country, viewer, author };
  }

  const tray = async (who: Person): Promise<Tray> => {
    const res = await h.circles(who);
    expect(res.status).toBe(200);
    return res.body as Tray;
  };

  /** The viewer was served this Flash (`seen`), without going through the opening. */
  const serveRow = (viewer: Person, flashId: string) =>
    h.prisma.swipeFlashView.create({
      data: { flashId, viewerId: viewer.id, servedAt: new Date(), listed: true, viewerName: 'x' },
    });

  const photo = async (owner: Person, extra: Record<string, unknown> = {}) => {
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
  };

  // ---- Grouping, the order and the caps ---------------------------------------------------------------

  describe('grouping per author', () => {
    it('puts the Flashes of one author in one person, oldest first, with the whole hours', async () => {
      const { viewer, author } = await world();
      const a = await author();
      const newest = await h.flash(a, { createdAt: ago(1) });
      const oldest = await h.flash(a, { createdAt: ago(5.5) });
      const middle = await h.flash(a, { createdAt: ago(3) });
      const body = await tray(viewer);
      expect(body.people).toEqual([
        {
          nickname: a.nickname,
          verified: false,
          fromMatch: false,
          photoId: null,
          unseen: 3,
          ageHours: 1,
          flashes: [
            { id: oldest.id, once: false, seen: false, ageHours: 5 },
            { id: middle.id, once: false, seen: false, ageHours: 3 },
            { id: newest.id, once: false, seen: false, ageHours: 1 },
          ],
        },
      ]);
    });

    it('says 0 for under an hour and never sends an exact time', async () => {
      const { viewer, author } = await world();
      await h.flash(await author(), { createdAt: new Date(Date.now() - 59 * 60_000) });
      const body = await tray(viewer);
      expect(body.people[0]!.ageHours).toBe(0);
      expect(body.people[0]!.flashes[0]!.ageHours).toBe(0);
    });

    it('carries the real verification badge', async () => {
      const { viewer, author } = await world();
      const a = await author();
      await h.prisma.adultVerification.create({
        data: { userId: a.id, status: 'APPROVED' },
      });
      await h.flash(a);
      expect((await tray(viewer)).people[0]!.verified).toBe(true);
    });

    it('lists no author id, no file key, no time of a view and no person id', async () => {
      const { viewer, author } = await world();
      const a = await author();
      const flash = await h.flash(a);
      await photo(a);
      const res = await h.circles(viewer);
      const text = JSON.stringify(res.body);
      expect(text).not.toContain(a.id);
      expect(text).not.toContain(viewer.id);
      expect(text).not.toContain(flash.storageKey!);
      expect(text).not.toMatch(
        /servedAt|createdAt|expiresAt|ownerId|viewerId|storageKey|tokenHash/,
      );
      expect(Object.keys(res.body.people[0]).toSorted()).toEqual(
        [
          'ageHours',
          'flashes',
          'fromMatch',
          'nickname',
          'photoId',
          'unseen',
          'verified',
        ].toSorted(),
      );
      expect(Object.keys(res.body.people[0].flashes[0]).toSorted()).toEqual([
        'ageHours',
        'id',
        'once',
        'seen',
      ]);
      expect(Object.keys(res.body.mine).toSorted()).toEqual(['live', 'nickname', 'photoId']);
    });
  });

  describe('the order', () => {
    it('is unseen first, then seen; matches first inside each; then the newest Flash first', async () => {
      const { viewer, author } = await world();
      const matchUnseen = await author();
      const unseenNew = await author();
      const unseenOld = await author();
      const matchSeen = await author();
      const seenNew = await author();
      const seenOld = await author();
      for (const m of [matchUnseen, matchSeen]) await h.match(viewer, m);
      await h.flash(matchUnseen, { createdAt: ago(20) });
      await h.flash(unseenNew, { createdAt: ago(1) });
      await h.flash(unseenOld, { createdAt: ago(9) });
      const matchSeenFlash = await h.flash(matchSeen, { createdAt: ago(0.5) });
      const seenNewFlash = await h.flash(seenNew, { createdAt: ago(2) });
      const seenOldFlash = await h.flash(seenOld, { createdAt: ago(8) });
      for (const f of [matchSeenFlash, seenNewFlash, seenOldFlash]) await serveRow(viewer, f.id);
      const body = await tray(viewer);
      expect(nicknames(body)).toEqual(
        [matchUnseen, unseenNew, unseenOld, matchSeen, seenNew, seenOld].map((p) => p.nickname),
      );
      expect(body.people.map((p) => [p.fromMatch, p.unseen > 0])).toEqual([
        [true, true],
        [false, true],
        [false, true],
        [true, false],
        [false, false],
        [false, false],
      ]);
    });

    it('orders by the newest Flash of the person, not the oldest', async () => {
      const { viewer, author } = await world();
      const a = await author();
      const b = await author();
      await h.flash(a, { createdAt: ago(20) });
      await h.flash(a, { createdAt: ago(1) });
      await h.flash(b, { createdAt: ago(5) });
      expect(nicknames(await tray(viewer))).toEqual([a.nickname, b.nickname]);
    });

    it('keeps a person with one seen and one unseen Flash in the unseen block', async () => {
      const { viewer, author } = await world();
      const mixed = await author();
      const unseenOnly = await author();
      const seenFlash = await h.flash(mixed, { createdAt: ago(10) });
      await h.flash(mixed, { createdAt: ago(9) });
      await h.flash(unseenOnly, { createdAt: ago(1) });
      const allSeen = await author();
      const f = await h.flash(allSeen, { createdAt: ago(0.2) });
      await serveRow(viewer, f.id);
      await serveRow(viewer, seenFlash.id);
      const body = await tray(viewer);
      expect(nicknames(body)).toEqual([unseenOnly.nickname, mixed.nickname, allSeen.nickname]);
      const person = body.people[1]!;
      expect(person.unseen).toBe(1);
      expect(person.flashes.map((x) => x.seen)).toEqual([true, false]);
    });

    it('moves a person to the seen block after every Flash of theirs was served', async () => {
      const { viewer, author } = await world();
      const a = await author();
      const b = await author();
      const fa = await h.flash(a, { createdAt: ago(1) });
      await h.flash(b, { createdAt: ago(5) });
      expect(nicknames(await tray(viewer))).toEqual([a.nickname, b.nickname]);
      await h.serve(viewer, fa.id);
      expect(nicknames(await tray(viewer))).toEqual([b.nickname, a.nickname]);
    });
  });

  describe('the caps', () => {
    it('lists at most 30 people, the unseen and the newest first', async () => {
      const { viewer, author } = await world();
      const made: Person[] = [];
      for (let i = 0; i < 32; i += 1) {
        const a = await author();
        made.push(a);
        await h.flash(a, { createdAt: ago(2 + i * 0.5) });
      }
      const body = await tray(viewer);
      expect(body.people).toHaveLength(30);
      // `items` stays at its own 30 Flashes.
      expect(body.items).toHaveLength(30);
      expect(nicknames(body)).toEqual(made.slice(0, 30).map((p) => p.nickname));
    });

    it('lists at most 3 Flashes of a person: the newest 3, oldest first', async () => {
      const { viewer, author } = await world();
      const a = await author();
      // The limit of 3 live Flashes is the publisher's rule; the database can hold more.
      const four = [
        await h.flash(a, { createdAt: ago(8) }),
        await h.flash(a, { createdAt: ago(6) }),
        await h.flash(a, { createdAt: ago(4) }),
        await h.flash(a, { createdAt: ago(2) }),
      ];
      const body = await tray(viewer);
      expect(body.people).toHaveLength(1);
      expect(body.people[0]!.flashes.map((f) => f.id)).toEqual(four.slice(1).map((f) => f.id));
      expect(body.people[0]!.unseen).toBe(3);
    });
  });

  describe('the block follows the Flashes that are returned', () => {
    it('puts an author with 4 live Flashes, the unseen one beyond the cap, in the seen block with unseen 0', async () => {
      const { viewer, author } = await world();
      const racer = await author();
      const fresh = await author();
      // The oldest is the only unseen one and falls outside the 3 returned.
      const oldest = await h.flash(racer, { createdAt: ago(9) });
      for (const hours of [4, 3, 2]) {
        await serveRow(viewer, (await h.flash(racer, { createdAt: ago(hours) })).id);
      }
      await h.flash(fresh, { createdAt: ago(30) });
      const body = await tray(viewer);
      expect(nicknames(body)).toEqual([fresh.nickname, racer.nickname]);
      expect(body.people.map((p) => p.unseen)).toEqual([1, 0]);
      expect(flashIds(body)).not.toContain(oldest.id);
    });

    it('puts an author whose visible Flashes are all seen, with a newer HIDDEN or HELD one, in the seen block', async () => {
      const { viewer, author } = await world();
      const quiet = await author();
      const fresh = await author();
      await serveRow(viewer, (await h.flash(quiet, { createdAt: ago(6) })).id);
      await h.flash(quiet, { createdAt: ago(0.5), status: 'HIDDEN' });
      await h.flash(quiet, { createdAt: ago(0.4), status: 'HELD' });
      await h.flash(fresh, { createdAt: ago(20) });
      const body = await tray(viewer);
      expect(nicknames(body)).toEqual([fresh.nickname, quiet.nickname]);
      expect(body.people[1]).toMatchObject({ unseen: 0, ageHours: 6 });
    });

    it('leaves out a match whose DECK Flash is outside the viewer filters, and keeps their MATCHES one', async () => {
      const { viewer, author } = await world();
      const far = await h.member({ country: await h.newCountry() });
      await h.match(viewer, far);
      await h.flash(far, { audience: 'DECK' });
      expect((await tray(viewer)).people).toEqual([]);
      const kept = await h.flash(far, { audience: 'MATCHES' });
      const body = await tray(viewer);
      expect(flashIds(body)).toEqual([kept.id]);
      expect(body.items.map((item) => item.id)).toEqual([kept.id]);
      void author;
    });
  });

  // ---- The photo ---------------------------------------------------------------------------------------

  describe('the photo of the person', () => {
    it('is the first LIVE public photo (newest first), and null with none', async () => {
      const { viewer, author } = await world();
      const withPhotos = await author();
      const bare = await author();
      await h.flash(withPhotos, { createdAt: ago(1) });
      await h.flash(bare, { createdAt: ago(2) });
      await photo(withPhotos, { createdAt: ago(10) });
      const newest = await photo(withPhotos, { createdAt: ago(5) });
      const body = await tray(viewer);
      expect(body.people.map((p) => p.photoId)).toEqual([newest.id, null]);
    });

    it.each([
      ['not LIVE', { status: 'HIDDEN' }],
      ['an album photo', { inAlbum: true }],
      ['deleted by the owner', { deletedAt: new Date() }],
    ])('never takes a photo that is %s', async (_name, extra) => {
      const { viewer, author } = await world();
      const a = await author();
      await h.flash(a);
      const good = await photo(a, { createdAt: ago(20) });
      await photo(a, { createdAt: ago(1), ...extra });
      expect((await tray(viewer)).people[0]!.photoId).toBe(good.id);
    });

    it('gives the same id with the photo-blur switch on: the file route and the website do the blur', async () => {
      const { viewer, author } = await world();
      const a = await author();
      await h.flash(a);
      const p = await photo(a);
      const before = (await tray(viewer)).people[0]!.photoId;
      await h.prisma.swipeProfile.update({
        where: { userId: viewer.id },
        data: { blurPhotos: true },
      });
      const after = await tray(viewer);
      expect([before, after.people[0]!.photoId]).toEqual([p.id, p.id]);
      expect(JSON.stringify(after)).not.toMatch(/blur/i);
    });

    it('is a photo the file route shows to the viewer, and 404 once the author is blocked', async () => {
      const { viewer, author } = await world();
      const a = await author();
      await h.flash(a);
      const p = await photo(a);
      const body = await tray(viewer);
      const file = () =>
        import('supertest').then(({ default: request }) =>
          request(h.server()).get(`/v1/swipe/photos/${p.id}/file`).set(viewer.auth),
        );
      expect(body.people[0]!.photoId).toBe(p.id);
      expect((await file()).status).toBe(200);
      await h.block(viewer, a);
      expect((await tray(viewer)).people).toEqual([]);
      expect((await file()).status).toBe(404);
    });
  });

  // ---- What is never counted or revealed --------------------------------------------------------------

  describe('what the viewer may not open is never counted or revealed', () => {
    type Build = (w: Awaited<ReturnType<typeof world>>) => Promise<void>;

    /** Each one hides ONE Flash of an author who also has a visible one: no leak in `unseen`. */
    const HIDDEN: [string, Build][] = [
      [
        'hidden by the team',
        async (w) => void (await h.flash(await w.author(), { status: 'HIDDEN' })),
      ],
      ['held', async (w) => void (await h.flash(await w.author(), { status: 'HELD' }))],
      ['ended', async (w) => void (await h.flash(await w.author(), { status: 'EXPIRED' }))],
      [
        'past its time but not yet ended',
        async (w) => void (await h.flash(await w.author(), { expiresAt: ago(0.1) })),
      ],
      [
        'for matches only, from a stranger',
        async (w) => void (await h.flash(await w.author(), { audience: 'MATCHES' })),
      ],
      [
        'of an author the viewer blocked',
        async (w) => {
          const a = await w.author();
          await h.flash(a);
          await h.block(w.viewer, a);
        },
      ],
      [
        'of an author who blocked the viewer',
        async (w) => {
          const a = await w.author();
          await h.flash(a);
          await h.block(a, w.viewer);
        },
      ],
      [
        'of an author the viewer reported from a card',
        async (w) => {
          const a = await w.author();
          await h.flash(a);
          await h.card(w.viewer, a);
        },
      ],
      [
        'of an author who reported the viewer from a card',
        async (w) => {
          const a = await w.author();
          await h.flash(a);
          await h.card(a, w.viewer);
        },
      ],
      [
        'of an author in another country (out of the viewer filter)',
        async (w) => {
          const other = await h.member({ country: await h.newCountry() });
          await h.flash(other);
          void w;
        },
      ],
      [
        'of an author suspended in Swipe',
        async (w) => void (await h.flash(await w.author({ suspended: true }))),
      ],
      [
        'of a deactivated account',
        async (w) => void (await h.flash(await w.author({ active: false }))),
      ],
      [
        'of an author with no nickname',
        async (w) => void (await h.flash(await w.author({ nickname: false }))),
      ],
      [
        'the viewer reported from the viewer',
        async (w) => {
          const a = await w.author();
          const f = await h.flash(a);
          await h.prisma.swipeFlashView.create({
            data: { flashId: f.id, viewerId: w.viewer.id, reportedAt: new Date() },
          });
        },
      ],
    ];

    it.each(HIDDEN)('a Flash %s is absent and the same as in items', async (_name, build) => {
      const w = await world();
      await build(w);
      const visibleAuthor = await w.author();
      const visible = await h.flash(visibleAuthor);
      const body = await tray(w.viewer);
      expect(flashIds(body)).toEqual([visible.id]);
      expect(body.items.map((item) => item.id)).toEqual([visible.id]);
    });

    it('a hidden Flash next to a visible one of the same author is not counted', async () => {
      const w = await world();
      const a = await w.author();
      const visible = await h.flash(a, { createdAt: ago(3) });
      // The same author's other Flash, in each of the states that take it away.
      await h.flash(a, { createdAt: ago(1), status: 'HIDDEN' });
      await h.flash(a, { createdAt: ago(1), status: 'HELD' });
      await h.flash(a, { createdAt: ago(1), status: 'EXPIRED' });
      await h.flash(a, { createdAt: ago(1), audience: 'MATCHES' });
      const body = await tray(w.viewer);
      const person = body.people.find((p) => p.nickname === a.nickname)!;
      expect(person.flashes.map((f) => f.id)).toEqual([visible.id]);
      expect(person.unseen).toBe(1);
      // The newest of the author is the visible one: a hidden newer Flash leaves no trace.
      expect(person.ageHours).toBe(3);
    });

    it('has a person with only a hidden Flash absent, with no circle of any kind', async () => {
      const { viewer, author } = await world();
      await h.flash(await author(), { status: 'HIDDEN' });
      const body = await tray(viewer);
      expect(body.people).toEqual([]);
      expect(body.items).toEqual([]);
    });

    it('drops a person from the tray on the next read once they lose standing', async () => {
      const { viewer, author } = await world();
      const a = await author();
      await h.flash(a);
      expect((await tray(viewer)).people).toHaveLength(1);
      await h.prisma.swipeProfile.update({
        where: { userId: a.id },
        data: { suspendedAt: new Date(), suspensionReason: 'test' },
      });
      const body = await tray(viewer);
      expect(body.people).toEqual([]);
      expect(body.items).toEqual([]);
    });

    it('shows a match whose Flash is for matches only, and not a stranger of the same kind', async () => {
      const { viewer, author } = await world();
      const friend = await author();
      const stranger = await author();
      await h.match(viewer, friend);
      const f = await h.flash(friend, { audience: 'MATCHES' });
      await h.flash(stranger, { audience: 'MATCHES' });
      const body = await tray(viewer);
      expect(body.people).toHaveLength(1);
      expect(body.people[0]).toMatchObject({ nickname: friend.nickname, fromMatch: true });
      expect(flashIds(body)).toEqual([f.id]);
    });
  });

  // ---- ONCE and WINDOW --------------------------------------------------------------------------------

  describe('ONCE and WINDOW', () => {
    it('lists an unseen ONCE with once true', async () => {
      const { viewer, author } = await world();
      const f = await h.flash(await author(), { viewMode: 'ONCE' });
      const person = (await tray(viewer)).people[0]!;
      expect(person.flashes).toMatchObject([{ id: f.id, once: true, seen: false }]);
      expect(person.unseen).toBe(1);
    });

    it('drops a spent ONCE, and a person with only that', async () => {
      const { viewer, author } = await world();
      const onlySpent = await author();
      const both = await author();
      const spent = await h.flash(onlySpent, { viewMode: 'ONCE' });
      const spentToo = await h.flash(both, { viewMode: 'ONCE', createdAt: ago(3) });
      const window = await h.flash(both, { createdAt: ago(2) });
      await serveRow(viewer, spent.id);
      await serveRow(viewer, spentToo.id);
      const body = await tray(viewer);
      expect(nicknames(body)).toEqual([both.nickname]);
      expect(body.people[0]!.flashes.map((f) => f.id)).toEqual([window.id]);
      expect(body.people[0]!.unseen).toBe(1);
    });

    it('keeps a served WINDOW Flash, seen true, and a person with only those in the seen block', async () => {
      const { viewer, author } = await world();
      const seenOnly = await author();
      const fresh = await author();
      const f = await h.flash(seenOnly, { createdAt: ago(0.5) });
      await h.flash(fresh, { createdAt: ago(6) });
      await serveRow(viewer, f.id);
      const body = await tray(viewer);
      expect(nicknames(body)).toEqual([fresh.nickname, seenOnly.nickname]);
      expect(body.people[1]).toMatchObject({
        unseen: 0,
        flashes: [{ id: f.id, once: false, seen: true }],
      });
    });

    it('keeps an ONCE the viewer was shown but not served (a token that never became a file)', async () => {
      const { viewer, author } = await world();
      const f = await h.flash(await author(), { viewMode: 'ONCE' });
      await h.prisma.swipeFlashView.create({ data: { flashId: f.id, viewerId: viewer.id } });
      const person = (await tray(viewer)).people[0]!;
      expect(person.flashes).toMatchObject([{ id: f.id, once: true, seen: false }]);
    });
  });

  // ---- mine -------------------------------------------------------------------------------------------

  describe('mine', () => {
    it('is empty for a caller with nothing: no photo, no live Flash', async () => {
      const { viewer } = await world();
      expect((await tray(viewer)).mine).toEqual({
        photoId: null,
        nickname: viewer.nickname,
        live: 0,
      });
    });

    it('counts only the LIVE Flashes in time, and carries the first photo of the caller', async () => {
      const { viewer } = await world();
      await h.flash(viewer, { createdAt: ago(3) });
      await h.flash(viewer, { createdAt: ago(2), viewMode: 'ONCE', audience: 'MATCHES' });
      await h.flash(viewer, { status: 'HIDDEN' });
      await h.flash(viewer, { status: 'HELD' });
      await h.flash(viewer, { status: 'EXPIRED' });
      await h.flash(viewer, { expiresAt: ago(0.1) });
      await photo(viewer, { createdAt: ago(9) });
      const own = await photo(viewer, { createdAt: ago(1) });
      await photo(viewer, { createdAt: ago(0.5), inAlbum: true });
      const body = await tray(viewer);
      expect(body.mine).toEqual({ photoId: own.id, nickname: viewer.nickname, live: 2 });
      // Never in the viewer's own tray, and not in `items` either.
      expect(body.people).toEqual([]);
      expect(body.items).toEqual([]);
    });

    it('has the same count as GET /swipe/flashes/mine for the LIVE ones', async () => {
      const { viewer } = await world();
      await h.flash(viewer);
      await h.flash(viewer);
      await h.flash(viewer, { status: 'HIDDEN' });
      const list = (await h.mine(viewer)).body.items as { status: string }[];
      expect((await tray(viewer)).mine.live).toBe(list.filter((i) => i.status === 'LIVE').length);
    });

    it('is not counted from other people: their Flashes never raise it', async () => {
      const { viewer, author } = await world();
      await h.flash(await author());
      expect((await tray(viewer)).mine.live).toBe(0);
    });
  });

  // ---- Standing and the entry --------------------------------------------------------------------------

  describe('the standing of the caller', () => {
    it('answers 409 without the Swipe entry and 403 when suspended, and nothing of people or mine', async () => {
      const w = await world();
      await h.flash(await w.author());
      const noEntry = await h.member({ entered: false });
      const suspended = await h.member({ suspended: true });
      const none = await h.circles(noEntry);
      const barred = await h.circles(suspended);
      expect([none.status, barred.status]).toEqual([409, 403]);
      for (const res of [none, barred]) {
        expect(res.body.people).toBeUndefined();
        expect(res.body.mine).toBeUndefined();
        expect(res.body.items).toBeUndefined();
      }
    });

    it('answers 403 for an account with a shared suspension', async () => {
      const { viewer } = await world();
      await h.prisma.adultSuspension.create({
        data: { userId: viewer.id, category: 'MINOR', sourceApp: 'SWIPE', reason: 'test' },
      });
      expect((await h.circles(viewer)).status).toBe(403);
    });

    it('answers 401 with no token and sets no-store', async () => {
      const { default: request } = await import('supertest');
      const res = await request(h.server()).get('/v1/swipe/flashes');
      expect(res.status).toBe(401);
      const { viewer } = await world();
      expect((await h.circles(viewer)).headers['cache-control']).toMatch(/no-store/);
    });
  });

  // ---- One predicate, and `items` as it was -----------------------------------------------------------

  describe('one predicate', () => {
    it('has the Flashes of people exactly the ones of items, in a mixed deck', async () => {
      const { viewer, author } = await world();
      const m = await author();
      await h.match(viewer, m);
      const blocked = await author();
      await h.block(viewer, blocked);
      const ids: string[] = [];
      for (const owner of [m, await author(), await author(), blocked]) {
        ids.push((await h.flash(owner, { createdAt: ago(2) })).id);
        ids.push((await h.flash(owner, { viewMode: 'ONCE', createdAt: ago(1) })).id);
      }
      await h.flash(await author(), { status: 'HIDDEN' });
      await serveRow(viewer, ids[1]!);
      await serveRow(viewer, ids[2]!);
      const body = await tray(viewer);
      expect(new Set(flashIds(body))).toEqual(new Set(body.items.map((item) => item.id)));
      expect(flashIds(body).length).toBe(body.items.length);
    });

    it('leaves items exactly as it was: the same keys, values and order, nothing added', async () => {
      const { viewer, author } = await world();
      const friend = await author();
      const stranger = await author();
      await h.match(viewer, friend);
      const matched = await h.flash(friend, { createdAt: ago(5) });
      const once = await h.flash(stranger, { viewMode: 'ONCE', createdAt: ago(3) });
      const seen = await h.flash(stranger, { createdAt: ago(4) });
      await serveRow(viewer, seen.id);
      const res = await h.circles(viewer);
      expect(Object.keys(res.body).toSorted()).toEqual(['items', 'mine', 'people']);
      expect(res.body.items).toStrictEqual([
        {
          id: matched.id,
          nickname: friend.nickname,
          verified: false,
          fromMatch: true,
          once: false,
          seen: false,
        },
        {
          id: once.id,
          nickname: stranger.nickname,
          verified: false,
          fromMatch: false,
          once: true,
          seen: false,
        },
        {
          id: seen.id,
          nickname: stranger.nickname,
          verified: false,
          fromMatch: false,
          once: false,
          seen: true,
        },
      ]);
      expect(JSON.stringify(res.body.items)).toBe(
        JSON.stringify([
          {
            id: matched.id,
            nickname: friend.nickname,
            verified: false,
            fromMatch: true,
            once: false,
            seen: false,
          },
          {
            id: once.id,
            nickname: stranger.nickname,
            verified: false,
            fromMatch: false,
            once: true,
            seen: false,
          },
          {
            id: seen.id,
            nickname: stranger.nickname,
            verified: false,
            fromMatch: false,
            once: false,
            seen: true,
          },
        ]),
      );
    });
  });
});

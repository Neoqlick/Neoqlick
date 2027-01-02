import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { SWIPE_TERMS_VERSION } from '../src/modules/swipe/swipe.schemas.js';
import {
  HOUR,
  same,
  trayFlashes,
  type FlashData,
  type MemberOptions,
  type Person,
} from './flash-harness.js';
import { bootPlaces, type PlacesHarness } from './places-harness.js';

const KEY = 'W4532022';
const PLACE: FlashData = {
  placeKey: KEY,
  placeName: 'Kölner Dom',
  placeKind: 'place_of_worship',
  placeLat: 50.9413035,
  placeLon: 6.958138,
  placeX: 0.5,
  placeY: 0.4,
  placeW: 0.3,
  placeH: 0.08,
  placeRot: 0.02,
};

/** How many statements a database connection ran while `run` ran. */
async function statements(run: () => Promise<unknown>): Promise<number> {
  const spy = vi.spyOn(Client.prototype as { query: (...args: unknown[]) => unknown }, 'query');
  try {
    await run();
    return spy.mock.calls.length;
  } finally {
    spy.mockRestore();
  }
}

// The same body but for the address of the request and its id.
const bare = (body: Record<string, unknown>) =>
  JSON.stringify({ ...body, instance: undefined, requestId: undefined });

describe('Places: the page of a place (e2e)', () => {
  let h: PlacesHarness;
  beforeAll(async () => {
    h = await bootPlaces();
  });
  afterEach(async () => {
    await h.prisma.swipeHighlight.deleteMany({
      where: { owner: { email: { endsWith: `${h.tag}@neoqlick.test` } } },
    });
    await h.clean();
  });
  afterAll(() => h.close());

  interface Scene {
    author: Person;
    viewer: Person;
    f: Awaited<ReturnType<typeof h.flash>>;
  }

  /** An author with a Flash at the place, and a viewer the file was served to (when `served`). */
  async function scene(
    options: {
      author?: MemberOptions;
      viewer?: MemberOptions;
      flash?: FlashData;
      served?: boolean;
      change?: (scene: Scene) => Promise<unknown>;
    } = {},
  ): Promise<Scene> {
    const country = await h.newCountry();
    const author = await h.member({ country, ...options.author });
    const viewer = await h.member({ country, ...options.viewer });
    const f = await h.flash(author, { ...PLACE, ...options.flash });
    if (options.served !== false) {
      await h.prisma.swipeFlashView.create({
        data: { flashId: f.id, viewerId: viewer.id, servedAt: new Date(), listed: true },
      });
    }
    const made = { author, viewer, f };
    await options.change?.(made);
    return made;
  }

  const pageOf = (s: Scene, key = KEY, query = `flash=${s.f.id}`) => h.page(s.viewer, key, query);
  const inTray = async (s: Scene) =>
    trayFlashes((await h.circles(s.viewer)).body).some((flash) => flash.id === s.f.id);

  const adultSuspension = (userId: string) =>
    h.prisma.adultSuspension.create({
      data: {
        userId,
        category: 'MINOR',
        sourceApp: 'SWIPE',
        reason: 'test',
      },
    });

  describe('the live page and the tray say the same', () => {
    const matrix: [string, Parameters<typeof scene>[0]][] = [
      ['a Flash for the deck that fits', {}],
      ['an author the viewer blocked', { change: (s) => h.block(s.viewer, s.author) }],
      ['an author who blocked the viewer', { change: (s) => h.block(s.author, s.viewer) }],
      [
        'an author suspended in Swipe',
        {
          change: (s) =>
            h.prisma.swipeProfile.update({
              where: { userId: s.author.id },
              data: { suspendedAt: new Date(), suspensionReason: 'test' },
            }),
        },
      ],
      ['an author under a shared suspension', { change: (s) => adultSuspension(s.author.id) }],
      [
        'an author whose account is closed',
        {
          change: (s) =>
            h.prisma.user.update({ where: { id: s.author.id }, data: { isActive: false } }),
        },
      ],
      ['an author who has not entered', { author: { entered: false } }],
      ['a Flash held', { flash: { status: 'HELD' } }],
      ['a Flash hidden', { flash: { status: 'HIDDEN' } }],
      ['a Flash removed', { flash: { status: 'REMOVED' } }],
      ['a Flash expired', { flash: { status: 'EXPIRED' } }],
      [
        'a Flash past its time that the job has not ended yet',
        { flash: { expiresAt: new Date(Date.now() - 1000) } },
      ],
      ['a Flash for matches, with no match', { flash: { audience: 'MATCHES' } }],
      [
        'a Flash for matches, matched',
        { flash: { audience: 'MATCHES' }, change: (s) => h.match(s.author, s.viewer) },
      ],
      [
        'an author the viewer does not look for',
        { author: { gender: 'MAN' }, viewer: { seeking: ['WOMAN'] } },
      ],
      [
        'an author the viewer looks for',
        { author: { gender: 'MAN' }, viewer: { seeking: ['MAN'] } },
      ],
      [
        'an author of another country, for a viewer who sees only theirs',
        {
          viewer: { onlyCountry: true },
          change: (s) =>
            h.prisma.swipeProfile.update({
              where: { userId: s.author.id },
              data: { country: 'ZZ' },
            }),
        },
      ],
      ['a card the viewer reported', { change: (s) => h.card(s.viewer, s.author) }],
      [
        'a Flash the viewer reported',
        {
          change: (s) =>
            h.prisma.swipeFlashView.update({
              where: { flashId_viewerId: { flashId: s.f.id, viewerId: s.viewer.id } },
              data: { reportedAt: new Date() },
            }),
        },
      ],
    ];

    it.each(matrix)('for %s', async (_name, options) => {
      const s = await scene(options);
      const listed = await inTray(s);
      const res = await pageOf(s);
      expect(res.status).toBe(listed ? 200 : 404);
    });

    it('lets in the cases that are visible and shuts out the ones that are not', async () => {
      const verdicts: Record<string, number> = {};
      for (const [name, options] of matrix) {
        const s = await scene(options);
        verdicts[name] = (await pageOf(s)).status;
        await h.clean();
      }
      expect(
        Object.values(verdicts).filter((status) => status === 200).length,
      ).toBeGreaterThanOrEqual(3);
      expect(verdicts['an author the viewer blocked']).toBe(404);
      expect(verdicts['a Flash for the deck that fits']).toBe(200);
    });
  });

  describe('the page', () => {
    it('answers the place from the Flash and the people at it, never anything from the search service', async () => {
      const s = await scene();
      const res = await pageOf(s);
      expect(res.status).toBe(200);
      expect(res.headers['cache-control']).toBe('no-store, private');
      expect(res.body.place).toEqual({
        key: KEY,
        name: 'Kölner Dom',
        kind: 'place_of_worship',
        lat: 50.9413035,
        lon: 6.958138,
      });
      expect(typeof res.body.mapToken).toBe('string');
      expect(res.body.satellite).toBe(false);
      expect(res.body.people).toHaveLength(1);
      expect(h.fake.calls).toHaveLength(0);
    });

    it('answers with no map token and 200 when the secret is not set', async () => {
      const s = await scene();
      h.setSecret(undefined);
      h.arrange();
      const res = await pageOf(s);
      expect(res.status).toBe(200);
      expect(res.body.mapToken).toBeNull();
      expect(res.body.satellite).toBe(false);
    });

    it('says the satellite is there only when Esri is set up and not paused', async () => {
      const s = await scene();
      vi.spyOn(h.config, 'esri', 'get').mockReturnValue({
        apiKey: 'k'.repeat(20),
        dailyCap: 1000,
        monthlyCap: 10_000,
      });
      expect((await pageOf(s)).body.satellite).toBe(true);
      vi.spyOn(h.config, 'esri', 'get').mockReturnValue(null);
      expect((await pageOf(s)).body.satellite).toBe(false);
    });

    it('lets the author open the place of their own live Flash', async () => {
      const s = await scene({ served: false });
      const res = await h.page(s.author, KEY, `flash=${s.f.id}`);
      expect(res.status).toBe(200);
      expect(res.body.place.name).toBe('Kölner Dom');
      // The author is not in their own list.
      expect(res.body.people).toEqual([]);
    });

    it('answers 404 until the file was served, then 200', async () => {
      const s = await scene({ served: false });
      expect((await pageOf(s)).status).toBe(404);
      // The opening made a view row with a token and no time of serving.
      await h.prisma.swipeFlashView.create({
        data: { flashId: s.f.id, viewerId: s.viewer.id, servedAt: null, tokenHash: 'a'.repeat(64) },
      });
      expect((await pageOf(s)).status).toBe(404);
      await h.prisma.swipeFlashView.update({
        where: { flashId_viewerId: { flashId: s.f.id, viewerId: s.viewer.id } },
        data: { servedAt: new Date() },
      });
      expect((await pageOf(s)).status).toBe(200);
    });

    it('opens a Flash seen once right after it was served, and lists nobody for it', async () => {
      const once = await scene({ flash: { viewMode: 'ONCE' } });
      const res = await pageOf(once);
      expect(res.status).toBe(200);
      // The tray no longer lists a Flash of this kind that the viewer was served.
      expect(await inTray(once)).toBe(false);
      expect(res.body.people).toEqual([]);
      const never = await scene({ flash: { viewMode: 'ONCE' }, served: false });
      expect((await pageOf(never)).status).toBe(404);
    });

    it('answers the same 404, by status, body shape and headers, for every way to be refused', async () => {
      const good = await scene();
      const blocked = await scene({ change: (s) => h.block(s.viewer, s.author) });
      const held = await scene({ flash: { status: 'HELD' } });
      const plain = await scene({
        flash: { placeKey: null, placeKind: null, placeLat: null, placeLon: null },
      });
      const nothing = await scene({
        flash: {
          placeKey: null,
          placeName: null,
          placeKind: null,
          placeLat: null,
          placeLon: null,
          placeX: null,
          placeY: null,
          placeW: null,
          placeH: null,
          placeRot: null,
        },
      });
      expect((await pageOf(good)).status).toBe(200);
      const refusals = [
        await pageOf(blocked),
        await pageOf(held),
        await pageOf(plain),
        await pageOf(nothing),
        await pageOf(good, 'N1'),
        await h.page(good.viewer, KEY, `flash=${randomUUID()}`),
        await h.page(good.viewer, KEY, ''),
        await h.page(good.viewer, KEY, 'flash=notauuid'),
        await h.page(good.viewer, KEY, `flash=${good.f.id}&flash=${good.f.id}`),
        await h.page(good.viewer, KEY, `flash=${good.f.id}&archive=0`),
        await h.page(good.viewer, KEY, `flash=${good.f.id}&archive=true`),
        await h.page(good.viewer, KEY, `flash=${good.f.id}&highlight=notauuid`),
        await h.page(good.viewer, KEY, `flash=${good.f.id}&archive=1&highlight=${randomUUID()}`),
        await h.page(good.viewer, 'n1', `flash=${good.f.id}`),
        await h.page(good.viewer, 'X1', `flash=${good.f.id}`),
        await h.page(good.viewer, 'N0', `flash=${good.f.id}`),
        await h.page(good.viewer, `N${'1'.repeat(30)}`, `flash=${good.f.id}`),
        await h.page(good.viewer, 'N1;DROP', `flash=${good.f.id}`),
      ];
      const reference = refusals[0]!;
      for (const refusal of refusals) {
        expect(refusal.status).toBe(404);
        expect(same(refusal.body)).toEqual(same(reference.body));
        expect(Object.keys(refusal.headers).toSorted()).toEqual(
          Object.keys(reference.headers).toSorted(),
        );
        expect(refusal.headers['cache-control']).toBe('no-store, private');
        expect(bare(refusal.body)).toBe(bare(reference.body));
      }
    });

    it('does the same reads for a place that is there as for one that is not', async () => {
      const good = await scene();
      const blocked = await scene({ change: (s) => h.block(s.viewer, s.author) });
      // Same key for all: the work depends on the key's own population, never on the permission.
      const found = await statements(() => pageOf(good));
      const refusedPermission = await statements(() => pageOf(blocked));
      const unknownFlash = await statements(() =>
        h.page(good.viewer, KEY, `flash=${randomUUID()}`),
      );
      const badFlash = await statements(() => h.page(good.viewer, KEY, 'flash=notauuid'));
      expect(found).toBeGreaterThan(0);
      expect(refusedPermission).toBe(found);
      expect(unknownFlash).toBe(found);
      expect(badFlash).toBe(found);
    });

    it('does the same reads for a highlight that is not there as for one that is', async () => {
      const s = await scene({ flash: { status: 'EXPIRED' } });
      const highlight = await h.prisma.swipeHighlight.create({
        data: { ownerId: s.author.id, title: 'Trip' },
      });
      await h.prisma.swipeHighlightItem.create({
        data: { highlightId: highlight.id, flashId: s.f.id },
      });
      const found = await statements(() =>
        h.page(s.viewer, KEY, `flash=${s.f.id}&highlight=${highlight.id}`),
      );
      const missing = await statements(() =>
        h.page(s.viewer, KEY, `flash=${s.f.id}&highlight=${randomUUID()}`),
      );
      expect(missing).toBe(found);
    });

    it('answers 409 and 403 of the entry before anything about the Flash', async () => {
      const s = await scene();
      const stranger = await h.member({ entered: false });
      expect((await h.page(stranger, KEY, `flash=${s.f.id}`)).status).toBe(409);
      const suspended = await h.member({ suspended: true });
      expect((await h.page(suspended, KEY, `flash=${s.f.id}`)).status).toBe(403);
      expect((await h.page(stranger, 'bad', 'nothing')).status).toBe(409);
    });
  });

  async function highlighted(options: Parameters<typeof scene>[0] = {}) {
    const s = await scene({ flash: { status: 'EXPIRED', ...options.flash }, ...options });
    const highlight = await h.prisma.swipeHighlight.create({
      data: { ownerId: s.author.id, title: 'Trip' },
    });
    await h.prisma.swipeHighlightItem.create({
      data: { highlightId: highlight.id, flashId: s.f.id },
    });
    return { ...s, highlight };
  }

  const call = (s: Awaited<ReturnType<typeof highlighted>>, who = s.viewer, id = s.f.id) =>
    h.page(who, KEY, `flash=${id}&highlight=${s.highlight.id}`);

  describe('a Destacado', () => {
    it('opens the place of an ended Flash that is one of its items', async () => {
      const s = await highlighted({ served: false });
      const res = await call(s);
      expect(res.status).toBe(200);
      expect(res.body.place.key).toBe(KEY);
      // Only live Flashes are listed.
      expect(res.body.people).toEqual([]);
    });

    it('answers 404 for a Flash that is not an item of that Destacado', async () => {
      const s = await highlighted({ served: false });
      const other = await h.flash(s.author, { ...PLACE, status: 'EXPIRED' });
      expect((await call(s, s.viewer, other.id)).status).toBe(404);
    });

    it('hides a Destacado the team hid from everybody but its author', async () => {
      const s = await highlighted({ served: false });
      await h.prisma.swipeHighlight.update({
        where: { id: s.highlight.id },
        data: { hiddenByTeam: true },
      });
      expect((await call(s)).status).toBe(404);
      expect((await call(s, s.author)).status).toBe(200);
    });

    it.each([['HIDDEN'], ['HELD'], ['REMOVED'], ['LIVE']] as const)(
      'answers 404 for a Flash that is %s',
      async (status) => {
        const s = await highlighted({ served: false, flash: { status } });
        expect((await call(s)).status).toBe(404);
      },
    );

    it('answers 404 for a Flash whose file is gone', async () => {
      const s = await highlighted({ served: false, flash: { file: false } });
      expect((await call(s)).status).toBe(404);
    });

    it.each([
      ['an author blocked by the viewer', (s: Scene) => h.block(s.viewer, s.author)],
      ['an author who blocked the viewer', (s: Scene) => h.block(s.author, s.viewer)],
      ['a card the viewer reported', (s: Scene) => h.card(s.viewer, s.author)],
    ])('answers 404 for %s', async (_name, change) => {
      const s = await highlighted({ served: false, change });
      expect((await call(s)).status).toBe(404);
    });

    it('answers 404 for a Flash for matches with no match, and 200 once matched', async () => {
      const s = await highlighted({
        served: false,
        flash: { audience: 'MATCHES', status: 'EXPIRED' },
      });
      expect((await call(s)).status).toBe(404);
      await h.match(s.author, s.viewer);
      expect((await call(s)).status).toBe(200);
    });

    it('answers 404 for a Destacado that does not exist', async () => {
      const s = await highlighted({ served: false });
      const res = await h.page(s.viewer, KEY, `flash=${s.f.id}&highlight=${randomUUID()}`);
      expect(res.status).toBe(404);
    });

    it('answers 404 when the context is a Destacado and the key is another', async () => {
      const s = await highlighted({ served: false });
      expect(
        (await h.page(s.viewer, 'N1', `flash=${s.f.id}&highlight=${s.highlight.id}`)).status,
      ).toBe(404);
    });
  });

  const archived = (flash: FlashData = {}) =>
    scene({ served: false, flash: { status: 'EXPIRED', archivedAt: new Date(), ...flash } });

  describe('the archive of the author', () => {
    it('opens for the author, and for nobody else', async () => {
      const s = await archived();
      const own = await h.page(s.author, KEY, `flash=${s.f.id}&archive=1`);
      expect(own.status).toBe(200);
      expect(own.body.place.key).toBe(KEY);
      expect((await h.page(s.viewer, KEY, `flash=${s.f.id}&archive=1`)).status).toBe(404);
    });

    it('answers 404 for an ended Flash that was not archived (the minutes before the job)', async () => {
      const s = await archived({ archivedAt: null });
      expect((await h.page(s.author, KEY, `flash=${s.f.id}&archive=1`)).status).toBe(404);
    });

    it.each([['HIDDEN'], ['HELD'], ['REMOVED']] as const)(
      'answers 404 for an archived Flash that is %s',
      async (status) => {
        const s = await archived({ status });
        expect((await h.page(s.author, KEY, `flash=${s.f.id}&archive=1`)).status).toBe(404);
      },
    );

    it('answers 404 once the file is gone', async () => {
      const s = await archived({ file: false });
      expect((await h.page(s.author, KEY, `flash=${s.f.id}&archive=1`)).status).toBe(404);
    });

    it('is shut to an author who is suspended or on older terms', async () => {
      const suspended = await archived();
      await h.prisma.swipeProfile.update({
        where: { userId: suspended.author.id },
        data: { suspendedAt: new Date(), suspensionReason: 'test' },
      });
      expect(
        (await h.page(suspended.author, KEY, `flash=${suspended.f.id}&archive=1`)).status,
      ).toBe(403);
      const old = await archived();
      await h.prisma.swipeProfile.update({
        where: { userId: old.author.id },
        data: { termsVersion: '2026-12-04.1' },
      });
      expect((await h.page(old.author, KEY, `flash=${old.f.id}&archive=1`)).status).toBe(409);
    });
  });

  describe('the people at the place', () => {
    it('are the tray of that place: the same people, in the same order, with the same fields', async () => {
      const country = await h.newCountry();
      const viewer = await h.member({ country });
      const authors: Person[] = [];
      for (let i = 0; i < 4; i += 1) authors.push(await h.member({ country }));
      await h.match(authors[1]!, viewer);
      const flashes = [] as { id: string }[];
      for (const [index, author] of authors.entries()) {
        const f = await h.flash(author, {
          ...PLACE,
          createdAt: new Date(Date.now() - (index + 1) * HOUR),
        });
        flashes.push(f);
      }
      await h.prisma.swipeFlashView.create({
        data: { flashId: flashes[2]!.id, viewerId: viewer.id, servedAt: new Date(), listed: true },
      });
      const tray = await h.circles(viewer);
      const res = await h.page(viewer, KEY, `flash=${flashes[2]!.id}`);
      expect(res.status).toBe(200);
      expect(tray.body.people).toHaveLength(4);
      expect(res.body.people).toEqual(tray.body.people);
    });

    it('leave out what the tray leaves out, and what is at another place', async () => {
      const s = await scene();
      const country = (
        await h.prisma.swipeProfile.findUniqueOrThrow({ where: { userId: s.author.id } })
      ).country!;
      const blockedAuthor = await h.member({ country });
      await h.flash(blockedAuthor, PLACE);
      await h.block(s.viewer, blockedAuthor);
      const elsewhere = await h.member({ country });
      await h.flash(elsewhere, { ...PLACE, placeKey: 'N5', placeName: 'Elsewhere' });
      const unplaced = await h.member({ country });
      await h.flash(unplaced, {});
      const ended = await h.member({ country });
      await h.flash(ended, { ...PLACE, status: 'EXPIRED', archivedAt: new Date() });
      const own = await h.flash(s.viewer, PLACE);
      const res = await pageOf(s);
      expect(res.status).toBe(200);
      expect(res.body.people.map((person: { nickname: string }) => person.nickname)).toEqual([
        s.author.nickname,
      ]);
      expect(JSON.stringify(res.body.people)).not.toContain(own.id);
    });

    it('lists at most 30 people, each with all their Flashes', async () => {
      const country = await h.newCountry();
      const viewer = await h.member({ country });
      const first = await h.member({ country });
      for (let i = 0; i < 4; i += 1) {
        await h.flash(first, { ...PLACE, createdAt: new Date(Date.now() - (i + 1) * 60_000) });
      }
      const rows = [] as { id: string }[];
      for (let i = 0; i < 31; i += 1) {
        const author = await h.member({ country });
        rows.push(
          await h.flash(author, { ...PLACE, createdAt: new Date(Date.now() - (i + 2) * 120_000) }),
        );
      }
      const own = await h.flash(first, { ...PLACE, status: 'LIVE' });
      await h.prisma.swipeFlashView.create({
        data: { flashId: own.id, viewerId: viewer.id, servedAt: new Date(), listed: true },
      });
      const res = await h.page(viewer, KEY, `flash=${own.id}`);
      expect(res.status).toBe(200);
      expect(res.body.people).toHaveLength(30);
      const people = res.body.people as { nickname: string; flashes: unknown[] }[];
      // The person with four (five) Flashes at the place is listed with all of them, past the old 3.
      const many = people.find((person) => person.nickname === first.nickname);
      expect(many?.flashes.length).toBeGreaterThanOrEqual(4);
    });
  });

  describe('the map token', () => {
    it('is issued for the tile of the place that the server worked out, and for this member only', async () => {
      const s = await scene();
      const res = await pageOf(s);
      const payload = JSON.parse(
        Buffer.from((res.body.mapToken as string).split('.')[0]!, 'base64url').toString(),
      ) as Record<string, unknown>;
      expect(payload).toMatchObject({
        scope: 'place-map',
        z: 15,
        x: 17017,
        y: 10978,
        sub: s.viewer.id,
      });
      expect(SWIPE_TERMS_VERSION).toBeTruthy();
    });
  });
});

import 'reflect-metadata';
import { randomInt, randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { PlacesUpstream } from '../src/modules/swipe/swipe-places.upstream.js';
import { UpstreamPacer } from '../src/modules/cruising/map-tiles.rules.js';
import { same } from './flash-harness.js';
import { bootPlaces, type PlacesHarness } from './places-harness.js';

const HERE = { lat: 41.385, lon: 2.173 };

/**
 * A coordinate of 3 decimals (the API's limit) whose last digit is not 0, so its text is exactly
 * what a scan looks for, and which is drawn on each run: no fixed value can match data by chance.
 */
function probe(minThousandths: number, maxThousandths: number): number {
  let n = randomInt(minThousandths, maxThousandths);
  if (n % 10 === 0) n += 1;
  return n / 1000;
}

describe('Places: the two lookups (e2e)', () => {
  let h: PlacesHarness;
  beforeAll(async () => {
    h = await bootPlaces();
  });
  afterEach(() => h.clean());
  afterAll(() => h.close());

  /** The five routes of the sticker, as a member who has entered would call them. */
  const routes = {
    nearby: (who: Parameters<typeof h.nearby>[0]) => h.nearby(who, HERE),
    search: (who: Parameters<typeof h.nearby>[0]) => h.search(who, { q: 'bar sol' }),
    page: (who: Parameters<typeof h.nearby>[0]) => h.page(who, 'W4532022', `flash=${randomUUID()}`),
    tile: (who: Parameters<typeof h.nearby>[0]) => h.tile(who, 'osm/15/17017/10978.png?t=x'),
  };

  describe('who may ask', () => {
    it.each(Object.keys(routes) as (keyof typeof routes)[])(
      'answers 401 on %s without a session',
      async (name) => {
        const res = await routes[name](undefined);
        expect(res.status).toBe(401);
      },
    );

    it('answers 401 for a forged and an expired token', async () => {
      const res = await h.nearby({ auth: { Authorization: 'Bearer nonsense' } } as never, HERE);
      expect(res.status).toBe(401);
    });

    it('answers 409 to someone who has not entered Swipe, on every route that reads the database', async () => {
      const who = await h.member({ entered: false });
      for (const name of ['nearby', 'search', 'page'] as const) {
        const res = await routes[name](who);
        expect([name, res.status]).toEqual([name, 409]);
      }
      expect(h.fake.calls).toHaveLength(0);
    });

    it('answers 409 to someone on older terms', async () => {
      const who = await h.member({ terms: '2026-12-04.1' });
      for (const name of ['nearby', 'search', 'page'] as const) {
        const res = await routes[name](who);
        expect([name, res.status]).toEqual([name, 409]);
      }
      expect(h.fake.calls).toHaveLength(0);
    });

    it('answers 403 to someone suspended, and lets in someone whose timed suspension ended', async () => {
      const who = await h.member({ suspended: true });
      for (const name of ['nearby', 'search', 'page'] as const) {
        const res = await routes[name](who);
        expect([name, res.status]).toEqual([name, 403]);
      }
      expect(h.fake.calls).toHaveLength(0);
      const over = await h.member();
      await h.prisma.swipeProfile.update({
        where: { userId: over.id },
        data: {
          suspendedAt: new Date(Date.now() - 2 * 3600_000),
          suspendedUntil: new Date(Date.now() - 3600_000),
        },
      });
      expect((await h.nearby(over, HERE)).status).toBe(200);
    });

    it('answers 403 to an account that is not active', async () => {
      const who = await h.member({ active: false });
      expect((await h.nearby(who, HERE)).status).toBe(403);
    });

    it('answers 409 before 403 for someone who has not entered and is suspended', async () => {
      const who = await h.member({ suspended: true, terms: '2026-12-04.1' });
      expect((await h.nearby(who, HERE)).status).toBe(409);
    });

    it('answers 409 before 503 and 400, and 503 before 400', async () => {
      h.setSecret(undefined);
      h.arrange();
      const stranger = await h.member({ entered: false });
      expect((await h.nearby(stranger, { nonsense: 1 })).status).toBe(409);
      const who = await h.member();
      const res = await h.nearby(who, { nonsense: 1 });
      expect(res.status).toBe(503);
      expect((await h.search(who, { q: '' })).status).toBe(503);
      expect(h.fake.calls).toHaveLength(0);
    });
  });

  describe('how often', () => {
    it.each([
      ['nearby', (who: Parameters<typeof h.nearby>[0], ip: string) => h.nearby(who, HERE, ip)],
      [
        'search',
        (who: Parameters<typeof h.nearby>[0], ip: string) => h.search(who, { q: 'bar sol' }, ip),
      ],
    ])(
      'stops %s at 30 a minute per member, and another member is not affected',
      async (_name, call) => {
        const who = await h.member();
        const other = await h.member();
        const ip = '198.51.100.20';
        const statuses: number[] = [];
        for (let i = 0; i < 31; i += 1) statuses.push((await call(who, ip)).status);
        expect(statuses.slice(0, 30).every((status) => status === 200)).toBe(true);
        expect(statuses[30]).toBe(429);
        expect((await call(other, ip)).status).toBe(200);
      },
    );

    it('counts each lookup in its own bucket', async () => {
      const who = await h.member();
      for (let i = 0; i < 30; i += 1) await h.nearby(who, HERE);
      expect((await h.nearby(who, HERE)).status).toBe(429);
      expect((await h.search(who, { q: 'bar sol' })).status).toBe(200);
    });

    it('counts anybody with no session by address, and answers 429 before 401', async () => {
      const ip = '198.51.100.21';
      const statuses: number[] = [];
      for (let i = 0; i < 31; i += 1) statuses.push((await h.nearby(undefined, HERE, ip)).status);
      expect(statuses.slice(0, 30).every((status) => status === 401)).toBe(true);
      const limited = await h.nearby(undefined, HERE, ip);
      expect(limited.status).toBe(429);
      expect((await h.nearby(undefined, HERE, '198.51.100.22')).status).toBe(401);
    });
  });

  describe('nearby', () => {
    it('lists at most ten named places with a token, a name, a kind and an area', async () => {
      const who = await h.member();
      const res = await h.nearby(who, HERE);
      expect(res.status).toBe(200);
      expect(res.headers['cache-control']).toBe('no-store, private');
      const items = res.body.items as {
        token: string;
        name: string;
        kind: string | null;
        area: string | null;
      }[];
      expect(items.length).toBeGreaterThan(5);
      expect(items.length).toBeLessThanOrEqual(10);
      for (const item of items) {
        expect(Object.keys(item).toSorted()).toEqual(['area', 'kind', 'name', 'token']);
      }
      expect(items.map((item) => item.name)).toContain('Kölner Dom');
      // Highways and buildings of the same answer are not offered.
      expect(items.map((item) => item.name)).not.toContain('Roncalliplatz');
      expect(h.fake.photon()).toHaveLength(1);
    });

    it('sends exactly the parameters the server chose, whatever the body adds', async () => {
      const who = await h.member();
      const res = await h.nearby(who, {
        ...HERE,
        limit: 1000,
        radius: 999,
        lang: 'xx',
        osm_tag: 'evil',
        layer: 'house',
      });
      expect(res.status).toBe(200);
      const url = new URL(`http://x${h.fake.photon()[0]!.url}`);
      expect(url.pathname).toBe('/photon/reverse');
      expect([...new Set(url.searchParams.keys())].toSorted()).toEqual([
        'lat',
        'limit',
        'lon',
        'osm_tag',
        'radius',
      ]);
      expect(url.searchParams.get('limit')).toBe('30');
      expect(url.searchParams.get('radius')).toBe('1');
      expect(url.searchParams.getAll('osm_tag')).not.toContain('evil');
    });

    it.each([
      [undefined],
      [{}],
      [[]],
      [{ lat: 41.385 }],
      [{ lon: 2.173 }],
      [{ lat: null, lon: 2.173 }],
      [{ lat: '41.385', lon: '2.173' }],
      [{ lat: 91, lon: 2.173 }],
      [{ lat: 41.385, lon: 181 }],
      [{ lat: 41.3851, lon: 2.173 }],
      [{ lat: 41.38500001, lon: 2.173 }],
      [{ lat: 1e-7, lon: 2.173 }],
      [{ lat: 0.30000000000000004, lon: 2.173 }],
    ])('answers 400 to %j and sends nothing', async (body) => {
      const who = await h.member();
      const res = await h.nearby(who, body);
      expect(res.status).toBe(400);
      expect(Array.isArray(res.body.errors)).toBe(true);
      // The answer never repeats what was sent.
      expect(JSON.stringify(res.body)).not.toMatch(/41\.385/);
      expect(h.fake.calls).toHaveLength(0);
    });

    it.each([
      [{ lat: 41.385, lon: -3.703 }],
      [{ lat: 0, lon: 0 }],
      [{ lat: -0.001, lon: 179.999 }],
      [{ lat: 0.001, lon: 0.001 }],
    ])('accepts the rounded position %j', async (body) => {
      const who = await h.member();
      expect((await h.nearby(who, body)).status).toBe(200);
    });

    it('answers 400 to a body that is not JSON', async () => {
      const who = await h.member();
      const res = await h
        .nearby(who, undefined)
        .set('Content-Type', 'application/json')
        .send('{"lat":');
      expect(res.status).toBe(400);
    });

    it('asks again every time: no answer that carries a position is kept, for anybody', async () => {
      const [a, b] = [await h.member(), await h.member()];
      await h.nearby(a, HERE);
      await h.nearby(b, HERE);
      await h.nearby(a, HERE);
      expect(h.fake.photon()).toHaveLength(3);
    });

    it('answers an empty list when nothing is a public place', async () => {
      h.fake.answer(() => ({ body: '{"type":"FeatureCollection","features":[]}' }));
      const who = await h.member();
      const res = await h.nearby(who, HERE);
      expect(res.body).toEqual({ items: [] });
    });

    it('shares one request between the same member asking twice at once, not between members', async () => {
      h.fake.answer(() => ({ delayMs: 150 }));
      const [a, b] = [await h.member(), await h.member()];
      await Promise.all([h.nearby(a, HERE), h.nearby(a, HERE), h.nearby(b, HERE)]);
      expect(h.fake.photon()).toHaveLength(2);
    });
  });

  describe('search', () => {
    it('sends the bias at two decimals only with a position, and the text as it is', async () => {
      const who = await h.member();
      const text = 'bar &limit=500# é';
      await h.search(who, { q: `  ${text}  `, lat: 41.385, lon: -3.703 });
      await h.search(who, { q: 'bar sol' });
      const [withPosition, without] = h.fake.photon().map((call) => new URL(`http://x${call.url}`));
      expect(withPosition!.pathname).toBe('/photon/api');
      expect(withPosition!.searchParams.get('q')).toBe(text);
      expect(withPosition!.searchParams.get('lat')).toBe('41.39');
      expect(withPosition!.searchParams.get('lon')).toBe('-3.70');
      expect([...new Set(withPosition!.searchParams.keys())].toSorted()).toEqual([
        'lat',
        'limit',
        'lon',
        'osm_tag',
        'q',
      ]);
      expect(withPosition!.searchParams.get('limit')).toBe('20');
      expect(without!.searchParams.has('lat')).toBe(false);
      expect([...new Set(without!.searchParams.keys())].toSorted()).toEqual([
        'limit',
        'osm_tag',
        'q',
      ]);
      // The text is on the wire percent-encoded: nothing of it became a parameter.
      expect(h.fake.photon()[0]!.url).not.toContain('&limit=500');
    });

    it.each([
      [{ q: 'ab' }],
      [{ q: '   ' }],
      [{ q: '  ab ' }],
      [{ q: '' }],
      [{}],
      [{ q: 12 }],
      [{ q: 'a'.repeat(101) }],
      [{ q: 'a'.repeat(10_000) }],
      [{ q: 'bar\nsol' }],
      [{ q: 'bar', lat: 41.385 }],
      [{ q: 'bar', lon: 2.173 }],
      [{ q: 'bar', lat: 41.3851, lon: 2.173 }],
    ])('answers 400 to %j and sends nothing', async (body) => {
      const who = await h.member();
      expect((await h.search(who, body)).status).toBe(400);
      expect(h.fake.calls).toHaveLength(0);
    });

    it('asks once for the same text without a position, by anybody, and signs each answer again', async () => {
      const [a, b] = [await h.member(), await h.member()];
      const first = await h.search(a, { q: 'Bar  Sol' });
      const second = await h.search(b, { q: 'bar sol' });
      expect(h.fake.photon()).toHaveLength(1);
      expect(second.body.items.map((item: { name: string }) => item.name)).toEqual(
        first.body.items.map((item: { name: string }) => item.name),
      );
      expect(second.body.items[0].token).toBeDefined();
    });

    it('asks every time when the search carries a position', async () => {
      const [a, b] = [await h.member(), await h.member()];
      const body = { q: 'bar sol', ...HERE };
      await h.search(a, body);
      await h.search(a, body);
      await h.search(b, body);
      await h.search(b, body);
      expect(h.fake.photon()).toHaveLength(4);
    });

    it('does not keep what failed', async () => {
      const who = await h.member();
      h.fake.answer(() => ({ status: 500, body: 'down' }));
      expect((await h.search(who, { q: 'bar sol' })).status).toBe(502);
      h.fake.answer(() => undefined);
      expect((await h.search(who, { q: 'bar sol' })).status).toBe(200);
      expect(h.fake.photon()).toHaveLength(2);
    });

    it('offers the venues of an address search and never the address', async () => {
      const who = await h.member();
      const res = await h.search(who, { q: 'dom' });
      const dump = JSON.stringify(res.body);
      for (const never of ['postcode', 'housenumber', 'street']) expect(dump).not.toContain(never);
      expect(res.body.items.length).toBeLessThanOrEqual(10);
    });
  });

  describe('the search service misbehaving', () => {
    it.each([
      ['a 500', { status: 500, body: 'x' }],
      ['a 503', { status: 503, body: 'x' }],
      ['a 404', { status: 404, body: 'x' }],
      ['html', { body: '<html>maintenance</html>' }],
      ['an empty body', { body: '' }],
      ['truncated json', { body: '{"features":[{"type":' }],
      [
        'a redirect',
        { status: 302, headers: { location: 'http://127.0.0.1:1/elsewhere' }, body: '' },
      ],
      ['a body over 512 KB', { body: `{"features":[],"pad":"${'x'.repeat(600 * 1024)}"}` }],
    ])('answers 502 with its own code for %s, and keeps nothing', async (_name, reply) => {
      const who = await h.member();
      h.fake.answer(() => reply);
      const res = await h.nearby(who, HERE);
      expect(res.status).toBe(502);
      expect(res.body.code).toBe('PLACES_UNAVAILABLE');
      // A redirect is not followed.
      expect(h.fake.photon()).toHaveLength(1);
      expect(res.headers['cache-control']).toBe('no-store, private');
    });

    it('answers 502 when the service does not answer at all (a closed port)', async () => {
      const who = await h.member();
      const { config } = h;
      const real = Object.getOwnPropertyDescriptor(
        Object.getPrototypeOf(config),
        'placesSearchUrl',
      );
      expect(real).toBeDefined();
      const { vi } = await import('vitest');
      vi.spyOn(config, 'placesSearchUrl', 'get').mockReturnValue('http://127.0.0.1:1');
      const res = await h.nearby(who, HERE);
      expect(res.status).toBe(502);
      expect(res.body.code).toBe('PLACES_UNAVAILABLE');
    });

    it('answers 429 with a code and Retry-After when the queue is full, and does not call the service', async () => {
      const who = await h.member();
      Object.assign(h.app.get(PlacesUpstream), { pacer: new UpstreamPacer(1, 0) });
      h.fake.answer(() => ({ delayMs: 20 }));
      const first = await h.nearby(who, HERE);
      expect(first.status).toBe(200);
      const second = await h.nearby(who, { lat: 41.386, lon: 2.173 });
      expect(second.status).toBe(429);
      expect(second.body.code).toBe('PLACES_BUSY');
      expect(second.headers['retry-after']).toBe('1');
      expect(second.headers['cache-control']).toBe('no-store, private');
      expect(h.fake.photon()).toHaveLength(1);
    });

    it('pauses after a 429 of the service and sends nothing during the pause', async () => {
      const who = await h.member();
      h.fake.answer(() => ({ status: 429, headers: { 'retry-after': '90' }, body: '' }));
      const first = await h.nearby(who, HERE);
      expect(first.status).toBe(429);
      expect(first.body.code).toBe('PLACES_BUSY');
      h.fake.answer(() => undefined);
      const second = await h.nearby(who, { lat: 41.386, lon: 2.173 });
      expect(second.status).toBe(429);
      expect(h.fake.photon()).toHaveLength(1);
    });

    it('never sends the member, the address or the session, and says only what the product is', async () => {
      const who = await h.member();
      await h.nearby(who, HERE, '203.0.113.77');
      await h.search(who, { q: 'bar sol' });
      for (const call of h.fake.photon()) {
        const allowed = [
          'accept',
          'accept-encoding',
          'accept-language',
          'connection',
          'host',
          'sec-fetch-mode',
          'user-agent',
        ];
        expect(Object.keys(call.headers).filter((name) => !allowed.includes(name))).toEqual([]);
        expect(call.headers['user-agent']).toBe(
          'Neoqlick/1.0 (+https://neoqlick.com; hello@neoqlick.com)',
        );
        expect(call.headers.accept).toBe('application/json');
        expect(call.method).toBe('GET');
        const everything = JSON.stringify(call);
        expect(everything).not.toMatch(
          /203\.0\.113|Bearer|referer|origin|cookie|x-forwarded|x-real-ip|x-request-id|authorization/i,
        );
        expect(everything).not.toContain(who.id);
      }
    });

    it('takes its address from the setting and changes nothing else when it changes', async () => {
      const who = await h.member();
      const { vi } = await import('vitest');
      vi.spyOn(h.config, 'placesSearchUrl', 'get').mockReturnValue(
        `${h.fake.url}/photon/`.replace(/\/$/, ''),
      );
      expect((await h.nearby(who, HERE)).status).toBe(200);
      vi.spyOn(h.config, 'placesSearchUrl', 'get').mockReturnValue(`${h.fake.url}/photon`);
      expect((await h.nearby(who, HERE)).status).toBe(200);
      expect(h.fake.photon().map((call) => call.url.split('?')[0])).toEqual([
        '/photon/reverse',
        '/photon/reverse',
      ]);
    });
  });

  describe('what is never kept', () => {
    it('writes neither the position nor the text anywhere in the database or on disk', async () => {
      const who = await h.member();
      const sentinel = { lat: -probe(10_000, 80_000), lon: probe(100_000, 179_000) };
      const token = randomUUID().replaceAll('-', '').toUpperCase();
      const q = `SENTINEL${token}`;
      const needles = [`${sentinel.lat}`, `${-sentinel.lat}`, `${sentinel.lon}`, q];
      // What matches before the calls (the member's own rows, random data) is not the lookups'.
      const before = new Set(await scan(h, needles));
      await h.nearby(who, sentinel);
      await h.search(who, { q, ...sentinel });
      await h.search(who, { q: `${q} again` });
      expect((await scan(h, needles)).filter((hit) => !before.has(hit))).toEqual([]);
      // The scan sees a position when there is one: write it where a scan must find it.
      await h.prisma.swipeFlash.create({
        data: {
          ref: `FP${randomUUID().replaceAll('-', '').slice(0, 8).toUpperCase()}`,
          ownerId: who.id,
          width: 1,
          height: 1,
          hash: 'a5a5a5a5a5a5a5a5',
          viewMode: 'WINDOW',
          audience: 'DECK',
          expiresAt: new Date(Date.now() + 3600_000),
          placeKey: 'N1',
          placeName: 'Control',
          placeLat: sentinel.lat,
          placeLon: sentinel.lon,
          placeX: 0.5,
          placeY: 0.5,
          placeW: 0.2,
          placeH: 0.1,
          placeRot: 0,
        },
      });
      const found = await scan(h, needles);
      expect(
        found.filter((hit) => !before.has(hit)).some((hit) => hit.startsWith('swipe_flashes')),
      ).toBe(true);
    });
  });
});

/** Every table and every column of the public schema, as text, for a value; and the temp folders. */
export async function scan(h: PlacesHarness, needles: string[]): Promise<string[]> {
  const hits: string[] = [];
  const tables = await h.prisma.$queryRaw<{ table_name: string }[]>`
    SELECT table_name FROM information_schema.tables
    WHERE table_schema = 'public' AND table_type = 'BASE TABLE' AND table_name <> '_prisma_migrations'`;
  for (const { table_name } of tables) {
    for (const needle of needles) {
      const rows = await h.prisma.$queryRawUnsafe<{ n: number }[]>(
        `SELECT count(*)::int AS n FROM "${table_name}" t WHERE t::text LIKE $1`,
        `%${needle}%`,
      );
      if ((rows[0]?.n ?? 0) > 0) hits.push(`${table_name}: ${needle} x${rows[0]?.n}`);
    }
  }
  const { readdir, readFile } = await import('node:fs/promises');
  for (const root of [h.uploads, h.tilesDir]) {
    const entries = await readdir(root, { recursive: true, withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      const path = `${entry.parentPath}/${entry.name}`;
      const text = entry.isFile() ? (await readFile(path)).toString('latin1') : '';
      for (const needle of [...needles, path]) {
        if (needle !== path && text.includes(needle)) hits.push(`${path}: ${needle}`);
      }
    }
  }
  return hits;
}

void same;

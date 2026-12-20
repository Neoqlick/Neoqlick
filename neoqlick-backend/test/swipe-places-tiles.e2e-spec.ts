import 'reflect-metadata';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Logger } from '@nestjs/common';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { signToken } from '../src/common/signed-token.js';
import { MAP_TOKEN_DOMAIN } from '../src/modules/cruising/map-token.service.js';
import { PlaceMapTokens } from '../src/modules/swipe/swipe-places.map-token.js';
import { SwipePlacesController } from '../src/modules/swipe/swipe-places.controller.js';
import { issuePlaceToken } from '../src/modules/swipe/swipe-places.rules.js';
import { TileDiskCache, TurnQueue } from '../src/modules/swipe/swipe-tiles.cache.js';
import { SwipeTilesService } from '../src/modules/swipe/swipe-tiles.service.js';
import { same } from './flash-harness.js';
import { DOM, SECRET, bootPlaces, png, type PlacesHarness } from './places-harness.js';

const CENTRE = { x: 17017, y: 10978 };
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70, 0, 1, 9, 9, 9]);
const ESRI = 'https://ibasemaps-api.arcgis.com/';
const KEY = 'AAPK-tiles-e2e-key-0123456789-do-not-leak';

const path = (layer: string, x = CENTRE.x, y = CENTRE.y, t?: string, z = '15') =>
  `${layer}/${z}/${x}/${y}.png${t === undefined ? '' : `?t=${encodeURIComponent(t)}`}`;

describe('Places: the map tiles (e2e)', () => {
  let h: PlacesHarness;
  const realFetch = globalThis.fetch;
  let esriCalls: string[];
  let esriReply: () => Response;

  beforeAll(async () => {
    h = await bootPlaces();
  });
  afterEach(async () => {
    await h.prisma.esriTileUsage.deleteMany();
    await h.clean();
  });
  afterAll(() => h.close());

  const withEsri = () => {
    esriCalls = [];
    esriReply = () =>
      new Response(new Uint8Array(JPEG), {
        status: 200,
        headers: { 'content-type': 'image/jpeg' },
      });
    vi.spyOn(h.config, 'esri', 'get').mockReturnValue({
      apiKey: KEY,
      dailyCap: 1000,
      monthlyCap: 10_000,
    });
    vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
      const url = String(input);
      if (url.startsWith(ESRI)) {
        esriCalls.push(url);
        return Promise.resolve(esriReply());
      }
      return realFetch(input, init);
    });
  };

  /** A token for the member, as the page would give it. */
  const tokenOf = (who: { id: string }, centre = CENTRE, now = Date.now()) =>
    h.app.get(PlaceMapTokens).issue(SECRET, who.id, { z: 15, ...centre }, now);

  describe('which tiles a token opens', () => {
    it('serves the nine tiles of its place as PNGs, with the headers that keep them private', async () => {
      const who = await h.member();
      const t = tokenOf(who);
      for (let dx = -1; dx <= 1; dx += 1) {
        for (let dy = -1; dy <= 1; dy += 1) {
          const res = await h.tile(who, path('osm', CENTRE.x + dx, CENTRE.y + dy, t));
          expect([dx, dy, res.status]).toEqual([dx, dy, 200]);
          expect(res.headers['content-type']).toBe('image/png');
          expect(res.headers['x-content-type-options']).toBe('nosniff');
          expect(res.headers['referrer-policy']).toBe('no-referrer');
          expect(res.headers['cache-control']).toMatch(/no-store/);
          expect(res.headers['cache-control']).toMatch(/private/);
          expect((res.body as Buffer).subarray(0, 8)).toEqual(
            Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
          );
        }
      }
    });

    it.each([
      ['two to the right', CENTRE.x + 2, CENTRE.y],
      ['two above', CENTRE.x, CENTRE.y - 2],
      ['one over and two down', CENTRE.x + 1, CENTRE.y + 2],
      ['far away', 100, 100],
    ])('answers 404 and asks nobody for a tile %s', async (_name, x, y) => {
      const who = await h.member();
      const res = await h.tile(who, path('osm', x, y, tokenOf(who)));
      expect(res.status).toBe(404);
      expect(h.fake.calls).toHaveLength(0);
    });

    it.each([
      ['another zoom', 'osm/14/17017/10978.png'],
      ['zoom 16', 'osm/16/17017/10978.png'],
      ['zoom 0', 'osm/0/0/0.png'],
      ['zoom 19', 'osm/19/1/1.png'],
      ['zoom 15.0', 'osm/15.0/17017/10978.png'],
      ['zoom 015', 'osm/015/17017/10978.png'],
      ['zoom 1e1', 'osm/1e1/17017/10978.png'],
      ['no .png', 'osm/15/17017/10978'],
      ['an extra suffix', 'osm/15/17017/10978.png.x'],
      ['a negative number', 'osm/15/-1/10978.png'],
      ['hex', 'osm/15/0x10/10978.png'],
      ['exponent', 'osm/15/1e3/10978.png'],
      ['huge digits', 'osm/15/99999999999/10978.png'],
      ['a layer in capitals', 'OSM/15/17017/10978.png'],
      ['a layer that is not one', 'sat2/15/17017/10978.png'],
      ['a layer made of dots', '../15/17017/10978.png'],
    ])('answers 404 for %s', async (_name, route) => {
      const who = await h.member();
      const res = await h.tile(who, `${route}${route.includes('?') ? '' : `?t=${tokenOf(who)}`}`);
      expect(res.status).toBe(404);
      expect(h.fake.calls).toHaveLength(0);
    });

    /**
     * Changes one character of the signature. The second to last is used because the last one of
     * a base64url signature carries padding bits a decoder may ignore, and the new character is
     * always different from the old one, so the token is forged on every run.
     */
    const forge = (token: string) => {
      const at = token.length - 2;
      return token.slice(0, at) + (token[at] === 'A' ? 'B' : 'A') + token.slice(at + 1);
    };

    it('answers the same 404 whatever is wrong with the token', async () => {
      const who = await h.member();
      const other = await h.member();
      const now = Date.now();
      const cruising = signToken(SECRET, MAP_TOKEN_DOMAIN, {
        scope: 'map',
        exp: Math.floor(now / 1000) + 600,
        nonce: 'n',
        ip: '4:127.0.0',
      });
      const bad: [string, string | undefined][] = [
        ['missing', undefined],
        ['garbage', 'garbage'],
        ['forged', forge(tokenOf(who))],
        ['expired', tokenOf(who, CENTRE, now - 31 * 60_000)],
        ['of another member', tokenOf(other)],
        ['of the Cruising map', cruising],
        ['of a place', issuePlaceToken(SECRET, DOM, now)],
        ['of another place', tokenOf(who, { x: CENTRE.x + 50, y: CENTRE.y })],
        ['empty', ''],
      ];
      const results = [];
      for (const [name, t] of bad) {
        const res = await h.tile(who, path('osm', CENTRE.x, CENTRE.y, t));
        expect([name, res.status]).toEqual([name, 404]);
        results.push(res);
      }
      const arrayed = await h.tile(who, `osm/15/${CENTRE.x}/${CENTRE.y}.png?t=a&t=b`);
      expect(arrayed.status).toBe(404);
      const first = JSON.parse((results[0]!.body as Buffer).toString());
      for (const res of [...results, arrayed]) {
        const body = JSON.parse((res.body as Buffer).toString());
        expect(same(body)).toEqual(same(first));
      }
      expect(h.fake.calls).toHaveLength(0);
    });

    it('answers 404 when there is no secret', async () => {
      const who = await h.member();
      const t = tokenOf(who);
      h.setSecret(undefined);
      h.arrange();
      expect((await h.tile(who, path('osm', CENTRE.x, CENTRE.y, t))).status).toBe(404);
    });

    it('needs a session, and counts 300 a minute per member', async () => {
      const who = await h.member();
      const t = tokenOf(who);
      expect((await h.tile(undefined, path('osm', CENTRE.x, CENTRE.y, t))).status).toBe(401);
      const statuses = new Set<number>();
      let last = 0;
      for (let i = 0; i < 301; i += 1) {
        last = (await h.tile(who, path('osm', CENTRE.x, CENTRE.y, t))).status;
        statuses.add(last);
      }
      expect(last).toBe(429);
      expect([...statuses].toSorted()).toEqual([200, 429]);
    }, 60_000);
  });

  describe('the OpenStreetMap layer', () => {
    it('fetches a cold tile with the product User-Agent and nothing else that is identifying, and keeps it', async () => {
      const who = await h.member();
      const t = tokenOf(who);
      const res = await h.tile(who, path('osm', CENTRE.x, CENTRE.y, t), '203.0.113.9');
      expect(res.status).toBe(200);
      const [call] = h.fake.tiles();
      expect(call!.url).toBe(`/tiles/15/${CENTRE.x}/${CENTRE.y}.png`);
      expect(call!.headers['user-agent']).toBe(
        'Neoqlick/1.0 (+https://neoqlick.com; hello@neoqlick.com)',
      );
      const allowed = [
        'accept',
        'accept-encoding',
        'accept-language',
        'connection',
        'host',
        'sec-fetch-mode',
        'user-agent',
      ];
      expect(Object.keys(call!.headers).filter((name) => !allowed.includes(name))).toEqual([]);
      expect(JSON.stringify(call)).not.toMatch(/203\.0\.113|Bearer|cookie|referer|origin/i);
      expect(await h.tileFiles()).toHaveLength(1);
      // The warm one: no new call.
      expect((await h.tile(who, path('osm', CENTRE.x, CENTRE.y, t))).status).toBe(200);
      expect(h.fake.tiles()).toHaveLength(1);
    });

    it('fetches a tile once for five requests at the same moment', async () => {
      const who = await h.member();
      const t = tokenOf(who);
      h.fake.answer(() => ({ delayMs: 150 }));
      const all = await Promise.all(
        Array.from({ length: 5 }, () => h.tile(who, path('osm', CENTRE.x, CENTRE.y, t))),
      );
      expect(all.map((res) => res.status)).toEqual([200, 200, 200, 200, 200]);
      expect(h.fake.tiles()).toHaveLength(1);
    });

    it.each([
      ['html', { body: '<html>blocked</html>' }],
      ['a jpeg', { body: JPEG }],
      ['text that looks like a png', { body: 'PNGPNGPNGPNG' }],
      ['a 404', { status: 404, body: 'no' }],
      ['a 500', { status: 500, body: 'no' }],
      ['a redirect', { status: 302, headers: { location: 'http://127.0.0.1:1/x.png' }, body: '' }],
      ['a body over a megabyte', { body: Buffer.concat([png(), Buffer.alloc(1024 * 1024)]) }],
    ])('answers 502 for %s, writes nothing and asks again next time', async (_name, reply) => {
      const who = await h.member();
      const t = tokenOf(who);
      h.fake.answer(() => reply);
      const res = await h.tile(who, path('osm', CENTRE.x, CENTRE.y, t));
      expect(res.status).toBe(502);
      expect(await h.tileFiles()).toEqual([]);
      h.fake.answer(() => undefined);
      expect((await h.tile(who, path('osm', CENTRE.x, CENTRE.y, t))).status).toBe(200);
      expect(h.fake.tiles()).toHaveLength(2);
    });

    it('still serves the tile when the cache cannot be written, and logs only the disk code', async () => {
      const lines: string[] = [];
      for (const level of ['log', 'warn', 'error', 'debug', 'verbose'] as const) {
        vi.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => {
          lines.push(args.map(String).join(' '));
        });
      }
      const who = await h.member();
      const x = 31337;
      const y = 27182;
      const t = tokenOf(who, { x, y });
      const folder = await mkdtemp(join(tmpdir(), 'neoqlick-tiles-blocked-'));
      const blocker = join(folder, 'a-file');
      await writeFile(blocker, 'x');
      h.app.get(SwipeTilesService).useCache(new TileDiskCache(join(blocker, 'inside')));
      try {
        const res = await h.tile(who, path('osm', x, y, t));
        expect(res.status).toBe(200);
        expect(lines.some((line) => /code=E[A-Z]+/.test(line))).toBe(true);
        expect(lines.join('\n')).not.toMatch(/31337|27182|a-file|inside/);
      } finally {
        await rm(folder, { recursive: true, force: true });
      }
    });

    it('fetches one tile at a time, 500 ms apart, and nine tiles of a cold place all arrive', async () => {
      const who = await h.member();
      const t = tokenOf(who);
      h.app.get(SwipeTilesService).queue = new TurnQueue(500, 6000);
      h.fake.answer(() => ({ delayMs: 400 }));
      const started = Date.now();
      const all = await Promise.all(
        [-1, 0, 1].flatMap((dx) =>
          [-1, 0, 1].map((dy) => h.tile(who, path('osm', CENTRE.x + dx, CENTRE.y + dy, t))),
        ),
      );
      expect(all.map((res) => res.status)).toEqual(Array(9).fill(200));
      expect(h.fake.tiles()).toHaveLength(9);
      expect(h.fake.peak()).toBe(1);
      const arrivals = h.fake.tiles().map((call) => call.at);
      for (let i = 1; i < arrivals.length; i += 1) {
        expect(arrivals[i]! - arrivals[i - 1]!).toBeGreaterThanOrEqual(480);
      }
      expect(Date.now() - started).toBeLessThan(10_000);
    }, 30_000);

    it('answers 429 with Retry-After to a request that waits too long, and never sends it', async () => {
      const who = await h.member();
      const t = tokenOf(who);
      h.app.get(SwipeTilesService).queue = new TurnQueue(0, 50);
      h.fake.answer(() => ({ delayMs: 400 }));
      const [first, second] = await Promise.all([
        h.tile(who, path('osm', CENTRE.x, CENTRE.y, t)),
        (async () => {
          await new Promise((resolve) => setTimeout(resolve, 100));
          return h.tile(who, path('osm', CENTRE.x + 1, CENTRE.y, t));
        })(),
      ]);
      expect(first.status).toBe(200);
      expect(second.status).toBe(429);
      expect(second.headers['retry-after']).toBe('1');
      expect(second.headers['x-satellite']).toBeUndefined();
      expect(h.fake.tiles()).toHaveLength(1);
    });
  });

  describe('the satellite layer', () => {
    it('comes from Esri every time with its real content type, and is never kept on disk', async () => {
      withEsri();
      const who = await h.member();
      const t = tokenOf(who);
      const first = await h.tile(who, path('sat', CENTRE.x, CENTRE.y, t));
      const second = await h.tile(who, path('sat', CENTRE.x, CENTRE.y, t));
      expect([first.status, second.status]).toEqual([200, 200]);
      expect(first.headers['content-type']).toBe('image/jpeg');
      expect(first.headers['x-content-type-options']).toBe('nosniff');
      expect(first.headers['referrer-policy']).toBe('no-referrer');
      expect(first.headers['cache-control']).toMatch(/no-store/);
      expect(Buffer.compare(first.body as Buffer, JPEG)).toBe(0);
      expect(esriCalls).toHaveLength(2);
      expect(h.fake.tiles()).toHaveLength(0);
      expect(await h.tileFiles()).toEqual([]);
      const url = new URL(esriCalls[0]!);
      expect(url.pathname).toBe(
        `/arcgis/rest/services/World_Imagery/MapServer/tile/15/${CENTRE.y}/${CENTRE.x}`,
      );
      // The key is on the wire to Esri and nowhere an answer can show it.
      expect(JSON.stringify(first.headers)).not.toContain(KEY);
      expect((first.body as Buffer).toString('latin1')).not.toContain(KEY);
    });

    it('opens the same nine tiles as the other layer and no more', async () => {
      withEsri();
      const who = await h.member();
      const t = tokenOf(who);
      expect((await h.tile(who, path('sat', CENTRE.x + 1, CENTRE.y - 1, t))).status).toBe(200);
      expect((await h.tile(who, path('sat', CENTRE.x + 2, CENTRE.y, t))).status).toBe(404);
      expect(esriCalls).toHaveLength(1);
    });

    it('answers 404 without a key, and 429 with the satellite header when the cap is reached', async () => {
      const who = await h.member();
      const t = tokenOf(who);
      expect((await h.tile(who, path('sat', CENTRE.x, CENTRE.y, t))).status).toBe(404);
      withEsri();
      vi.spyOn(h.config, 'esri', 'get').mockReturnValue({
        apiKey: KEY,
        dailyCap: 1,
        monthlyCap: 10_000,
      });
      expect((await h.tile(who, path('sat', CENTRE.x, CENTRE.y, t))).status).toBe(200);
      const paused = await h.tile(who, path('sat', CENTRE.x, CENTRE.y, t));
      expect(paused.status).toBe(429);
      expect(paused.headers['x-satellite']).toBe('paused');
      expect(esriCalls).toHaveLength(1);
    });

    it('stops at the day limit with the satellite header, which the other layer never carries', async () => {
      withEsri();
      const who = await h.member();
      const t = tokenOf(who);
      const handler = SwipePlacesController.prototype.satelliteTile as unknown as object;
      const original = Reflect.getMetadata('THROTTLER:LIMITday', handler) as number;
      expect(original).toBe(1500);
      Reflect.defineMetadata('THROTTLER:LIMITday', 3, handler);
      try {
        const statuses: number[] = [];
        let limited;
        for (let i = 0; i < 4; i += 1) {
          limited = await h.tile(who, path('sat', CENTRE.x, CENTRE.y, t));
          statuses.push(limited.status);
        }
        expect(statuses).toEqual([200, 200, 200, 429]);
        expect(limited!.headers['x-satellite']).toBe('paused');
        // The other layer is not counted by the day.
        for (let i = 0; i < 5; i += 1) {
          const res = await h.tile(who, path('osm', CENTRE.x, CENTRE.y, t));
          expect(res.status).toBe(200);
          expect(res.headers['x-satellite']).toBeUndefined();
        }
      } finally {
        Reflect.defineMetadata('THROTTLER:LIMITday', original, handler);
      }
    });

    it('answers 502 when Esri fails, and never writes the Esri key', async () => {
      withEsri();
      const lines: string[] = [];
      for (const level of ['log', 'warn', 'error', 'debug', 'verbose'] as const) {
        vi.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => {
          lines.push(args.map(String).join(' '));
        });
      }
      const who = await h.member();
      const x = 31337;
      const y = 27182;
      const t = tokenOf(who, { x, y });
      esriReply = () => new Response('no', { status: 500 });
      const res = await h.tile(who, path('sat', x, y, t));
      expect(res.status).toBe(502);
      expect(lines.some((line) => line.includes('Satellite tile'))).toBe(true);
      expect(lines.join('\n')).not.toMatch(/token=|AAPK/);
    });
  });
});

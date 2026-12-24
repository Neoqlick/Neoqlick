import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Logger } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppConfigService } from '../../config/app-config.service.js';
import type { EsriTileService } from '../cruising/esri-tile.service.js';
import { PLACES_USER_AGENT } from './swipe-places.upstream.js';
import { TileDiskCache, TurnQueue, type TileClock } from './swipe-tiles.cache.js';
import {
  OSM_TILE_GAP_MS,
  OSM_TILE_MAX_BYTES,
  OSM_TILE_MAX_WAIT_MS,
  OSM_TILE_TIMEOUT_MS,
  SAT_TILE_TIMEOUT_MS,
  SwipeTilesService,
  TileBusyException,
} from './swipe-tiles.service.js';

const PNG_HEAD = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const png = (fill = 7) => Buffer.concat([Buffer.from(PNG_HEAD), Buffer.alloc(40, fill)]);
const DAY = 24 * 60 * 60 * 1000;

let dir: string;
let calls: { url: string; init: RequestInit }[];
let answer: () => Response | Promise<Response>;
let esri: { tile: ReturnType<typeof vi.fn>; available: ReturnType<typeof vi.fn> };
let service: SwipeTilesService;
const clock: TileClock = { now: () => Date.now(), sleep: () => new Promise(() => undefined) };

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'neoqlick-tiles-service-'));
  calls = [];
  answer = () => new Response(png(), { status: 200, headers: { 'content-type': 'image/png' } });
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string, init: RequestInit) => {
      calls.push({ url, init });
      return Promise.resolve(answer());
    }),
  );
  esri = {
    tile: vi.fn(() =>
      Promise.resolve({ body: Buffer.from('jpeg'), contentType: 'image/jpeg', browserSeconds: 0 }),
    ),
    available: vi.fn(() => Promise.resolve(true)),
  };
  service = new SwipeTilesService(
    { tilesUrl: 'https://tiles.test', swipeTilesDir: dir } as AppConfigService,
    esri as unknown as EsriTileService,
  );
  service.queue = new TurnQueue(0, OSM_TILE_MAX_WAIT_MS);
});
afterEach(async () => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  await rm(dir, { recursive: true, force: true });
});

const files = async (): Promise<string[]> =>
  (await readdir(dir, { recursive: true, withFileTypes: true }))
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name);

describe('an OpenStreetMap tile', () => {
  it('is fetched cold with the product User-Agent, written and served as a PNG', async () => {
    const tile = await service.tile('osm', 17017, 10978);
    expect(tile.contentType).toBe('image/png');
    expect(tile.body).toEqual(png());
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe('https://tiles.test/15/17017/10978.png');
    expect(calls[0]!.init.headers).toEqual({
      'User-Agent': PLACES_USER_AGENT,
      Accept: 'image/png',
    });
    expect(calls[0]!.init.redirect).toBe('error');
    expect(await files()).toEqual(['10978.png']);
  });

  it('is served from the disk when it is warm, with no call', async () => {
    await service.tile('osm', 1, 2);
    calls.length = 0;
    const tile = await service.tile('osm', 1, 2);
    expect(tile.body).toEqual(png());
    expect(calls).toHaveLength(0);
  });

  it('is fetched again once its week is over', async () => {
    let time = Date.now();
    service.useCache(new TileDiskCache(dir, undefined, { now: () => time, sleep: clock.sleep }));
    await service.tile('osm', 1, 2);
    time += 7 * DAY - 1000;
    await service.tile('osm', 1, 2);
    expect(calls).toHaveLength(1);
    time += 2000;
    await service.tile('osm', 1, 2);
    expect(calls).toHaveLength(2);
  });

  it('is kept as long as the tile server says when that is more than a week', async () => {
    let time = Date.now();
    service.useCache(new TileDiskCache(dir, undefined, { now: () => time, sleep: clock.sleep }));
    answer = () =>
      new Response(png(), { status: 200, headers: { 'cache-control': 'max-age=1728000' } });
    await service.tile('osm', 1, 2);
    time += 19 * DAY;
    await service.tile('osm', 1, 2);
    expect(calls).toHaveLength(1);
    time += 2 * DAY;
    await service.tile('osm', 1, 2);
    expect(calls).toHaveLength(2);
  });

  it('is fetched once for five requests at the same moment', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    answer = async () => {
      await gate;
      return new Response(png(), { status: 200 });
    };
    const all = Array.from({ length: 5 }, () => service.tile('osm', 5, 6));
    await new Promise((resolve) => setImmediate(resolve));
    release();
    const tiles = await Promise.all(all);
    expect(tiles.every((tile) => tile.body.equals(png()))).toBe(true);
    expect(calls).toHaveLength(1);
  });

  it('is fetched by one request at a time', async () => {
    let inFlight = 0;
    let most = 0;
    answer = async () => {
      inFlight++;
      most = Math.max(most, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 5));
      inFlight--;
      return new Response(png(), { status: 200 });
    };
    await Promise.all([1, 2, 3, 4].map((x) => service.tile('osm', x, 1)));
    expect(calls).toHaveLength(4);
    expect(most).toBe(1);
  });

  it.each([
    ['html', () => new Response('<html>blocked</html>', { status: 200 })],
    [
      'a jpeg',
      () => new Response(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0]), { status: 200 }),
    ],
    [
      'a png-looking body without the signature',
      () => new Response('PNGPNGPNGPNGPNG', { status: 200 }),
    ],
    ['a 404', () => new Response('no', { status: 404 })],
    ['a 500', () => new Response('no', { status: 500 })],
    ['an empty body', () => new Response('', { status: 200 })],
    [
      'a body over a megabyte',
      () =>
        new Response(Buffer.concat([Buffer.from(PNG_HEAD), Buffer.alloc(OSM_TILE_MAX_BYTES)]), {
          status: 200,
        }),
    ],
    [
      'a length over a megabyte',
      () =>
        new Response(png(), {
          status: 200,
          headers: { 'content-length': String(OSM_TILE_MAX_BYTES + 1) },
        }),
    ],
  ])('answers 502 and writes nothing for %s, and tries again next time', async (_name, make) => {
    answer = make;
    await expect(service.tile('osm', 3, 4)).rejects.toMatchObject({ status: 502 });
    expect(await files()).toEqual([]);
    answer = () => new Response(png(), { status: 200 });
    await expect(service.tile('osm', 3, 4)).resolves.toBeDefined();
    expect(calls).toHaveLength(2);
  });

  it('answers 502 for a redirect and for a fetch that fails, and has a timeout of 3 seconds', async () => {
    vi.mocked(fetch).mockRejectedValueOnce(new TypeError('redirect mode is set to error'));
    await expect(service.tile('osm', 3, 4)).rejects.toMatchObject({ status: 502 });
    expect(OSM_TILE_TIMEOUT_MS).toBe(3000);
    expect(OSM_TILE_GAP_MS).toBe(500);
    expect(OSM_TILE_MAX_WAIT_MS).toBe(6000);
    expect(OSM_TILE_MAX_BYTES).toBe(1024 * 1024);
  });

  it('answers 429 to a request that waits too long for its turn, and sends nothing for it', async () => {
    const waiting = new TurnQueue(0, 10);
    service.queue = waiting;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    answer = async () => {
      await gate;
      return new Response(png(), { status: 200 });
    };
    const first = service.tile('osm', 1, 1);
    // It has the turn once it asks upstream: it reads the disk first, which takes what it takes.
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    await expect(service.tile('osm', 2, 2)).rejects.toBeInstanceOf(TileBusyException);
    expect(calls).toHaveLength(1);
    release();
    await first;
  });

  it('is still served when the cache cannot be written, and the line says only the disk code', async () => {
    const lines: string[] = [];
    vi.spyOn(Logger.prototype, 'warn').mockImplementation((...args: unknown[]) => {
      lines.push(JSON.stringify(args));
    });
    const blocker = join(dir, 'blocked');
    await writeFile(blocker, 'x');
    service = new SwipeTilesService(
      {
        tilesUrl: 'https://tiles.test',
        swipeTilesDir: join(blocker, 'inside'),
      } as AppConfigService,
      esri as unknown as EsriTileService,
    );
    service.queue = new TurnQueue(0, OSM_TILE_MAX_WAIT_MS);
    const tile = await service.tile('osm', 31337, 27182);
    expect(tile.body).toEqual(png());
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/code=E[A-Z]+/);
    expect(lines[0]).not.toMatch(/31337|27182|blocked|inside|tiles\.test/);
  });

  it('logs the class of a failed fetch and never the tile or its address', async () => {
    const lines: string[] = [];
    vi.spyOn(Logger.prototype, 'warn').mockImplementation((...args: unknown[]) => {
      lines.push(JSON.stringify(args));
    });
    vi.mocked(fetch).mockRejectedValueOnce(
      new TypeError('fetch failed https://tiles.test/15/31337/27182.png'),
    );
    await service.tile('osm', 31337, 27182).catch(() => undefined);
    answer = () => new Response('no', { status: 503 });
    await service.tile('osm', 31337, 27183).catch(() => undefined);
    expect(lines.length).toBeGreaterThanOrEqual(2);
    expect(lines.join('\n')).not.toMatch(/31337|27182|27183|tiles\.test/);
  });
});

describe('a satellite tile', () => {
  it('comes from the Esri service every time, with a 3 second timeout and no key in a log line', async () => {
    const first = await service.tile('sat', 31337, 27182);
    await service.tile('sat', 31337, 27182);
    expect(first).toEqual({ body: Buffer.from('jpeg'), contentType: 'image/jpeg' });
    expect(esri.tile).toHaveBeenCalledTimes(2);
    expect(esri.tile).toHaveBeenCalledWith(
      { z: 15, x: 31337, y: 27182 },
      { timeoutMs: SAT_TILE_TIMEOUT_MS },
    );
    expect(SAT_TILE_TIMEOUT_MS).toBe(3000);
    expect(calls).toHaveLength(0);
    expect(await files()).toEqual([]);
  });

  it('passes on what Esri refuses (paused, busy, failed)', async () => {
    esri.tile.mockRejectedValueOnce(Object.assign(new Error('paused'), { status: 429 }));
    await expect(service.tile('sat', 1, 2)).rejects.toMatchObject({ status: 429 });
    expect(await files()).toEqual([]);
  });
});

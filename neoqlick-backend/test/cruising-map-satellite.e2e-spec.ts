import 'reflect-metadata';
import fs from 'node:fs';
import { Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { PinoLogger } from 'nestjs-pino';
import request from 'supertest';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/app.setup.js';
import { signToken } from '../src/common/signed-token.js';
import { AppConfigService } from '../src/config/app-config.service.js';
import { MAP_TOKEN_DOMAIN } from '../src/modules/cruising/map-token.service.js';
import { UpstreamPacer, usagePeriods } from '../src/modules/cruising/map-tiles.rules.js';
import { EsriTileService } from '../src/modules/cruising/esri-tile.service.js';
import { EsriUsageRepository } from '../src/modules/cruising/esri-usage.repository.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

const KEY = 'AAPK-e2e-secret-key-do-not-leak-0123456789';
const SECRET = 'e2e-map-token-secret-e2e-map-token-secret';
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70, 0, 1, 9, 9, 9]);
const UPSTREAM = 'https://ibasemaps-api.arcgis.com/';

/** Barcelona's box, and the tile of its centre at zoom 10. */
const CITY = '2.1,41.3,2.2,41.4';
const CITY_TILE = '10/518/382';

type Caps = { dailyCap: number; monthlyCap: number };

/** Lifts the 20 a second spacing, so 600 tiles take no half minute (it has its own unit test). */
function fastUpstream(created: NestExpressApplication): void {
  Object.assign(created.get(EsriTileService), { pacer: new UpstreamPacer(100_000, 2_000) });
}

describe('Satellite tiles (e2e)', () => {
  let app: NestExpressApplication | undefined;
  let prisma: PrismaService;
  let fetchSpy: ReturnType<typeof vi.spyOn>;
  let logged: string[];
  let upstreamCalls: string[];
  let upstream: () => Promise<Response>;

  const realFetch = globalThis.fetch;

  async function boot(options: { key?: string | null; secret?: string | null } & Partial<Caps>) {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    const created = moduleRef.createNestApplication<NestExpressApplication>({ bufferLogs: true });
    configureApp(created);
    await created.init();
    const config = created.get(AppConfigService);
    const key = options.key === undefined ? KEY : options.key;
    vi.spyOn(config, 'esri', 'get').mockReturnValue(
      key === null
        ? null
        : {
            apiKey: key,
            dailyCap: options.dailyCap ?? 40_000,
            monthlyCap: options.monthlyCap ?? 1_200_000,
          },
    );
    vi.spyOn(config, 'placeTokenSecret', 'get').mockReturnValue(
      options.secret === null ? undefined : (options.secret ?? SECRET),
    );
    app = created;
    prisma = created.get(PrismaService);
    return created;
  }

  async function resetCounters() {
    await prisma.esriTileUsage.deleteMany();
  }

  const server = () => app!.getHttpServer();

  /** Asks for a token as the website's server would, with the visitor's address forwarded. */
  async function token(ip: string, bbox?: string) {
    const res = await request(server())
      .post('/v1/cruising/map/token')
      .set('X-Forwarded-For', ip)
      .send(bbox ? { bbox } : {});
    return res;
  }

  /** A tile request; every answer is checked for the key. */
  async function tile(path: string, t: string | undefined, ip: string) {
    const res = await request(server())
      .get(`/v1/cruising/map/satellite/${path}`)
      .query(t === undefined ? {} : { t })
      .set('X-Forwarded-For', ip)
      .buffer(true)
      .parse((r, done) => {
        const chunks: Buffer[] = [];
        r.on('data', (c: Buffer) => chunks.push(c));
        r.on('end', () => done(null, Buffer.concat(chunks)));
      });
    const everything = `${JSON.stringify(res.headers)}${(res.body as Buffer).toString('latin1')}`;
    expect(everything).not.toContain(KEY);
    expect(everything).not.toContain('token=');
    return res;
  }

  const issue = async (ip: string, bbox?: string): Promise<string> => {
    const res = await token(ip, bbox);
    expect(res.status).toBe(200);
    expect(res.body.satellite).toBe(true);
    return res.body.token as string;
  };

  beforeEach(() => {
    logged = [];
    for (const level of ['log', 'warn', 'error', 'debug', 'verbose'] as const) {
      vi.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => {
        logged.push(args.map(String).join(' '));
      });
    }
    upstreamCalls = [];
    upstream = () =>
      Promise.resolve(
        new Response(new Uint8Array(JPEG), {
          status: 200,
          headers: { 'content-type': 'image/jpeg', 'cache-control': 'max-age=3600' },
        }),
      );
    fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
      const url = String(input);
      if (url.startsWith(UPSTREAM)) {
        upstreamCalls.push(url);
        return upstream();
      }
      return realFetch(input, init);
    });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    if (app) {
      await resetCounters();
      await app.close();
      app = undefined;
    }
  });

  afterAll(() => {
    vi.restoreAllMocks();
  });

  describe('with the key', () => {
    it('hands out a token, proxies a tile with the key kept server side, and keeps no cache', async () => {
      await boot({});
      await resetCounters();
      const res = await token('203.0.113.5');
      expect(res.status).toBe(200);
      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.body.satellite).toBe(true);
      const left = Date.parse(res.body.expiresAt as string) - Date.now();
      expect(left).toBeGreaterThan(29 * 60_000);
      expect(left).toBeLessThanOrEqual(30 * 60_000);
      expect(JSON.stringify(res.body)).not.toContain(KEY);

      const got = await tile('5/7/9', res.body.token as string, '203.0.113.77');
      expect(got.status).toBe(200);
      expect(got.headers['content-type']).toBe('image/jpeg');
      expect(got.headers['cache-control']).toBe('private, max-age=3600');
      expect(Buffer.compare(got.body as Buffer, JPEG)).toBe(0);
      expect(upstreamCalls).toHaveLength(1);
      const url = new URL(upstreamCalls[0]!);
      expect(url.pathname).toBe('/arcgis/rest/services/World_Imagery/MapServer/tile/5/9/7');
      expect(url.searchParams.get('token')).toBe(KEY);

      // Nothing is shared: the same tile again is its own request to Esri.
      const again = await tile('5/7/9', res.body.token as string, '203.0.113.5');
      expect(again.status).toBe(200);
      expect(upstreamCalls).toHaveLength(2);

      // What the caps count, in the database: two tiles fetched.
      const { day, month } = usagePeriods(new Date());
      const rows = await prisma.esriTileUsage.findMany({ orderBy: { period: 'asc' } });
      expect(rows.map((r) => [r.period, r.tiles])).toEqual(
        [
          [day, 2],
          [month, 2],
        ].toSorted((a, b) => String(a[0]).localeCompare(String(b[0]))),
      );
    });

    it('refuses with 404, and never asks Esri, a token that is missing, forged, expired, from another network or out of its box', async () => {
      await boot({});
      const good = await issue('203.0.113.5');
      const box = await issue('203.0.113.5', CITY);
      const expired = signToken(SECRET, MAP_TOKEN_DOMAIN, {
        scope: 'map',
        exp: Math.floor(Date.now() / 1000) - 1,
        nonce: 'old',
        ip: '4:203.0.113',
      });
      const forged = signToken('another-secret-another-secret-another-one', MAP_TOKEN_DOMAIN, {
        scope: 'map',
        exp: Math.floor(Date.now() / 1000) + 600,
        nonce: 'forged',
        ip: '4:203.0.113',
      });
      const cases: [string, string, string | undefined, string][] = [
        ['missing', '5/7/9', undefined, '203.0.113.5'],
        ['garbage', '5/7/9', 'garbage', '203.0.113.5'],
        ['expired', '5/7/9', expired, '203.0.113.5'],
        ['forged', '5/7/9', forged, '203.0.113.5'],
        ['another network', '5/7/9', good, '198.51.100.9'],
        ['another /24', '5/7/9', good, '203.0.114.5'],
        ['out of its box', '3/0/0', box, '203.0.113.5'],
        ['zoom 0', '0/0/0', good, '203.0.113.5'],
        ['zoom 19', '19/0/0', good, '203.0.113.5'],
        ['past the grid', '2/4/0', good, '203.0.113.5'],
        ['not numbers', '5/a/9', good, '203.0.113.5'],
      ];
      for (const [, path, t, ip] of cases) {
        const res = await tile(path, t, ip);
        expect(res.status).toBe(404);
        expect(res.headers['x-satellite']).toBeUndefined();
      }
      expect(upstreamCalls).toHaveLength(0);
      // The same token is good where it should be: inside its box, on its own network.
      expect((await tile(CITY_TILE, box, '203.0.113.9')).status).toBe(200);
    });

    it('answers 429 with X-Satellite: paused past 600 tiles a minute from one IPv6 /64, whatever its addresses', async () => {
      const created = await boot({});
      fastUpstream(created);
      const t = await issue('2001:db8:abcd:1::1');
      for (let i = 0; i < 600; i++) {
        const res = await tile('12/2/2', t, `2001:db8:abcd:1:${i}::1`);
        expect(res.status).toBe(200);
      }
      const over = await tile('12/2/2', t, '2001:db8:abcd:1:ffff::7');
      expect(over.status).toBe(429);
      expect(over.headers['x-satellite']).toBe('paused');
      expect(over.headers['content-type']).toContain('application/problem+json');
    }, 60_000);

    it('gives 6 tokens an hour to a network, then 429', async () => {
      await boot({});
      for (let i = 0; i < 6; i++) expect((await token('203.0.113.60')).status).toBe(200);
      expect((await token('203.0.113.60')).status).toBe(429);
      expect((await token('203.0.114.61')).status).toBe(200);
    });

    it('counts the token quota per subscriber: one IPv6 /64 shares it, other /64s and IPv4 hosts do not', async () => {
      await boot({});
      for (let i = 0; i < 6; i++) {
        expect((await token(`2001:db8:abcd:1:${i}::${i + 1}`)).status).toBe(200);
      }
      // Another address of the same /64 is over the quota; the next /64 and the /48 are not.
      expect((await token('2001:db8:abcd:1:ffff::9')).status).toBe(429);
      expect((await token('2001:db8:abcd:2::1')).status).toBe(200);
      // IPv4: each address has its own quota, even inside one /24 (a carrier's range is shared).
      for (let i = 0; i < 6; i++) expect((await token('203.0.113.100')).status).toBe(200);
      expect((await token('203.0.113.100')).status).toBe(429);
      expect((await token('203.0.113.101')).status).toBe(200);
    });

    it('rejects a bbox that is not a box', async () => {
      await boot({});
      for (const bbox of ['1,2,3', 'a,b,c,d', '5,5,1,1', '-200,0,0,1']) {
        expect((await token('203.0.113.70', bbox)).status).toBe(400);
      }
    });

    it('keeps the map token out of the request line and the 5xx line, with the path in both', async () => {
      await boot({});
      const t = await issue('203.0.113.5');
      // The logger is one for the process, built silent for the tests: loud for this test only.
      const root = PinoLogger.root!;
      const quiet = root.level;
      root.level = 'debug';
      const written: string[] = [];
      const writeSync = fs.writeSync;
      const write = fs.write;
      vi.spyOn(fs, 'writeSync').mockImplementation(((
        fd: number,
        chunk: unknown,
        ...rest: never[]
      ) => {
        written.push(String(chunk));
        return (writeSync as (...args: unknown[]) => number)(fd, chunk, ...rest);
      }) as typeof fs.writeSync);
      vi.spyOn(fs, 'write').mockImplementation(((fd: number, chunk: unknown, ...rest: never[]) => {
        written.push(String(chunk));
        return (write as (...args: unknown[]) => void)(fd, chunk, ...rest);
      }) as typeof fs.write);
      try {
        expect((await tile('6/3/3', t, '203.0.113.5')).status).toBe(200);
        upstream = () => Promise.reject(new TypeError('fetch failed'));
        expect((await tile('6/4/4', t, '203.0.113.5')).status).toBe(502);
        await new Promise((resolve) => setTimeout(resolve, 300));
      } finally {
        root.level = quiet;
      }
      const requestLines = written.join('');
      // The positive controls: the capture has the request lines and the 5xx line.
      expect(requestLines).toContain('/v1/cruising/map/satellite/6/3/3');
      expect(requestLines).toContain('/v1/cruising/map/satellite/6/4/4');
      expect(logged.join('\n')).toContain(
        'Unhandled error on GET /v1/cruising/map/satellite/6/4/4',
      );
      expect(requestLines).not.toContain(t);
      expect(logged.join('\n')).not.toContain(t);
    });

    it('says 502 when Esri fails and keeps the key out of the answer and the logs', async () => {
      await boot({});
      const t = await issue('203.0.113.5');
      upstream = () =>
        Promise.reject(new TypeError(`fetch failed ${UPSTREAM}x/1/2/3?token=${KEY}`));
      const res = await tile('6/1/1', t, '203.0.113.5');
      expect(res.status).toBe(502);
      expect(logged.join('\n')).toContain('Satellite tile 6/1/1 failed');
      expect(logged.join('\n')).not.toContain(KEY);
      // An error that Esri answers with a body naming the token.
      upstream = () =>
        Promise.resolve(
          new Response(`{"error":{"message":"Invalid token ${KEY}"}}`, {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
        );
      const second = await tile('6/2/2', t, '203.0.113.5');
      expect(second.status).toBe(502);
      expect(logged.join('\n')).not.toContain(KEY);
      // Nothing was counted for tiles Esri did not return.
      const rows = await prisma.esriTileUsage.findMany();
      expect(rows.every((r) => r.tiles === 0)).toBe(true);
    });
  });

  describe('the caps', () => {
    it('pause satellite for everyone at the daily cap, and keep it paused after a restart', async () => {
      await boot({ dailyCap: 2 });
      await resetCounters();
      const t = await issue('203.0.113.5');
      expect((await tile('7/1/1', t, '203.0.113.5')).status).toBe(200);
      expect((await tile('7/2/2', t, '203.0.113.5')).status).toBe(200);
      const over = await tile('7/3/3', t, '203.0.113.5');
      expect(over.status).toBe(429);
      expect(over.headers['x-satellite']).toBe('paused');
      // A tile asked before is paused too, and a new page draws no toggle.
      const cached = await tile('7/1/1', t, '203.0.113.5');
      expect(cached.status).toBe(429);
      expect(cached.headers['x-satellite']).toBe('paused');
      const off = await token('198.51.100.5');
      expect(off.body).toEqual({ satellite: false, token: null, expiresAt: null });
      expect(upstreamCalls).toHaveLength(2);
      const { day } = usagePeriods(new Date());
      expect((await prisma.esriTileUsage.findUnique({ where: { period: day } }))?.tiles).toBe(2);

      // A deploy: a new process knows the count from the database, not from memory.
      await app!.close();
      app = undefined;
      await boot({ dailyCap: 2 });
      const again = await token('198.51.100.5');
      expect(again.body.satellite).toBe(false);
      const t2 = signToken(SECRET, MAP_TOKEN_DOMAIN, {
        scope: 'map',
        exp: Math.floor(Date.now() / 1000) + 600,
        nonce: 'after-restart',
        ip: '4:203.0.113',
      });
      const paused = await tile('7/4/4', t2, '203.0.113.5');
      expect(paused.status).toBe(429);
      expect(paused.headers['x-satellite']).toBe('paused');
      expect(upstreamCalls).toHaveLength(2);
    });

    it('pause at the monthly cap, and a day cap that stops a tile does not use up the month', async () => {
      await boot({ monthlyCap: 1 });
      await resetCounters();
      const t = await issue('203.0.113.5');
      expect((await tile('7/1/1', t, '203.0.113.5')).status).toBe(200);
      const over = await tile('7/2/2', t, '203.0.113.5');
      expect(over.status).toBe(429);
      expect(over.headers['x-satellite']).toBe('paused');
      expect((await token('198.51.100.5')).body.satellite).toBe(false);

      // The repository: the day's cap stops the tile and the month's count is given back.
      const repo = app!.get(EsriUsageRepository);
      const keys = { day: '2099-01-01', month: '2099-01' };
      expect(await repo.reserve(keys, { day: 2, month: 10 })).toEqual({ ok: true });
      expect(await repo.reserve(keys, { day: 2, month: 10 })).toEqual({ ok: true });
      expect(await repo.reserve(keys, { day: 2, month: 10 })).toEqual({
        ok: false,
        reached: 'day',
      });
      expect(await repo.usage(keys.day, keys.month)).toEqual({ day: 2, month: 2 });
      expect(await repo.reserve(keys, { day: 5, month: 2 })).toEqual({
        ok: false,
        reached: 'month',
      });
      expect(await repo.usage(keys.day, keys.month)).toEqual({ day: 2, month: 2 });
      await repo.release(keys);
      expect(await repo.usage(keys.day, keys.month)).toEqual({ day: 1, month: 1 });
      await prisma.esriTileUsage.deleteMany({ where: { period: { startsWith: '2099' } } });
    });

    it('never counts past a cap when many tiles are asked at once', async () => {
      await boot({ dailyCap: 5 });
      await resetCounters();
      const repo = app!.get(EsriUsageRepository);
      const keys = { day: '2099-02-01', month: '2099-02' };
      const results = await Promise.all(
        Array.from({ length: 25 }, () => repo.reserve(keys, { day: 5, month: 1000 })),
      );
      expect(results.filter((r) => r.ok)).toHaveLength(5);
      expect(await repo.usage(keys.day, keys.month)).toEqual({ day: 5, month: 5 });
      await prisma.esriTileUsage.deleteMany({ where: { period: { startsWith: '2099' } } });
    });
  });

  describe('without the key, or without the token secret', () => {
    it('answers 404 on the tile route and says satellite: false on the token route', async () => {
      await boot({ key: null });
      const res = await token('203.0.113.5');
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ satellite: false, token: null, expiresAt: null });
      const forged = signToken(SECRET, MAP_TOKEN_DOMAIN, {
        scope: 'map',
        exp: Math.floor(Date.now() / 1000) + 600,
        nonce: 'x',
        ip: '4:203.0.113',
      });
      const tileRes = await tile('5/7/9', forged, '203.0.113.5');
      expect(tileRes.status).toBe(404);
      expect(upstreamCalls).toHaveLength(0);
    });

    it('is off too when the token secret is missing', async () => {
      await boot({ secret: null });
      expect((await token('203.0.113.5')).body.satellite).toBe(false);
      expect((await tile('5/7/9', 'x'.repeat(40), '203.0.113.5')).status).toBe(404);
      expect(fetchSpy).not.toHaveBeenCalledWith(
        expect.stringContaining('arcgis'),
        expect.anything(),
      );
    });
  });
});

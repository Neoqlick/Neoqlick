import 'reflect-metadata';
import { BadGatewayException, Logger } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppConfigService } from '../../config/app-config.service.js';
import {
  EsriTileService,
  MAX_CACHED_TILES,
  SatelliteBusyException,
  SatellitePausedException,
} from './esri-tile.service.js';
import type { EsriUsage, EsriUsageRepository } from './esri-usage.repository.js';

const KEY = 'AAPK-the-secret-key-0123456789';
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);

/** The counters in memory, with the same cap rule as the repository. */
class FakeUsage {
  day = 0;
  month = 0;
  reserve = vi.fn(
    (_period: { day: string; month: string }, caps: { day: number; month: number }) => {
      if (this.month >= caps.month)
        return Promise.resolve({ ok: false as const, reached: 'month' as const });
      if (this.day >= caps.day)
        return Promise.resolve({ ok: false as const, reached: 'day' as const });
      this.day += 1;
      this.month += 1;
      return Promise.resolve({ ok: true as const });
    },
  );
  release = vi.fn(() => {
    this.day -= 1;
    this.month -= 1;
    return Promise.resolve();
  });
  usage = vi.fn((): Promise<EsriUsage> => Promise.resolve({ day: this.day, month: this.month }));
}

function image(headers: Record<string, string> = { 'cache-control': 'max-age=3600' }): Response {
  return new Response(new Uint8Array(JPEG), {
    status: 200,
    headers: { 'content-type': 'image/jpeg', ...headers },
  });
}

/** One tile, letting the pacer's wait (fake timers) pass. */
async function get(s: EsriTileService, tile: { z: number; x: number; y: number }) {
  const pending = s.tile(tile);
  await vi.advanceTimersByTimeAsync(100);
  return pending;
}

/** Everything an error shows: its text, its JSON, its message and the log lines. */
function everything(error: unknown, logged: string[]): string {
  return [String(error), JSON.stringify(error), (error as Error).message, ...logged].join('\n');
}

describe('EsriTileService', () => {
  let usage: FakeUsage;
  let fetchMock: ReturnType<typeof vi.fn>;
  let logged: string[];
  let esri: { apiKey: string; dailyCap: number; monthlyCap: number } | null;
  let secret: string | undefined;

  const service = () =>
    new EsriTileService(
      { esri, placeTokenSecret: secret } as unknown as AppConfigService,
      usage as unknown as EsriUsageRepository,
    );

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout'] });
    vi.setSystemTime(new Date('2026-12-04T10:00:00Z'));
    usage = new FakeUsage();
    esri = { apiKey: KEY, dailyCap: 1000, monthlyCap: 10_000 };
    secret = 'x'.repeat(40);
    fetchMock = vi.fn(() => Promise.resolve(image()));
    vi.stubGlobal('fetch', fetchMock);
    logged = [];
    for (const level of ['log', 'warn', 'error', 'debug', 'verbose'] as const) {
      vi.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => {
        logged.push(args.map(String).join(' '));
      });
    }
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('proxies a tile from Esri World Imagery with the key, in row-column order', async () => {
    const tile = await service().tile({ z: 5, x: 7, y: 9 });
    expect(Buffer.compare(tile.body, JPEG)).toBe(0);
    expect(tile.contentType).toBe('image/jpeg');
    const url = new URL(String(fetchMock.mock.calls[0]![0]));
    expect(url.origin).toBe('https://ibasemaps-api.arcgis.com');
    expect(url.pathname).toBe('/arcgis/rest/services/World_Imagery/MapServer/tile/5/9/7');
    expect(url.searchParams.get('token')).toBe(KEY);
  });

  it('is configured only with the key and the token secret', () => {
    expect(service().configured).toBe(true);
    secret = undefined;
    expect(service().configured).toBe(false);
    secret = 'x'.repeat(40);
    esri = null;
    expect(service().configured).toBe(false);
  });

  it('keeps a tile in memory for as long as Esri says, then asks again', async () => {
    const s = service();
    await s.tile({ z: 3, x: 1, y: 1 });
    await s.tile({ z: 3, x: 1, y: 1 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(usage.day).toBe(1);
    vi.setSystemTime(new Date('2026-12-04T11:00:01Z'));
    await s.tile({ z: 3, x: 1, y: 1 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('does not keep a tile Esri says not to keep, or says nothing about', async () => {
    fetchMock.mockImplementation(() => Promise.resolve(image({ 'cache-control': 'no-store' })));
    const s = service();
    await get(s, { z: 3, x: 1, y: 1 });
    await get(s, { z: 3, x: 1, y: 1 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    fetchMock.mockImplementation(() => Promise.resolve(image({})));
    await get(s, { z: 3, x: 2, y: 2 });
    await get(s, { z: 3, x: 2, y: 2 });
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it(`keeps at most ${MAX_CACHED_TILES} tiles, the oldest leaving first`, async () => {
    const s = service();
    for (let x = 0; x < MAX_CACHED_TILES + 1; x++) {
      const pending = s.tile({ z: 12, x, y: 0 });
      await vi.advanceTimersByTimeAsync(100);
      await pending;
    }
    expect(fetchMock).toHaveBeenCalledTimes(MAX_CACHED_TILES + 1);
    await s.tile({ z: 12, x: MAX_CACHED_TILES, y: 0 });
    expect(fetchMock).toHaveBeenCalledTimes(MAX_CACHED_TILES + 1);
    const again = s.tile({ z: 12, x: 0, y: 0 });
    await vi.advanceTimersByTimeAsync(100);
    await again;
    expect(fetchMock).toHaveBeenCalledTimes(MAX_CACHED_TILES + 2);
  });

  it('asks Esri once for the same tile wanted by two visitors at the same time', async () => {
    const s = service();
    await Promise.all([s.tile({ z: 4, x: 4, y: 4 }), s.tile({ z: 4, x: 4, y: 4 })]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(usage.day).toBe(1);
  });

  it('spaces the fetches to 20 a second and says busy beyond a short queue', async () => {
    const s = service();
    const results = Array.from({ length: 60 }, (_, x) =>
      s.tile({ z: 8, x, y: 0 }).then(
        () => 'ok',
        (error: unknown) => (error instanceof SatelliteBusyException ? 'busy' : 'other'),
      ),
    );
    await vi.advanceTimersByTimeAsync(3_000);
    const settled = await Promise.all(results);
    // 2 s of queue at 20 a second: 41 slots (0 to 2000 ms); the rest are told to try again.
    expect(settled.filter((r) => r === 'ok')).toHaveLength(41);
    expect(settled.filter((r) => r === 'busy')).toHaveLength(19);
    expect(fetchMock).toHaveBeenCalledTimes(41);
  });

  it('pauses over the daily cap, and the month, and counts nothing past them', async () => {
    esri = { apiKey: KEY, dailyCap: 2, monthlyCap: 100 };
    const s = service();
    await s.tile({ z: 6, x: 1, y: 1 });
    await vi.advanceTimersByTimeAsync(100);
    await s.tile({ z: 6, x: 2, y: 2 });
    await vi.advanceTimersByTimeAsync(100);
    await expect(s.tile({ z: 6, x: 3, y: 3 })).rejects.toBeInstanceOf(SatellitePausedException);
    // Paused for everyone, even for a tile the memory cache holds.
    await expect(s.tile({ z: 6, x: 1, y: 1 })).rejects.toBeInstanceOf(SatellitePausedException);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(await s.available()).toBe(false);
    // The next UTC day it is on again.
    vi.setSystemTime(new Date('2026-12-05T00:00:01Z'));
    usage.day = 0;
    expect(await s.available()).toBe(true);
  });

  it('pauses until the first of the next month over the monthly cap', async () => {
    esri = { apiKey: KEY, dailyCap: 100, monthlyCap: 1 };
    const s = service();
    await s.tile({ z: 6, x: 1, y: 1 });
    await vi.advanceTimersByTimeAsync(100);
    await expect(s.tile({ z: 6, x: 2, y: 2 })).rejects.toBeInstanceOf(SatellitePausedException);
    vi.setSystemTime(new Date('2026-12-31T23:59:00Z'));
    expect(await s.available()).toBe(false);
    vi.setSystemTime(new Date('2027-01-01T00:00:01Z'));
    usage.month = 0;
    usage.day = 0;
    expect(await s.available()).toBe(true);
  });

  it('is unavailable at once when the counters read from the database are already at a cap', async () => {
    usage.day = 1000;
    expect(await service().available()).toBe(false);
    usage.day = 0;
    usage.month = 10_000;
    expect(await service().available()).toBe(false);
    usage.month = 5;
    expect(await service().available()).toBe(true);
  });

  it('is unavailable without the key or without the token secret', async () => {
    secret = undefined;
    expect(await service().available()).toBe(false);
    secret = 'x'.repeat(40);
    esri = null;
    expect(await service().available()).toBe(false);
  });

  describe('when Esri fails, the key stays out of the error and the log', () => {
    it('on a network error that names the URL with the key', async () => {
      fetchMock.mockRejectedValue(
        new TypeError(`fetch failed: https://ibasemaps-api.arcgis.com/x/1/2/3?token=${KEY}`),
      );
      const error = await service()
        .tile({ z: 3, x: 1, y: 2 })
        .catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(BadGatewayException);
      expect(everything(error, logged)).not.toContain(KEY);
      expect(logged.join('\n')).toContain('Satellite tile 3/1/2 failed');
      expect(logged.join('\n')).not.toContain('token=AAPK');
    });

    it('on a token error (Esri answers 200 with JSON, or 498/499)', async () => {
      fetchMock.mockResolvedValueOnce(
        new Response(`{"error":{"code":498,"message":"Invalid token ${KEY}"}}`, {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      );
      const error = await service()
        .tile({ z: 3, x: 1, y: 2 })
        .catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(BadGatewayException);
      expect(everything(error, logged)).not.toContain(KEY);

      fetchMock.mockResolvedValueOnce(new Response('Token Required', { status: 499 }));
      const second = await service()
        .tile({ z: 3, x: 5, y: 2 })
        .catch((caught: unknown) => caught);
      expect(second).toBeInstanceOf(BadGatewayException);
      expect(everything(second, logged)).not.toContain(KEY);
    });

    it('and a tile that Esri did not return is not counted', async () => {
      fetchMock.mockRejectedValue(new Error('boom'));
      await service()
        .tile({ z: 3, x: 1, y: 2 })
        .catch(() => undefined);
      expect(usage.release).toHaveBeenCalledTimes(1);
      expect(usage.day).toBe(0);
      expect(usage.month).toBe(0);
    });
  });
});

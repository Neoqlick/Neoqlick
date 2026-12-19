import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Logger } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppConfigService } from '../../config/app-config.service.js';
import {
  PLACES_USER_AGENT,
  PlacesBusyException,
  PlacesUnavailableException,
  PlacesUpstream,
} from './swipe-places.upstream.js';

const fixture = (name: string): string =>
  readFileSync(join(import.meta.dirname, '../../../test/fixtures', name), 'utf8');

/** A clock a test moves by hand; a sleep only records its length, so no test waits for a real second. */
function clockAt(start = 1_000_000) {
  const state = { time: start, slept: [] as number[] };
  return {
    state,
    now: () => state.time,
    sleep: (ms: number) => {
      state.slept.push(ms);
      // A turn of the event loop: a request that waits comes after one that is already answered.
      return new Promise<void>((resolve) => setImmediate(resolve));
    },
  };
}

function build(base = 'https://photon.test') {
  const upstream = new PlacesUpstream({ placesSearchUrl: base } as AppConfigService);
  const clock = clockAt();
  upstream.clock = clock;
  return { upstream, clock };
}

const ok = (body: string, init: ResponseInit = {}) =>
  new Response(body, { status: 200, headers: { 'content-type': 'application/json' }, ...init });

describe('the call to the place search service', () => {
  let calls: { url: string; init: RequestInit }[];
  let answer: () => Response | Promise<Response>;

  beforeEach(() => {
    calls = [];
    answer = () => ok(fixture('photon-reverse.json'));
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string, init: RequestInit) => {
        calls.push({ url, init });
        return Promise.resolve(answer());
      }),
    );
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('asks /reverse for the position with the parameters the server chose, nothing else', async () => {
    const { upstream } = build();
    const found = await upstream.nearby(50.941, 6.958);
    expect(found.length).toBeGreaterThan(5);
    const url = new URL(calls[0]!.url);
    expect(url.origin + url.pathname).toBe('https://photon.test/reverse');
    expect([...new Set(url.searchParams.keys())].toSorted()).toEqual([
      'lat',
      'limit',
      'lon',
      'osm_tag',
      'radius',
    ]);
    expect(url.searchParams.get('lat')).toBe('50.941');
    expect(url.searchParams.get('lon')).toBe('6.958');
    expect(url.searchParams.get('radius')).toBe('1');
    expect(url.searchParams.get('limit')).toBe('30');
    expect(url.searchParams.getAll('osm_tag')).toEqual([
      'amenity',
      'shop',
      'leisure',
      'tourism',
      'office',
      'place',
    ]);
  });

  it('asks /api with the text, a limit above ten and the bias at two decimals', async () => {
    const { upstream } = build();
    answer = () => ok(fixture('photon-search.json'));
    await upstream.search('bar &limit=500#', { lat: 41.385, lon: -3.703 });
    const url = new URL(calls[0]!.url);
    expect(url.pathname).toBe('/api');
    expect([...new Set(url.searchParams.keys())].toSorted()).toEqual([
      'lat',
      'limit',
      'lon',
      'osm_tag',
      'q',
    ]);
    expect(url.searchParams.get('q')).toBe('bar &limit=500#');
    expect(url.searchParams.get('limit')).toBe('20');
    expect(url.searchParams.get('lat')).toBe('41.39');
    expect(url.searchParams.get('lon')).toBe('-3.70');
    // The text travels percent-encoded: no second "limit" slipped into the query.
    expect(calls[0]!.url).not.toContain('&limit=500');
  });

  it('sends no position with a search that has none', async () => {
    const { upstream } = build();
    answer = () => ok(fixture('photon-search.json'));
    await upstream.search('bar sol');
    const url = new URL(calls[0]!.url);
    expect(url.searchParams.has('lat')).toBe(false);
    expect(url.searchParams.has('lon')).toBe(false);
  });

  it('puts the path once, with or without a slash at the end of the address and with a prefix', async () => {
    for (const base of ['https://photon.test', 'https://photon.test/prefix']) {
      calls.length = 0;
      await build(base).upstream.nearby(1, 2);
      expect(new URL(calls[0]!.url).pathname).toBe(
        `${new URL(base).pathname.replace(/\/$/, '')}/reverse`,
      );
    }
  });

  it('identifies the product and nothing else, and never follows a redirect', async () => {
    const { upstream } = build();
    await upstream.nearby(1, 2);
    const init = calls[0]!.init;
    expect(init.headers).toEqual({ 'User-Agent': PLACES_USER_AGENT, Accept: 'application/json' });
    expect(PLACES_USER_AGENT).toBe('Neoqlick/1.0 (+https://neoqlick.com; hello@neoqlick.com)');
    expect(init.redirect).toBe('error');
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(init.body).toBeUndefined();
    expect(init.method ?? 'GET').toBe('GET');
  });

  it('spaces the requests one second apart, and says busy to the fifth at once', async () => {
    const { upstream, clock } = build();
    const results = await Promise.allSettled(
      Array.from({ length: 5 }, () => upstream.nearby(1, 2)),
    );
    expect(results.slice(0, 4).every((result) => result.status === 'fulfilled')).toBe(true);
    expect(results[4]).toMatchObject({ status: 'rejected' });
    expect((results[4] as PromiseRejectedResult).reason).toBeInstanceOf(PlacesBusyException);
    expect(clock.state.slept).toEqual([1000, 2000, 3000]);
    // The fifth was never sent.
    expect(calls).toHaveLength(4);
  });

  it('treats a Photon 429 as a pause of at least 60 seconds and sends nothing queued during it', async () => {
    const { upstream, clock } = build();
    answer = () => new Response('slow down', { status: 429, headers: { 'retry-after': '90' } });
    const first = upstream.nearby(1, 2);
    const queued = [upstream.nearby(1, 2), upstream.nearby(1, 2)];
    const results = await Promise.allSettled([first, ...queued]);
    for (const result of results) {
      expect((result as PromiseRejectedResult).reason).toBeInstanceOf(PlacesBusyException);
    }
    // Only the first request went out; the queued two re-checked the pause before sending.
    expect(calls).toHaveLength(1);
    // For the pause the header's value counts (90 s), and a request in it is not sent.
    clock.state.time += 80_000;
    await expect(upstream.nearby(1, 2)).rejects.toBeInstanceOf(PlacesBusyException);
    expect(calls).toHaveLength(1);
    clock.state.time += 11_000;
    answer = () => ok(fixture('photon-reverse.json'));
    await expect(upstream.nearby(1, 2)).resolves.toBeDefined();
    expect(calls).toHaveLength(2);
  });

  it('pauses at least 60 seconds when the header asks for less or says nothing', async () => {
    for (const header of [{ 'retry-after': '3' }, {}, { 'retry-after': 'soon' }]) {
      calls.length = 0;
      const { upstream, clock } = build();
      answer = () => new Response('', { status: 429, headers: header });
      await expect(upstream.nearby(1, 2)).rejects.toBeInstanceOf(PlacesBusyException);
      clock.state.time += 59_000;
      await expect(upstream.nearby(1, 2)).rejects.toBeInstanceOf(PlacesBusyException);
      expect(calls).toHaveLength(1);
      clock.state.time += 2_000;
      answer = () => ok(fixture('photon-reverse.json'));
      await upstream.nearby(1, 2);
      expect(calls).toHaveLength(2);
    }
  });

  it.each([400, 404, 500, 502, 503])('answers 502 for a status %s', async (status) => {
    const { upstream } = build();
    answer = () => new Response('x', { status });
    await expect(upstream.nearby(1, 2)).rejects.toBeInstanceOf(PlacesUnavailableException);
  });

  it.each([
    ['html', '<html>maintenance</html>'],
    ['an empty body', ''],
    ['truncated json', '{"features":[{"type":'],
  ])('answers 502 for %s', async (_name, body) => {
    const { upstream } = build();
    answer = () => ok(body);
    await expect(upstream.nearby(1, 2)).rejects.toBeInstanceOf(PlacesUnavailableException);
  });

  it('lists nothing, not an error, for a collection with no usable feature', async () => {
    const { upstream } = build();
    for (const body of ['{"features":"no"}', '{}', '{"features":[1,null,{}]}']) {
      answer = () => ok(body);
      await expect(upstream.nearby(1, 2)).resolves.toEqual([]);
    }
  });

  it('refuses an answer over 512 KB by its length and by its bytes', async () => {
    const { upstream } = build();
    answer = () => ok('{}', { headers: { 'content-length': String(600 * 1024) } });
    await expect(upstream.nearby(1, 2)).rejects.toBeInstanceOf(PlacesUnavailableException);
    answer = () => ok(`{"features":[],"pad":"${'x'.repeat(600 * 1024)}"}`);
    await expect(upstream.nearby(1, 2)).rejects.toBeInstanceOf(PlacesUnavailableException);
  });

  it('answers 502 when the request fails or times out', async () => {
    const { upstream } = build();
    upstream.timeoutMs = 20;
    vi.mocked(fetch).mockImplementationOnce(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          (init as RequestInit).signal!.addEventListener('abort', () =>
            reject(new Error('aborted')),
          );
        }),
    );
    await expect(upstream.nearby(1, 2)).rejects.toBeInstanceOf(PlacesUnavailableException);
  });

  it('logs the status or the error class and never the URL, the query or the position', async () => {
    const lines: string[] = [];
    for (const method of ['warn', 'error', 'log', 'debug', 'verbose'] as const) {
      vi.spyOn(Logger.prototype, method).mockImplementation((...args: unknown[]) => {
        lines.push(JSON.stringify(args));
      });
    }
    const { upstream } = build();
    vi.mocked(fetch).mockRejectedValueOnce(
      new TypeError('fetch failed: https://photon.test/api?q=SECRETQ&lat=41.385&lon=2.173', {
        cause: new Error('connect ECONNREFUSED lat=41.385'),
      }),
    );
    let caught: unknown;
    await upstream.search('SECRETQ', { lat: 41.385, lon: 2.173 }).catch((error: unknown) => {
      caught = error;
    });
    answer = () => new Response('x', { status: 503 });
    await upstream.nearby(41.385, 2.173).catch(() => undefined);
    expect(caught).toBeInstanceOf(PlacesUnavailableException);
    expect(lines.length).toBeGreaterThanOrEqual(2);
    const everything = lines.join('\n') + JSON.stringify((caught as Error).message);
    expect(everything).toContain('TypeError');
    expect(everything).toContain('503');
    expect(everything).not.toMatch(/SECRETQ|41\.385|2\.173|photon\.test|ECONNREFUSED/);
    // Nothing of the cause travels in the exception either.
    expect((caught as Error).cause).toBeUndefined();
    expect(JSON.stringify((caught as PlacesUnavailableException).getResponse())).not.toMatch(
      /SECRETQ|41\.385|photon\.test/,
    );
  });
});

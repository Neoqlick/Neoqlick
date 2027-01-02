import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const jar = vi.hoisted(() => ({ token: 'session-token' as string | undefined }));
vi.mock('server-only', () => ({}));
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: () => (jar.token ? { value: jar.token } : undefined) }),
  headers: async () => new Headers({ 'x-real-ip': '203.0.113.9', 'user-agent': 'UA/1' }),
}));
vi.mock('@/lib/env', () => ({ env: { API_URL: 'http://api.test/v1' } }));
const apiFetch = vi.hoisted(() => vi.fn());
vi.mock('./client', () => ({ apiFetch }));

import { fetchPlaceTile, getPlacePage, nearbyPlaces, searchPlaces } from './swipe-places';

const upstream = vi.fn<typeof fetch>();
const png = (init: ResponseInit = {}) =>
  new Response('PNG', {
    status: 200,
    headers: { 'Content-Type': 'image/png' },
    ...init,
  });

beforeEach(() => {
  jar.token = 'session-token';
  upstream.mockReset();
  apiFetch.mockReset();
  vi.stubGlobal('fetch', upstream);
});
afterEach(() => vi.unstubAllGlobals());

describe('the lookups', () => {
  it('sends the position in the body of a POST, never in an address, with the visitor’s address', async () => {
    apiFetch.mockResolvedValue({ items: [{ token: 't', name: 'Cafe' }] });
    const items = await nearbyPlaces({ lat: 40.417, lon: -3.704 });
    expect(items).toEqual([{ token: 't', name: 'Cafe', kind: null, area: null }]);
    const [path, options] = apiFetch.mock.calls[0]!;
    expect(path).toBe('/swipe/places/nearby');
    expect(options).toMatchObject({
      method: 'POST',
      body: { lat: 40.417, lon: -3.704 },
      auth: 'required',
      forwardClientIp: true,
    });
    expect(options).not.toHaveProperty('query');
  });

  it('sends the typed text in the body too, and the position only when there is one', async () => {
    apiFetch.mockResolvedValue({ items: [] });
    await searchPlaces('Cafe', { lat: 40.417, lon: -3.704 });
    await searchPlaces('Cafe', null);
    expect(apiFetch.mock.calls[0]![0]).toBe('/swipe/places/search');
    expect(apiFetch.mock.calls[0]![1].body).toEqual({ q: 'Cafe', lat: 40.417, lon: -3.704 });
    expect(apiFetch.mock.calls[1]![1].body).toEqual({ q: 'Cafe' });
    for (const [path, options] of apiFetch.mock.calls) {
      expect(path).not.toMatch(/Cafe|40\.417/);
      expect(options).not.toHaveProperty('query');
    }
  });

  it('asks for a place page with the Flash and the context in the query, the key encoded', async () => {
    apiFetch.mockResolvedValue({});
    await getPlacePage('N1', { flash: 'F1', highlight: 'H1' });
    expect(apiFetch.mock.calls[0]![0]).toBe('/swipe/places/N1');
    expect(apiFetch.mock.calls[0]![1]).toMatchObject({
      auth: 'required',
      query: { flash: 'F1', highlight: 'H1' },
    });
    await getPlacePage('a/b', { flash: 'F1' });
    expect(apiFetch.mock.calls[1]![0]).toBe('/swipe/places/a%2Fb');
  });
});

describe('a map tile, passed on from the API', () => {
  it('sends the session, and never asks for one when there is none', async () => {
    jar.token = undefined;
    const res = await fetchPlaceTile('osm', '15', '1', '2', 'tok');
    expect(res.status).toBe(401);
    expect(upstream).not.toHaveBeenCalled();
    expect(res.headers.get('Cache-Control')).toBe('private, no-store');
  });

  it('asks the API for the tile with the bearer, the token encoded and the visitor’s address', async () => {
    upstream.mockResolvedValue(png());
    await fetchPlaceTile('sat', '15', '16046', '12355', 'a b&c');
    const [url, init] = upstream.mock.calls[0]!;
    expect(url).toBe('http://api.test/v1/swipe/tiles/sat/15/16046/12355.png?t=a%20b%26c');
    expect(init).toMatchObject({ redirect: 'manual', cache: 'no-store' });
    expect(init?.headers).toMatchObject({
      Authorization: 'Bearer session-token',
      'X-Forwarded-For': '203.0.113.9',
    });
  });

  it('answers a picture with private, no-store, no-referrer, nosniff and noindex headers', async () => {
    upstream.mockResolvedValue(png());
    const res = await fetchPlaceTile('osm', '15', '1', '2', 'tok');
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('image/png');
    expect(res.headers.get('Cache-Control')).toBe('private, no-store');
    expect(res.headers.get('Referrer-Policy')).toBe('no-referrer');
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(res.headers.get('X-Robots-Tag')).toBe('noindex');
    expect(await res.text()).toBe('PNG');
  });

  it('passes on only an image: anything else from the API is a 502', async () => {
    for (const type of ['text/html', 'application/json', 'image/svg+xml', '']) {
      upstream.mockResolvedValueOnce(png({ headers: type ? { 'Content-Type': type } : {} }));
      expect((await fetchPlaceTile('osm', '15', '1', '2', 'tok')).status).toBe(502);
    }
    upstream.mockResolvedValueOnce(png({ headers: { 'Content-Type': 'image/jpeg' } }));
    expect((await fetchPlaceTile('sat', '15', '1', '2', 'tok')).status).toBe(200);
  });

  it('passes on a 401, 404 and 429 as they are, and every other failure as 502 with no body', async () => {
    for (const [status, expected] of [
      [401, 401],
      [404, 404],
      [429, 429],
      [400, 502],
      [500, 502],
      [503, 502],
    ] as const) {
      upstream.mockResolvedValueOnce(new Response('secret detail', { status }));
      const res = await fetchPlaceTile('osm', '15', '1', '2', 'tok');
      expect(res.status).toBe(expected);
      expect(await res.text()).toBe('');
    }
  });

  it('passes on Retry-After of a busy queue (digits only) and the paused satellite, for satellite only', async () => {
    upstream.mockResolvedValueOnce(
      new Response(null, { status: 429, headers: { 'Retry-After': '2', 'X-Satellite': 'paused' } }),
    );
    const sat = await fetchPlaceTile('sat', '15', '1', '2', 'tok');
    expect(sat.headers.get('Retry-After')).toBe('2');
    expect(sat.headers.get('X-Satellite')).toBe('paused');
    upstream.mockResolvedValueOnce(
      new Response(null, { status: 429, headers: { 'Retry-After': '2', 'X-Satellite': 'paused' } }),
    );
    const osm = await fetchPlaceTile('osm', '15', '1', '2', 'tok');
    expect(osm.headers.get('Retry-After')).toBe('2');
    expect(osm.headers.get('X-Satellite')).toBeNull();
    upstream.mockResolvedValueOnce(
      new Response(null, { status: 429, headers: { 'Retry-After': 'Wed, 21 Oct 2026' } }),
    );
    expect(
      (await fetchPlaceTile('osm', '15', '1', '2', 'tok')).headers.get('Retry-After'),
    ).toBeNull();
  });

  it('is a 502 when the API cannot be reached, and never follows a redirect', async () => {
    upstream.mockRejectedValueOnce(new Error('down'));
    expect((await fetchPlaceTile('osm', '15', '1', '2', 'tok')).status).toBe(502);
    upstream.mockResolvedValueOnce(
      new Response(null, { status: 302, headers: { Location: 'http://evil' } }),
    );
    expect((await fetchPlaceTile('osm', '15', '1', '2', 'tok')).status).toBe(502);
  });
});

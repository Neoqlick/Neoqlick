import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/headers', () => ({
  headers: async () =>
    new Headers({
      'x-real-ip': '203.0.113.9',
      'user-agent': 'TestBrowser/1',
      cookie: 'cq_at=secret',
    }),
}));

import { GET } from './[z]/[x]/[y]/route';

const TOKEN = 'valid.token-value_0123456789';
const upstream = vi.fn<typeof fetch>();

function ask(z: string, x: string, y: string, query = `?t=${TOKEN}`) {
  return GET(new Request(`https://cruising.neoqlick.com/es/api/satellite/${z}/${x}/${y}${query}`), {
    params: Promise.resolve({ z, x, y }),
  });
}

beforeEach(() => {
  upstream.mockReset();
  vi.stubGlobal('fetch', upstream);
});

describe('GET /{locale}/cruising/api/satellite/[z]/[x]/[y]', () => {
  it('asks the API for the tile with the token and the visitor, and sends the image back', async () => {
    upstream.mockResolvedValue(
      new Response('IMG', {
        status: 200,
        headers: {
          'Content-Type': 'image/jpeg',
          'Cache-Control': 'public, max-age=900',
          'Set-Cookie': 'a=b',
          Server: 'nginx',
          'X-Esri-Key': 'leak',
        },
      }),
    );
    const response = await ask('12', '2048', '1500');
    const [url, init] = upstream.mock.calls[0] as [string, RequestInit];
    expect(url).toMatch(
      /\/cruising\/map\/satellite\/12\/2048\/1500\?t=valid\.token-value_0123456789$/,
    );
    const sent = new Headers(init.headers);
    expect(sent.get('X-Forwarded-For')).toBe('203.0.113.9');
    expect(sent.get('User-Agent')).toBe('TestBrowser/1');
    // The visitor's cookies never go to the API.
    expect(sent.has('cookie')).toBe(false);
    expect(sent.has('authorization')).toBe(false);
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('IMG');
    expect(response.headers.get('Cache-Control')).toBe('public, max-age=900');
    expect(response.headers.get('Content-Type')).toBe('image/jpeg');
    expect(response.headers.has('Set-Cookie')).toBe(false);
    expect(response.headers.has('Server')).toBe(false);
    expect(response.headers.has('X-Esri-Key')).toBe(false);
  });

  it('answers 429 with X-Satellite: paused when the API says satellite is paused', async () => {
    upstream.mockResolvedValue(
      new Response('{"detail":"paused"}', {
        status: 429,
        headers: {
          'X-Satellite': 'paused',
          'Content-Type': 'application/json',
          'Retry-After': '60',
        },
      }),
    );
    const response = await ask('3', '1', '1');
    expect(response.status).toBe(429);
    expect(response.headers.get('X-Satellite')).toBe('paused');
    expect(response.headers.get('Content-Type')).toBeNull();
    expect(await response.text()).toBe('');
  });

  it('passes a private Cache-Control through unchanged, never public and never s-maxage', async () => {
    upstream.mockResolvedValue(
      new Response('IMG', {
        headers: { 'Content-Type': 'image/png', 'Cache-Control': 'private, max-age=900' },
      }),
    );
    const response = await ask('3', '1', '1');
    expect(response.headers.get('Cache-Control')).toBe('private, max-age=900');
    expect(response.headers.get('Cache-Control')).not.toMatch(/public|s-maxage/);
  });

  it("answers a plain 429 (a quota) without the pause header, with the API's Retry-After", async () => {
    upstream.mockResolvedValue(
      new Response(null, { status: 429, headers: { 'Retry-After': '12' } }),
    );
    const response = await ask('3', '1', '1');
    expect(response.status).toBe(429);
    expect(response.headers.has('X-Satellite')).toBe(false);
    expect(response.headers.get('Retry-After')).toBe('12');
  });

  it("passes the API's 404 and turns anything else into a 502", async () => {
    upstream.mockResolvedValueOnce(new Response(null, { status: 404 }));
    expect((await ask('3', '1', '1')).status).toBe(404);
    upstream.mockResolvedValueOnce(new Response('boom', { status: 500 }));
    expect((await ask('3', '1', '1')).status).toBe(502);
    upstream.mockRejectedValueOnce(new Error('down'));
    expect((await ask('3', '1', '1')).status).toBe(502);
  });

  it('never asks the API without a well-formed token or with a bad coordinate', async () => {
    expect((await ask('3', '1', '1', '')).status).toBe(404);
    expect((await ask('3', '1', '1', '?t=x')).status).toBe(404);
    expect((await ask('3', '1', '1', '?t=bad%20token%20with%20spaces%20in%20it')).status).toBe(404);
    expect((await ask('3', '-1', '1')).status).toBe(404);
    expect((await ask('3', '1', '1.5')).status).toBe(404);
    expect((await ask('3e2', '1', '1')).status).toBe(404);
    expect(upstream).not.toHaveBeenCalled();
  });
});

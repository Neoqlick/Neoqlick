import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const jar = vi.hoisted(() => ({ token: 'session-token' as string | undefined }));
vi.mock('server-only', () => ({}));
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: () => (jar.token ? { value: jar.token } : undefined) }),
}));
vi.mock('@/lib/env', () => ({ env: { API_URL: 'http://api.test/v1' } }));
vi.mock('./client', () => ({ apiFetch: vi.fn() }));

import { fetchRecordingVideo } from './swipe-recordings';

const ID = '0b1f5c2e-3a4d-4e6f-8a9b-0c1d2e3f4a5b';
const PATH = `/swipe/live-recordings/${ID}/video`;
const upstream = vi.fn<typeof fetch>();

beforeEach(() => {
  jar.token = 'session-token';
  upstream.mockReset();
  vi.stubGlobal('fetch', upstream);
});
afterEach(() => vi.unstubAllGlobals());

const ask = (headers: Record<string, string> = {}, download = false) =>
  fetchRecordingVideo(PATH, new Request('https://swipe.test/x', { headers }), download);

describe('a recording of a Live, passed on from the API', () => {
  it('sends the session and never an address that works without one', async () => {
    jar.token = undefined;
    const res = await ask();
    expect(res.status).toBe(401);
    expect(upstream).not.toHaveBeenCalled();
    expect(res.headers.get('Cache-Control')).toBe('private, no-store');
  });

  it('forwards Range and If-Range, and asks the API for what it was asked', async () => {
    upstream.mockResolvedValue(new Response('abc', { status: 206 }));
    await ask({ Range: 'bytes=10-19', 'If-Range': '"etag-1"' });
    const [url, init] = upstream.mock.calls[0]!;
    expect(url).toBe(`http://api.test/v1${PATH}`);
    expect(init?.headers).toMatchObject({
      Authorization: 'Bearer session-token',
      Range: 'bytes=10-19',
      'If-Range': '"etag-1"',
    });
  });

  it('forwards an If-Range only with a Range, and drops a Range that is not bytes', async () => {
    upstream.mockResolvedValue(new Response('abc', { status: 200 }));
    await ask({ 'If-Range': '"etag-1"' });
    expect(upstream.mock.calls[0]![1]?.headers).not.toHaveProperty('If-Range');
    await ask({ Range: 'items=0-5' });
    expect(upstream.mock.calls[1]![1]?.headers).not.toHaveProperty('Range');
  });

  it('adds ?download=1 only for a download', async () => {
    upstream.mockResolvedValue(new Response('abc', { status: 200 }));
    await ask({}, true);
    expect(upstream.mock.calls[0]![0]).toBe(`http://api.test/v1${PATH}?download=1`);
    await ask({}, false);
    expect(upstream.mock.calls[1]![0]).toBe(`http://api.test/v1${PATH}`);
  });

  it('returns the status and the headers of the bytes, and adds that it is private', async () => {
    upstream.mockResolvedValue(
      new Response('abc', {
        status: 206,
        headers: {
          'Content-Type': 'video/mp4',
          'Content-Range': 'bytes 0-2/10',
          'Content-Length': '3',
          'Content-Disposition': 'attachment; filename="live.mp4"',
          Vary: 'Origin',
          'Set-Cookie': 'x=1',
        },
      }),
    );
    const res = await ask({ Range: 'bytes=0-2' }, true);
    expect(res.status).toBe(206);
    expect(res.headers.get('Content-Range')).toBe('bytes 0-2/10');
    expect(res.headers.get('Content-Type')).toBe('video/mp4');
    expect(res.headers.get('Content-Disposition')).toBe('attachment; filename="live.mp4"');
    expect(res.headers.get('Vary')).toBe('Origin');
    expect(res.headers.get('Accept-Ranges')).toBe('bytes');
    expect(res.headers.get('Cache-Control')).toBe('private, no-store');
    expect(res.headers.get('X-Robots-Tag')).toBe('noindex');
    expect(res.headers.get('Referrer-Policy')).toBe('no-referrer');
    expect(res.headers.get('Set-Cookie')).toBeNull();
    expect(await res.text()).toBe('abc');
  });

  it.each([401, 403, 404, 416, 503])('passes %i on, with no body', async (status) => {
    upstream.mockResolvedValue(new Response('detail', { status }));
    const res = await ask();
    expect(res.status).toBe(status);
    expect(await res.text()).toBe('');
  });

  it('says how long the file is when a range is not there', async () => {
    upstream.mockResolvedValue(
      new Response('detail', { status: 416, headers: { 'Content-Range': 'bytes */10' } }),
    );
    const res = await ask({ Range: 'bytes=50-' });
    expect(res.status).toBe(416);
    expect(res.headers.get('Content-Range')).toBe('bytes */10');
  });

  it.each([400, 500, 502])('turns %i into a 502', async (status) => {
    upstream.mockResolvedValue(new Response('detail', { status }));
    expect((await ask()).status).toBe(502);
  });

  it('answers 502 when the API cannot be reached', async () => {
    upstream.mockRejectedValue(new TypeError('fetch failed'));
    expect((await ask()).status).toBe(502);
  });
});

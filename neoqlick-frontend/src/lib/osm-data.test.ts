import { describe, expect, it } from 'vitest';
import { osmDataResponse } from './osm-data';

const FILE = '{"type":"FeatureCollection","features":[]}';

describe('osmDataResponse', () => {
  it('passes the body, status, content type and cache header through, and adds noindex', async () => {
    const response = osmDataResponse(
      new Response(FILE, {
        status: 200,
        headers: {
          'Content-Type': 'application/geo+json; charset=utf-8',
          'Cache-Control': 'public, max-age=3600',
          'Set-Cookie': 'a=b',
        },
      }),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/geo+json; charset=utf-8');
    expect(response.headers.get('cache-control')).toBe('public, max-age=3600');
    expect(response.headers.get('x-robots-tag')).toBe('noindex');
    expect(response.headers.get('set-cookie')).toBeNull();
    expect(await response.text()).toBe(FILE);
  });

  it('keeps the wait of a rate limit and never caches it', () => {
    const response = osmDataResponse(
      new Response('{}', { status: 429, headers: { 'Retry-After': '30' } }),
    );
    expect(response.status).toBe(429);
    expect(response.headers.get('retry-after')).toBe('30');
    expect(response.headers.get('cache-control')).toBe('no-store');
  });

  it('answers 502, uncached and with no body, when the API fails', async () => {
    for (const status of [500, 503, 404]) {
      const response = osmDataResponse(new Response('problem', { status }));
      expect(response.status).toBe(502);
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect(await response.text()).toBe('');
    }
  });
});

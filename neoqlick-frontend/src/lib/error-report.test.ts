import { describe, expect, it } from 'vitest';
import { isBrowserNoise, isExpectedServerError, pathOnly } from './error-report';

describe('error reports', () => {
  it('skips browser noise nobody can fix', () => {
    expect(isBrowserNoise('Script error.')).toBe(true);
    expect(isBrowserNoise('ResizeObserver loop completed with undelivered notifications.')).toBe(
      true,
    );
    expect(isBrowserNoise('x is undefined', 'at f (chrome-extension://abc/content.js:1:1)')).toBe(
      true,
    );
    expect(isBrowserNoise('TypeError: Failed to fetch')).toBe(true);
    expect(isBrowserNoise("TypeError: Cannot read properties of undefined (reading 'id')")).toBe(
      false,
    );
  });

  it('skips the API answers that are not bugs', () => {
    expect(isExpectedServerError({ name: 'ApiError', status: 404 })).toBe(true);
    expect(isExpectedServerError({ name: 'ApiError', status: 503 })).toBe(true);
    expect(isExpectedServerError({ name: 'ApiError', status: 500 })).toBe(false);
    expect(isExpectedServerError(new TypeError('x'))).toBe(false);
  });

  it('drops the query string and fragment', () => {
    expect(pathOnly('/es/citas/cancelar?token=secret#x')).toBe('/es/citas/cancelar');
  });

  it('redacts Flash viewer ids and single-use file tokens on both host forms', () => {
    const id = '11111111-1111-4111-8111-111111111111';
    const token = 'secretToken_abcdefghijklmnopqrstuvwxyz123456';
    expect(pathOnly(`/en/flash/${id}`)).toBe('/en/flash/[id]');
    expect(pathOnly(`/es/swipe/flash/${id}?foo=1`)).toBe('/es/swipe/flash/[id]');
    expect(pathOnly(`/en/flash-file/${token}`)).toBe('/en/flash-file/[token]');
    expect(pathOnly(`/es/swipe/flash-file/${token}#x`)).toBe('/es/swipe/flash-file/[token]');
    // The author's own file route carries the Flash id: redacted whole, on both hosts.
    expect(pathOnly(`/es/swipe/flash-file/own/${id}`)).toBe('/es/swipe/flash-file/[token]');
    expect(pathOnly(`/es/flash-file/own/${id}`)).toBe('/es/flash-file/[token]');
  });

  it('redacts the ids of a Destacado, of the archive and of their files, on both host forms', () => {
    const id = '11111111-1111-4111-8111-111111111111';
    const other = '22222222-2222-4222-8222-222222222222';
    expect(pathOnly(`/en/highlight/${id}`)).toBe('/en/highlight/[id]');
    expect(pathOnly(`/es/swipe/highlight/${id}`)).toBe('/es/swipe/highlight/[id]');
    expect(pathOnly(`/es/swipe/highlight-file/${id}/${other}`)).toBe(
      '/es/swipe/highlight-file/[id]',
    );
    expect(pathOnly(`/en/highlight-cover/${id}`)).toBe('/en/highlight-cover/[id]');
    expect(pathOnly(`/en/archive-file/${id}`)).toBe('/en/archive-file/[id]');
    expect(pathOnly(`/es/swipe/archive/${id}?page=2`)).toBe('/es/swipe/archive/[id]');
    // The archive screen itself carries no id.
    expect(pathOnly('/es/swipe/archive?page=2')).toBe('/es/swipe/archive');
  });

  it('leaves out the place opened, the Flash it came from and the map tile', () => {
    const id = '11111111-1111-4111-8111-111111111111';
    expect(pathOnly(`/es/swipe/place/N123456?flash=${id}`)).toBe('/es/swipe/place/[key]');
    expect(pathOnly(`/es/place/W99?flash=${id}&archive=1`)).toBe('/es/place/[key]');
    expect(pathOnly('/es/swipe/place-tile/osm/15/16000/12000.png?t=secret.token')).toBe(
      '/es/swipe/place-tile/[tile]',
    );
    expect(pathOnly('/en/place-tile/sat/15/1/2.png')).toBe('/en/place-tile/[tile]');
  });
});

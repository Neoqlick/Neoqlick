// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  isPausedResponse,
  isTokenShape,
  MAP_LAYER_STORAGE_KEY,
  readStoredLayer,
  retryDelaySeconds,
  satelliteBox,
  satelliteResponseHeaders,
  satelliteStatus,
  tilePart,
  tokenBounds,
  writeStoredLayer,
} from './cruising-satellite';

afterEach(() => {
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

/** A storage that throws on every use, as in a private window or with site data blocked. */
function blockStorage() {
  vi.stubGlobal('localStorage', {
    getItem: () => {
      throw new DOMException('blocked', 'SecurityError');
    },
    setItem: () => {
      throw new DOMException('blocked', 'SecurityError');
    },
  });
}

describe('the remembered layer', () => {
  it('is Map until Satellite is chosen, and remembers Satellite', () => {
    expect(readStoredLayer()).toBe('map');
    writeStoredLayer('satellite');
    expect(window.localStorage.getItem(MAP_LAYER_STORAGE_KEY)).toBe('satellite');
    expect(readStoredLayer()).toBe('satellite');
    writeStoredLayer('map');
    expect(readStoredLayer()).toBe('map');
  });

  it('keeps nq-map-layer to a layer name and reads anything else as Map', () => {
    expect(MAP_LAYER_STORAGE_KEY).toBe('nq-map-layer');
    window.localStorage.setItem(MAP_LAYER_STORAGE_KEY, '<script>');
    expect(readStoredLayer()).toBe('map');
  });

  it('means Map, and no error, when the storage is blocked', () => {
    blockStorage();
    expect(readStoredLayer()).toBe('map');
    expect(() => writeStoredLayer('satellite')).not.toThrow();
  });
});

describe('the pause', () => {
  it('is a 429 that says X-Satellite: paused, and nothing else', () => {
    expect(isPausedResponse(429, 'paused')).toBe(true);
    expect(isPausedResponse(429, null)).toBe(false);
    expect(isPausedResponse(404, 'paused')).toBe(false);
    expect(isPausedResponse(429, 'other')).toBe(false);
  });
});

describe('a tile address', () => {
  it('takes digits only', () => {
    expect(tilePart('17')).toBe(17);
    expect(tilePart('0')).toBe(0);
    for (const bad of ['', '-1', '1.5', '1e3', '../1', '123456789', ' 1']) {
      expect(tilePart(bad)).toBeNull();
    }
  });

  it('takes a token of URL-safe characters', () => {
    expect(isTokenShape('abc.DEF-123_456~xyz0')).toBe(true);
    expect(isTokenShape(null)).toBe(false);
    expect(isTokenShape('short')).toBe(false);
    expect(isTokenShape('a'.repeat(1025))).toBe(false);
    expect(isTokenShape('abcdefghijklmnop&x=1')).toBe(false);
  });
});

describe('what a tile response carries', () => {
  it('passes the image type, Cache-Control and the pause, and nothing else', () => {
    const headers = satelliteResponseHeaders(
      new Headers({
        'Content-Type': 'image/jpeg',
        'Cache-Control': 'public, max-age=3600',
        'X-Satellite': 'paused',
        'Set-Cookie': 'sid=1',
        Server: 'esri',
        'X-Esri-Request': 'abc',
        Authorization: 'Bearer x',
        'Access-Control-Allow-Origin': '*',
      }),
    );
    expect(headers.get('Content-Type')).toBe('image/jpeg');
    expect(headers.get('Cache-Control')).toBe('public, max-age=3600');
    expect(headers.get('X-Satellite')).toBe('paused');
    expect([...headers.keys()].map((name) => name.toLowerCase()).sort()).toEqual([
      'cache-control',
      'content-type',
      'x-content-type-options',
      'x-robots-tag',
      'x-satellite',
    ]);
  });

  it('drops a type that is not an image and an X-Satellite that is not paused', () => {
    const headers = satelliteResponseHeaders(
      new Headers({ 'Content-Type': 'text/html', 'X-Satellite': 'on' }),
    );
    expect(headers.has('Content-Type')).toBe(false);
    expect(headers.has('X-Satellite')).toBe(false);
    expect(headers.get('Cache-Control')).toBe('private, no-store');
  });

  it('turns any status the contract does not name into a 502', () => {
    expect(satelliteStatus(200)).toBe(200);
    expect(satelliteStatus(404)).toBe(404);
    expect(satelliteStatus(429)).toBe(429);
    for (const status of [201, 301, 400, 401, 403, 500, 503])
      expect(satelliteStatus(status)).toBe(502);
  });
});

describe('the area a token serves', () => {
  it('is the box plus 0.5 degrees as Leaflet corners, and nothing for the free map', () => {
    expect(tokenBounds('-4.5,36.6,-4.3,36.8')).toEqual([
      [36.1, -5],
      [37.3, -3.8],
    ]);
    expect(tokenBounds(null)).toBeNull();
    expect(tokenBounds('1,2,3')).toBeNull();
    expect(tokenBounds('a,b,c,d')).toBeNull();
  });
});

describe('Retry-After', () => {
  it('is passed on as seconds only', () => {
    expect(satelliteResponseHeaders(new Headers({ 'Retry-After': '7' })).get('Retry-After')).toBe(
      '7',
    );
    for (const bad of ['Wed, 21 Oct 2026 07:28:00 GMT', '-1', '1.5', '99999']) {
      expect(satelliteResponseHeaders(new Headers({ 'Retry-After': bad })).has('Retry-After')).toBe(
        false,
      );
    }
  });

  it('is waited for between 1 and 30 seconds, 2 when absent', () => {
    expect(retryDelaySeconds('5')).toBe(5);
    expect(retryDelaySeconds('0')).toBe(1);
    expect(retryDelaySeconds('600')).toBe(30);
    expect(retryDelaySeconds(null)).toBe(2);
    expect(retryDelaySeconds('soon')).toBe(2);
  });
});

describe('the box of a city token', () => {
  it('widens a single place so it has an area, and refuses a box over the antimeridian', () => {
    const box = satelliteBox({ south: 36.7, west: -4.4, north: 36.7, east: -4.4 });
    expect(box && box.minLng < box.maxLng && box.minLat < box.maxLat).toBe(true);
    expect(satelliteBox({ south: 0, west: 170, north: 1, east: -170 })).toBeNull();
    expect(satelliteBox(null)).toBeNull();
  });
});

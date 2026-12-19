import { describe, expect, it } from 'vitest';
import { validateEnv } from './env.schema.js';

const base = {
  DATABASE_URL: 'postgresql://x:y@localhost:5432/z',
  JWT_ACCESS_SECRET: 'unit-test-secret-unit-test-secret-1234',
};

const problems = (raw: Record<string, string>): string => {
  try {
    validateEnv({ ...base, NODE_ENV: 'production', ...raw });
    return '';
  } catch (error) {
    return String((error as Error).message);
  }
};

describe('the place search and tile variables', () => {
  it('default to the public services and a local folder, and empty means unset', () => {
    for (const raw of [{}, { PLACES_SEARCH_URL: '', TILES_URL: '', SWIPE_TILES_DIR: '' }]) {
      const env = validateEnv({ ...base, ...raw });
      expect(env.PLACES_SEARCH_URL).toBe('https://photon.komoot.io');
      expect(env.TILES_URL).toBe('https://tile.openstreetmap.org');
      expect(env.SWIPE_TILES_DIR).toBe('./swipe-tiles');
    }
  });

  it('read the three values', () => {
    const env = validateEnv({
      ...base,
      PLACES_SEARCH_URL: 'http://127.0.0.1:2322',
      TILES_URL: 'http://127.0.0.1:8080/tiles',
      SWIPE_TILES_DIR: '/var/tiles',
    });
    expect(env.PLACES_SEARCH_URL).toBe('http://127.0.0.1:2322');
    expect(env.TILES_URL).toBe('http://127.0.0.1:8080/tiles');
    expect(env.SWIPE_TILES_DIR).toBe('/var/tiles');
  });

  it('refuse something that is not a URL', () => {
    expect(() => validateEnv({ ...base, PLACES_SEARCH_URL: 'photon' })).toThrow(/\S/);
    expect(() => validateEnv({ ...base, TILES_URL: 'not a url' })).toThrow(/\S/);
  });

  it('require https in production, and allow http elsewhere (a local fake)', () => {
    expect(problems({ PLACES_SEARCH_URL: 'http://photon.example' })).toContain('PLACES_SEARCH_URL');
    expect(problems({ TILES_URL: 'http://tiles.example' })).toContain('TILES_URL');
    const fine = problems({
      PLACES_SEARCH_URL: 'https://photon.example',
      TILES_URL: 'https://tiles.example',
    });
    expect(fine).not.toContain('PLACES_SEARCH_URL');
    expect(fine).not.toContain('TILES_URL');
    expect(() => validateEnv({ ...base, PLACES_SEARCH_URL: 'http://127.0.0.1:2322' })).not.toThrow(
      /\S/,
    );
  });
});

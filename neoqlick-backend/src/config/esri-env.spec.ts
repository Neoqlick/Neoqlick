import { describe, expect, it } from 'vitest';
import { validateEnv } from './env.schema.js';

const base = {
  DATABASE_URL: 'postgresql://x:y@localhost:5432/z',
  JWT_ACCESS_SECRET: 'unit-test-secret-unit-test-secret-1234',
};

describe('the satellite view variables', () => {
  it('are all optional, and what compose passes empty means unset', () => {
    for (const raw of [
      {},
      {
        ESRI_API_KEY: '',
        ESRI_DAILY_TILE_CAP: '',
        ESRI_MONTHLY_TILE_CAP: '',
        PLACE_TOKEN_SECRET: '',
      },
    ]) {
      const env = validateEnv({ ...base, ...raw });
      expect(env.ESRI_API_KEY).toBeUndefined();
      expect(env.PLACE_TOKEN_SECRET).toBeUndefined();
      expect(env.ESRI_DAILY_TILE_CAP).toBe(40_000);
      expect(env.ESRI_MONTHLY_TILE_CAP).toBe(1_200_000);
    }
  });

  it('read the key, the caps and the token secret', () => {
    const env = validateEnv({
      ...base,
      ESRI_API_KEY: 'a-key',
      ESRI_DAILY_TILE_CAP: '1000',
      ESRI_MONTHLY_TILE_CAP: '30000',
      PLACE_TOKEN_SECRET: 'x'.repeat(32),
    });
    expect(env.ESRI_API_KEY).toBe('a-key');
    expect(env.ESRI_DAILY_TILE_CAP).toBe(1000);
    expect(env.ESRI_MONTHLY_TILE_CAP).toBe(30_000);
    expect(env.PLACE_TOKEN_SECRET).toBe('x'.repeat(32));
  });

  it('refuse a caps that is not a positive whole number, and a token secret under 32 characters', () => {
    expect(() => validateEnv({ ...base, ESRI_DAILY_TILE_CAP: '0' })).toThrow(/ESRI_DAILY_TILE_CAP/);
    expect(() => validateEnv({ ...base, ESRI_MONTHLY_TILE_CAP: 'many' })).toThrow(
      /ESRI_MONTHLY_TILE_CAP/,
    );
    expect(() => validateEnv({ ...base, PLACE_TOKEN_SECRET: 'short' })).toThrow(
      /PLACE_TOKEN_SECRET/,
    );
  });
});

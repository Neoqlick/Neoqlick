import { describe, expect, it } from 'vitest';
import { validateEnv } from './env.schema.js';

const base = {
  DATABASE_URL: 'postgresql://x:y@localhost:5432/z',
  JWT_ACCESS_SECRET: 'unit-test-secret-unit-test-secret-1234',
};

describe('the IndexNow variables', () => {
  it('are off and at the shared endpoint by default, and empty means unset', () => {
    for (const raw of [{}, { INDEXNOW_KEY: '', INDEXNOW_ENDPOINT: '' }]) {
      const env = validateEnv({ ...base, ...raw });
      expect(env.INDEXNOW_KEY).toBeUndefined();
      expect(env.INDEXNOW_ENDPOINT).toBe('https://api.indexnow.org/indexnow');
    }
  });

  it('take 8 to 128 hexadecimal characters', () => {
    for (const key of ['abcdef12', 'A'.repeat(8), '0123456789abcdef'.repeat(8)]) {
      expect(validateEnv({ ...base, INDEXNOW_KEY: key }).INDEXNOW_KEY).toBe(key);
    }
    for (const key of [
      'abc',
      'abcdef1',
      'g'.repeat(32),
      'a'.repeat(129),
      'abcdef12.txt',
      'ab cdef12',
    ]) {
      expect(() => validateEnv({ ...base, INDEXNOW_KEY: key })).toThrow(/INDEXNOW_KEY/);
    }
  });

  it('refuse an endpoint that is not https', () => {
    expect(() =>
      validateEnv({ ...base, INDEXNOW_ENDPOINT: 'http://example.com/indexnow' }),
    ).toThrow(/INDEXNOW_ENDPOINT/);
    expect(
      validateEnv({ ...base, INDEXNOW_ENDPOINT: 'https://example.com/indexnow/' })
        .INDEXNOW_ENDPOINT,
    ).toBe('https://example.com/indexnow');
  });
});

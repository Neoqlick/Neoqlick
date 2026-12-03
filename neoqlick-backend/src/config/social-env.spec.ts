import { describe, expect, it } from 'vitest';
import { validateEnv } from './env.schema.js';

const base = {
  DATABASE_URL: 'postgresql://x:y@localhost:5432/z',
  JWT_ACCESS_SECRET: 'unit-test-secret-unit-test-secret-1234',
};

describe('SWIPE_SOCIAL_KILL', () => {
  it('defaults to nothing killed', () => {
    expect(validateEnv(base).SWIPE_SOCIAL_KILL).toEqual([]);
  });

  it('reads an empty value as the empty list', () => {
    expect(validateEnv({ ...base, SWIPE_SOCIAL_KILL: ' , ' }).SWIPE_SOCIAL_KILL).toEqual([]);
  });

  it('reads a comma list, ignoring case and spaces', () => {
    const env = validateEnv({ ...base, SWIPE_SOCIAL_KILL: 'Flash, now, live' });
    expect(env.SWIPE_SOCIAL_KILL).toEqual(['flash', 'now', 'live']);
  });

  it('stops the boot on a feature that does not exist, so a typo never goes unnoticed', () => {
    expect(() => validateEnv({ ...base, SWIPE_SOCIAL_KILL: 'flsh' })).toThrow(/SWIPE_SOCIAL_KILL/);
  });
});

describe('SWIPE_SOCIAL_LAUNCH_OK (removed)', () => {
  it('still boots when an old .env sets it, and ignores it', () => {
    for (const value of ['now', 'flash,live', 'unknown', '']) {
      const env = validateEnv({ ...base, SWIPE_SOCIAL_LAUNCH_OK: value });
      expect(env).not.toHaveProperty('SWIPE_SOCIAL_LAUNCH_OK');
    }
  });
});

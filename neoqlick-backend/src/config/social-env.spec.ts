import { describe, expect, it } from 'vitest';
import { validateEnv } from './env.schema.js';

const base = {
  DATABASE_URL: 'postgresql://x:y@localhost:5432/z',
  JWT_ACCESS_SECRET: 'unit-test-secret-unit-test-secret-1234',
};

describe('SWIPE_SOCIAL_KILL and SWIPE_SOCIAL_LAUNCH_OK', () => {
  it('default to nothing killed and nothing confirmed', () => {
    const env = validateEnv(base);
    expect(env.SWIPE_SOCIAL_KILL).toEqual([]);
    expect(env.SWIPE_SOCIAL_LAUNCH_OK).toEqual([]);
  });

  it('read an empty value as the empty list', () => {
    const env = validateEnv({ ...base, SWIPE_SOCIAL_KILL: '', SWIPE_SOCIAL_LAUNCH_OK: ' , ' });
    expect(env.SWIPE_SOCIAL_KILL).toEqual([]);
    expect(env.SWIPE_SOCIAL_LAUNCH_OK).toEqual([]);
  });

  it('read a comma list, ignoring case and spaces', () => {
    const env = validateEnv({
      ...base,
      SWIPE_SOCIAL_KILL: 'Flash, now',
      SWIPE_SOCIAL_LAUNCH_OK: 'now',
    });
    expect(env.SWIPE_SOCIAL_KILL).toEqual(['flash', 'now']);
    expect(env.SWIPE_SOCIAL_LAUNCH_OK).toEqual(['now']);
  });

  it('stop the boot on a feature that does not exist, so a typo never goes unnoticed', () => {
    expect(() => validateEnv({ ...base, SWIPE_SOCIAL_KILL: 'flsh' })).toThrow(/SWIPE_SOCIAL_KILL/);
    expect(() => validateEnv({ ...base, SWIPE_SOCIAL_LAUNCH_OK: 'unknown' })).toThrow(
      /SWIPE_SOCIAL_LAUNCH_OK/,
    );
  });
});

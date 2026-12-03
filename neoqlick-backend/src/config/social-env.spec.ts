import { describe, expect, it } from 'vitest';
import { validateEnv } from './env.schema.js';

const base = {
  DATABASE_URL: 'postgresql://x:y@localhost:5432/z',
  JWT_ACCESS_SECRET: 'unit-test-secret-unit-test-secret-1234',
};

describe('Swipe social env variables (removed)', () => {
  it('still boots when an old .env sets SWIPE_SOCIAL_KILL or SWIPE_SOCIAL_LAUNCH_OK, and ignores them', () => {
    for (const value of ['now', 'flash,live', 'unknown', '']) {
      const env = validateEnv({
        ...base,
        SWIPE_SOCIAL_KILL: value,
        SWIPE_SOCIAL_LAUNCH_OK: value,
      });
      expect(env).not.toHaveProperty('SWIPE_SOCIAL_KILL');
      expect(env).not.toHaveProperty('SWIPE_SOCIAL_LAUNCH_OK');
    }
  });
});

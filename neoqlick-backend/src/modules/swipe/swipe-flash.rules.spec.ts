import { describe, expect, it } from 'vitest';
import {
  DEFAULT_FLASH_LIMITS,
  FLASH_LIFETIME_MS,
  FLASH_QUEUE_PAUSE_MS,
  newFlashRef,
  queuePauses,
} from './swipe-flash.rules.js';
import { publishFlashSchema } from './swipe-flash.schemas.js';

describe('Flash references', () => {
  it('are F and 9 characters of the photo alphabet, so never 8 long', () => {
    const refs = new Set(Array.from({ length: 200 }, () => newFlashRef()));
    expect(refs.size).toBe(200);
    for (const ref of refs) expect(ref).toMatch(/^F[A-HJ-NP-Z2-9]{9}$/);
  });
});

describe('Flash constants', () => {
  it('are the spec: 3 live, 5 a day, 10,000 on the server, 24 hours, a pause at 12', () => {
    expect(DEFAULT_FLASH_LIMITS).toEqual({ live: 3, perDay: 5, serverCap: 10_000 });
    expect(FLASH_LIFETIME_MS).toBe(24 * 3600_000);
    expect(FLASH_QUEUE_PAUSE_MS).toBe(12 * 3600_000);
  });

  it('pause the queue only at INVITED and EVERYONE', () => {
    expect(['OFF', 'TEAM', 'INVITED', 'EVERYONE'].filter(queuePauses)).toEqual([
      'INVITED',
      'EVERYONE',
    ]);
  });
});

describe('the publish fields', () => {
  const ok = { consent: 'true', ackScreenshots: 'true', viewMode: 'ONCE', audience: 'MATCHES' };

  it('need both ticks and both choices', () => {
    expect(publishFlashSchema.safeParse(ok).success).toBe(true);
    const without = Object.keys(ok).map(
      (key) =>
        publishFlashSchema.safeParse(
          Object.fromEntries(Object.entries(ok).filter(([k]) => k !== key)),
        ).success,
    );
    expect(without).toEqual([false, false, false, false]);
    expect(publishFlashSchema.safeParse({ ...ok, consent: 'false' }).success).toBe(false);
    expect(publishFlashSchema.safeParse({ ...ok, viewMode: 'ALWAYS' }).success).toBe(false);
  });
});

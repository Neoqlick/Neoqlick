import { describe, expect, it } from 'vitest';
import { DEFAULT_FLASH_LIMITS, FLASH_LIFETIME_MS, newFlashRef } from './swipe-flash.rules.js';
import { publishFlashSchema } from './swipe-flash.schemas.js';

describe('Flash references', () => {
  it('are F and 9 characters of the photo alphabet, so never 8 long', () => {
    const refs = new Set(Array.from({ length: 200 }, () => newFlashRef()));
    expect(refs.size).toBe(200);
    for (const ref of refs) expect(ref).toMatch(/^F[A-HJ-NP-Z2-9]{9}$/);
  });
});

describe('Flash constants', () => {
  it('are the spec: 3 live, 5 a day, 10,000 on the server, 24 hours', () => {
    expect(DEFAULT_FLASH_LIMITS).toEqual({ live: 3, perDay: 5, serverCap: 10_000 });
    expect(FLASH_LIFETIME_MS).toBe(24 * 3600_000);
  });
});

describe('the publish fields', () => {
  const ok = { consent: 'true', ackScreenshots: 'true', viewMode: 'ONCE', audience: 'MATCHES' };

  it('need both choices and no tick', () => {
    expect(publishFlashSchema.safeParse(ok).success).toBe(true);
    const without = Object.keys(ok).map(
      (key) =>
        publishFlashSchema.safeParse(
          Object.fromEntries(Object.entries(ok).filter(([k]) => k !== key)),
        ).success,
    );
    // Decision 54: the two ticks are optional; the two choices are not.
    expect(without).toEqual([true, true, false, false]);
    const choices = { viewMode: 'ONCE', audience: 'MATCHES' };
    expect(publishFlashSchema.safeParse(choices).success).toBe(true);
    expect(publishFlashSchema.safeParse({ ...ok, consent: 'false' }).success).toBe(true);
    // An unknown field is ignored, as before: stripped, not refused.
    const unknown = publishFlashSchema.safeParse({ ...choices, surprise: 'x' });
    expect(unknown.success).toBe(true);
    expect(unknown.success && 'surprise' in unknown.data).toBe(false);
    expect(publishFlashSchema.safeParse({ ...ok, viewMode: 'ALWAYS' }).success).toBe(false);
  });
});

describe('the publish fields: crop', () => {
  const ok = { consent: 'true', ackScreenshots: 'true', viewMode: 'ONCE', audience: 'MATCHES' };

  it('is optional and parsed as a photo crop is', () => {
    const none = publishFlashSchema.safeParse(ok);
    expect(none.success && none.data.crop).toBeUndefined();
    const parsed = publishFlashSchema.safeParse({ ...ok, crop: '{"x":0.1,"y":0,"w":0.8,"h":1}' });
    expect(parsed.success && parsed.data.crop).toEqual({ x: 0.1, y: 0, w: 0.8, h: 1 });
  });

  it('refuses bad JSON, missing, negative, empty or outside numbers', () => {
    for (const crop of [
      'nope',
      '{"x":0}',
      '{"x":-0.1,"y":0,"w":1,"h":1}',
      '{"x":0,"y":0,"w":0,"h":1}',
      '{"x":0.5,"y":0,"w":0.6,"h":1}',
      'a'.repeat(201),
    ]) {
      expect(publishFlashSchema.safeParse({ ...ok, crop }).success).toBe(false);
    }
  });
});

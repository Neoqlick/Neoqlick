import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  blockPersonSchema,
  PROFILE_MISSES_PER_DAY,
  SWIPE_TERMS_VERSION,
  usernameParamSchema,
} from './swipe.schemas.js';

const ID = '0b1f6a5e-2b1c-4c58-9a57-2f0d6a1a7c11';
const OTHER = '7d9a3a4e-6a67-4b0f-8f55-6f1f5d2b8c22';

describe('blockPersonSchema', () => {
  it('takes the photo on screen or the match, one of them', () => {
    expect(blockPersonSchema.safeParse({ photoId: ID }).success).toBe(true);
    expect(blockPersonSchema.safeParse({ matchId: ID }).success).toBe(true);
    expect(blockPersonSchema.safeParse({}).success).toBe(false);
    expect(blockPersonSchema.safeParse({ photoId: ID, matchId: OTHER }).success).toBe(false);
  });

  it('takes a Flash too, and with it a reference of 24 hex characters, never alone', () => {
    const ref = 'ab12cd34ef56ab12cd34ef56';
    expect(blockPersonSchema.safeParse({ flashId: ID }).success).toBe(true);
    expect(blockPersonSchema.safeParse({ flashId: ID, viewerRef: ref }).success).toBe(true);
    expect(blockPersonSchema.safeParse({ viewerRef: ref }).success).toBe(false);
    expect(blockPersonSchema.safeParse({ photoId: ID, viewerRef: ref }).success).toBe(false);
    expect(blockPersonSchema.safeParse({ flashId: ID, photoId: OTHER }).success).toBe(false);
    expect(blockPersonSchema.safeParse({ flashId: ID, matchId: OTHER }).success).toBe(false);
    for (const bad of ['', 'AB12CD34EF56AB12CD34EF56', ref.slice(1), `${ref}0`, 'g'.repeat(24)]) {
      expect([bad, blockPersonSchema.safeParse({ flashId: ID, viewerRef: bad }).success]).toEqual([
        bad,
        false,
      ]);
    }
  });

  it('never takes an account id or anything else', () => {
    expect(blockPersonSchema.safeParse({ photoId: ID, userId: OTHER }).success).toBe(false);
    expect(blockPersonSchema.safeParse({ userId: OTHER }).success).toBe(false);
    expect(blockPersonSchema.safeParse({ photoId: 'x' }).success).toBe(false);
  });
});

describe('usernameParamSchema', () => {
  it('lets any name of a sane size through: what is no name is a 404, not a 400', () => {
    for (const name of ['a', 'ana_88', 'a.b', 'ñandú', '..', 'x'.repeat(100)]) {
      expect([name, usernameParamSchema.safeParse({ username: name }).success]).toEqual([
        name,
        true,
      ]);
    }
    expect(usernameParamSchema.safeParse({ username: '' }).success).toBe(false);
    expect(usernameParamSchema.safeParse({ username: 'x'.repeat(101) }).success).toBe(false);
  });
});

describe('the limits and the version', () => {
  it('20 names a day that find nobody', () => {
    expect(PROFILE_MISSES_PER_DAY).toBe(20);
  });

  it('the rules are 2026-12-27.1: they include Swipe Flash, Now, Live and its recording, and video calls', () => {
    expect(SWIPE_TERMS_VERSION).toBe('2026-12-27.1');
  });
});

describe('the migration of the profile misses', () => {
  const sql = readFileSync(
    join(
      import.meta.dirname,
      '../../../prisma/migrations/20261201200000_swipe_profile_misses/migration.sql',
    ),
    'utf8',
  );

  it('changes no row: two nullable columns on swipe_profiles', () => {
    const statements = sql.replace(/^--.*$/gm, '');
    expect(statements).not.toMatch(/\b(UPDATE|INSERT|DELETE|DROP)\b/i);
    expect(statements).toMatch(/ADD COLUMN\s+"profile_misses" INTEGER/);
    expect(statements).toMatch(/ADD COLUMN\s+"profile_misses_since" TIMESTAMPTZ\(3\)/);
    expect(statements).not.toMatch(/NOT NULL|DEFAULT/);
  });
});

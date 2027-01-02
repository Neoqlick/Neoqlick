import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  hashToken,
  isTokenShaped,
  isUuid,
  newFlashToken,
  REACTION_KINDS,
  TOKEN_EXPIRES_IN,
  TOKEN_TTL_MS,
  isViewerRefShaped,
  viewerRef,
} from './swipe-flash-view.rules.js';

describe('the reference of a person in a list', () => {
  const flash = '0b1f6a5e-2b1c-4c58-9a57-2f0d6a1a7c11';
  const person = '7d9a3a4e-6a67-4b0f-8f55-6f1f5d2b8c22';

  it('is 24 hex characters of the SHA-256 of "flash-viewer:<flash>:<viewer>", the formula the database uses too', () => {
    expect(viewerRef(flash, person)).toBe(
      createHash('sha256').update(`flash-viewer:${flash}:${person}`).digest('hex').slice(0, 24),
    );
    expect(viewerRef(flash, person)).toMatch(/^[0-9a-f]{24}$/);
    expect(isViewerRefShaped(viewerRef(flash, person))).toBe(true);
    expect(isViewerRefShaped('x'.repeat(24))).toBe(false);
  });

  it('is stable, and never the same for two Flashes or two people', () => {
    expect(viewerRef(flash, person)).toBe(viewerRef(flash, person));
    expect(viewerRef(person, flash)).not.toBe(viewerRef(flash, person));
    expect(viewerRef(flash, flash)).not.toBe(viewerRef(flash, person));
  });
});

describe('the reactions', () => {
  it('are the six of the design, in the order of the enum', () => {
    expect(REACTION_KINDS).toEqual(['HEART', 'FIRE', 'EYES', 'WOW', 'LAUGH', 'CLAP']);
  });
});

describe('the token of an opening', () => {
  it('is 32 random bytes in base64url, hashed with SHA-256 for the row, and never equal twice', () => {
    const a = newFlashToken();
    const b = newFlashToken();
    expect(a.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(isTokenShaped(a.token)).toBe(true);
    expect(a.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(a.hash).toBe(hashToken(a.token));
    expect(a.hash).not.toBe(a.token);
    expect(a.token).not.toBe(b.token);
  });

  it('lives 60 seconds', () => {
    expect(TOKEN_TTL_MS).toBe(60_000);
    expect(TOKEN_EXPIRES_IN).toBe(60);
  });

  it('knows what is not a token and what is not an id', () => {
    const notTokens = ['', 'garbage', 'a'.repeat(42), 'a'.repeat(44), `${'a'.repeat(42)}=`];
    for (const bad of [...notTokens, `${'a'.repeat(42)} `]) expect(isTokenShaped(bad)).toBe(false);
    expect(isUuid('3f8a2b1c-0d4e-4f5a-8b6c-7d8e9f0a1b2c')).toBe(true);
    expect(isUuid('3F8A2B1C-0D4E-4F5A-8B6C-7D8E9F0A1B2C')).toBe(true);
    const notIds = [
      '',
      'x',
      '3f8a2b1c-0d4e-4f5a-8b6c-7d8e9f0a1b2',
      '3f8a2b1c0d4e4f5a8b6c7d8e9f0a1b2c',
    ];
    for (const bad of notIds) expect(isUuid(bad)).toBe(false);
  });
});

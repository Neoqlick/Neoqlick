import { describe, expect, it, vi } from 'vitest';
import {
  hashToken,
  isTokenShaped,
  isUuid,
  newFlashToken,
  OPENS_PER_HOUR,
  OpenCounter,
  TOKEN_EXPIRES_IN,
  TOKEN_TTL_MS,
} from './swipe-flash-view.rules.js';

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

const HOUR = 60 * 60 * 1000;
const at = (ms: number) => new Date(Date.UTC(2026, 11, 2, 12, 0, 0) + ms);

describe('the opens of an hour', () => {
  it('lets in 60 and refuses the 61st, and a refusal counts for nothing', () => {
    const counter = new OpenCounter();
    for (let i = 0; i < OPENS_PER_HOUR; i += 1) expect(counter.take('a', at(i))).toBe(true);
    expect(counter.take('a', at(1000))).toBe(false);
    expect(counter.take('a', at(2000))).toBe(false);
    // Refusals were not counted: the opens at 0 and 1 ms leave the hour at HOUR + 1, so two places
    // are free, no more.
    expect(counter.take('a', at(HOUR + 1))).toBe(true);
    expect(counter.take('a', at(HOUR + 1))).toBe(true);
    expect(counter.take('a', at(HOUR + 1))).toBe(false);
  });

  it('slides: an open leaves the window an hour after it was made, to the millisecond', () => {
    const counter = new OpenCounter();
    expect(counter.take('a', at(0), 1)).toBe(true);
    expect(counter.take('a', at(HOUR - 1), 1)).toBe(false);
    expect(counter.take('a', at(HOUR), 1)).toBe(true);
  });

  it('counts each member apart', () => {
    const counter = new OpenCounter();
    for (let i = 0; i < OPENS_PER_HOUR; i += 1) counter.take('a', at(i));
    expect(counter.take('a', at(100))).toBe(false);
    expect(counter.take('b', at(100))).toBe(true);
  });

  it('looks for members to forget at most once a minute, not at every open', () => {
    const counter = new OpenCounter();
    const prune = vi.spyOn(counter, 'prune');
    counter.take('a', at(0));
    counter.take('a', at(10_000));
    counter.take('b', at(59_999));
    expect(prune).toHaveBeenCalledTimes(1);
    counter.take('b', at(60_000));
    expect(prune).toHaveBeenCalledTimes(2);
  });

  it('forgets members with nothing in the hour', () => {
    const counter = new OpenCounter();
    counter.take('a', at(0));
    counter.prune(at(HOUR + 1));
    expect((counter as unknown as { opens: Map<string, number[]> }).opens.size).toBe(0);
  });
});

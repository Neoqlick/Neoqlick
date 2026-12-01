import { describe, expect, it } from 'vitest';
import { countsAsVoteRow } from './swipe-vote.rules.js';

const now = new Date('2026-12-01T12:00:00Z');
const past = new Date('2026-12-01T11:59:59Z');
const future = new Date('2026-12-01T12:00:01Z');

describe('countsAsVoteRow', () => {
  const none = { reportedAt: null, matchedAt: null };

  it('a like always counts', () => {
    expect(countsAsVoteRow({ like: true, returnsAt: null, ...none }, now)).toBe(true);
  });

  it('a pass counts until it comes back (also exactly at the moment it does not)', () => {
    expect(countsAsVoteRow({ like: false, returnsAt: future, ...none }, now)).toBe(true);
    expect(countsAsVoteRow({ like: false, returnsAt: now, ...none }, now)).toBe(false);
    expect(countsAsVoteRow({ like: false, returnsAt: past, ...none }, now)).toBe(false);
  });

  it('a row with no date counts (made for a report or a match)', () => {
    expect(countsAsVoteRow({ like: false, returnsAt: null, ...none }, now)).toBe(true);
  });

  it('a report or a match counts even when the pass has come back', () => {
    expect(
      countsAsVoteRow({ like: false, returnsAt: past, reportedAt: past, matchedAt: null }, now),
    ).toBe(true);
    expect(
      countsAsVoteRow({ like: false, returnsAt: past, reportedAt: null, matchedAt: past }, now),
    ).toBe(true);
  });
});

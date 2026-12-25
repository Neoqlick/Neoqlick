import { describe, expect, it } from 'vitest';
import { formatDuration, parseLiveSummary, summaryLines } from './live-summary';

const FULL = {
  duration: 4320,
  watchers: 12,
  peakViewers: 5,
  hearts: 40,
  comments: 9,
  newMatches: 2,
};

describe('parseLiveSummary', () => {
  it('takes six whole numbers and nothing else', () => {
    expect(parseLiveSummary(FULL)).toEqual(FULL);
    expect(parseLiveSummary({ ...FULL, hearts: 3.9 })).toEqual({ ...FULL, hearts: 3 });
    for (const bad of [
      null,
      'x',
      {},
      { ...FULL, hearts: '4' },
      { ...FULL, comments: -1 },
      { ...FULL, duration: Number.NaN },
      { duration: 1 },
    ]) {
      expect(parseLiveSummary(bad)).toBeNull();
    }
  });
});

describe('formatDuration', () => {
  it('says seconds, minutes, and hours with minutes, in the person’s language', () => {
    expect(formatDuration(45, 'es')).toBe('45 s');
    expect(formatDuration(12 * 60 + 40, 'es')).toBe('12 min');
    expect(formatDuration(4320, 'es')).toBe('1 h 12 min');
    expect(formatDuration(7200, 'es')).toBe('2 h');
    expect(formatDuration(0, 'es')).toBe('0 s');
    expect(formatDuration(4320, 'de')).toMatch(/^1\s?Std\.? 12\s?Min/);
  });
});

describe('summaryLines', () => {
  it('draws every line that has something, in order', () => {
    expect(summaryLines(FULL).map((line) => line.kind)).toEqual([
      'length',
      'people',
      'peak',
      'hearts',
      'comments',
      'matches',
    ]);
  });

  it('leaves out the lines at zero, but never the length and the people', () => {
    const empty = {
      duration: 30,
      watchers: 0,
      peakViewers: 0,
      hearts: 0,
      comments: 0,
      newMatches: 0,
    };
    expect(summaryLines(empty).map((line) => line.kind)).toEqual(['length', 'nobody']);
    expect(summaryLines({ ...empty, hearts: 3 }).map((line) => line.kind)).toEqual([
      'length',
      'nobody',
      'hearts',
    ]);
    expect(summaryLines({ ...empty, duration: 0 })[0]).toEqual({ kind: 'length', seconds: 0 });
  });
});

import { describe, expect, it } from 'vitest';
import {
  formatStored,
  instantOfInput,
  localInputValue,
  nextChangeIn,
  SCHEDULE_MAX_AHEAD_MS,
  SCHEDULE_MIN_AHEAD_MS,
  timeProblem,
} from './live-schedule';

// The browser's zone is the reader's: these are the clocks of Madrid (and the same code runs
// wherever the reader is, with the server's zone never asked).
process.env.TZ = 'Europe/Madrid';

describe('the time a host picks', () => {
  it('is read in the browser’s zone, and goes back to the same field value', () => {
    const date = instantOfInput('2026-06-10T21:30')!;
    expect(date.toISOString()).toBe('2026-06-10T19:30:00.000Z');
    expect(localInputValue(date)).toBe('2026-06-10T21:30');
  });

  it('is nothing when the field is empty or half written', () => {
    expect(instantOfInput('')).toBeNull();
    expect(instantOfInput('2026-06-10')).toBeNull();
    expect(instantOfInput('2026-13-45T99:99')).toBeNull();
  });

  it('shows the hour that does not exist as the hour it moves to, with its zone', () => {
    const date = instantOfInput('2026-03-29T02:30')!;
    expect(localInputValue(date)).toBe('2026-03-29T03:30');
    expect(formatStored(date, 'en')).toContain('03:30');
    expect(formatStored(date, 'en')).toContain('CEST');
  });

  it('shows the hour that happens twice as its first, with the zone that says which', () => {
    const date = instantOfInput('2026-10-25T02:30')!;
    expect(date.toISOString()).toBe('2026-10-25T00:30:00.000Z');
    expect(formatStored(date, 'en')).toContain('CEST');
    // An hour later the clock reads the same: the zone is the only difference.
    const again = new Date(date.getTime() + 3_600_000);
    expect(localInputValue(again)).toBe('2026-10-25T02:30');
    expect(formatStored(again, 'en')).toContain('CET');
  });

  it('is in range from five minutes to a year ahead, and not outside it', () => {
    const now = Date.parse('2026-06-10T10:00:00Z');
    const at = (ahead: number) => new Date(now + ahead);
    expect(timeProblem(null, now)).toBe('time');
    expect(timeProblem(at(SCHEDULE_MIN_AHEAD_MS - 1), now)).toBe('range');
    expect(timeProblem(at(SCHEDULE_MIN_AHEAD_MS), now)).toBeNull();
    expect(timeProblem(at(SCHEDULE_MAX_AHEAD_MS), now)).toBeNull();
    expect(timeProblem(at(SCHEDULE_MAX_AHEAD_MS + 1), now)).toBe('range');
  });
});

describe('when a card changes by itself', () => {
  const now = Date.parse('2026-06-10T10:00:00Z');
  it('is the soonest time still to come, and never a time that has passed', () => {
    expect(nextChangeIn(['2026-06-10T09:00:00Z'], now)).toBeNull();
    expect(nextChangeIn([], now)).toBeNull();
    expect(
      nextChangeIn(['2026-06-10T11:00:00Z', '2026-06-10T10:30:00Z', '2026-06-10T09:00:00Z'], now),
    ).toBe(30 * 60_000 + 50);
  });

  it('is cut so that a timer never overflows', () => {
    expect(nextChangeIn(['2027-01-01T00:00:00Z'], now)).toBe(2 ** 31 - 1);
  });
});

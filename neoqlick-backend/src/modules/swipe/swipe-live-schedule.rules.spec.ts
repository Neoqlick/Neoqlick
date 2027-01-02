import { describe, expect, it } from 'vitest';
import {
  formatCursor,
  parseCursor,
  SCHEDULE_MAX_AHEAD_MS,
  SCHEDULE_MIN_AHEAD_MS,
  startsAtInRange,
} from './swipe-live-schedule.rules.js';

const NOW = new Date('2026-12-25T10:00:00.000Z');
const ID = '3fa85f64-5717-4562-b3fc-2c963f66afa6';

describe('the range of a scheduled time', () => {
  it('starts at 5 minutes ahead and ends at one year ahead, both included', () => {
    const at = (ms: number) => new Date(NOW.getTime() + ms);
    expect(startsAtInRange(at(SCHEDULE_MIN_AHEAD_MS - 1), NOW)).toBe(false);
    expect(startsAtInRange(at(SCHEDULE_MIN_AHEAD_MS), NOW)).toBe(true);
    expect(startsAtInRange(at(SCHEDULE_MAX_AHEAD_MS), NOW)).toBe(true);
    expect(startsAtInRange(at(SCHEDULE_MAX_AHEAD_MS + 1), NOW)).toBe(false);
  });

  it('refuses a time in the past and the present', () => {
    expect(startsAtInRange(new Date(NOW.getTime() - 60_000), NOW)).toBe(false);
    expect(startsAtInRange(NOW, NOW)).toBe(false);
  });
});

describe('the cursor of the lists', () => {
  it('carries the values of a card and reads them back', () => {
    const startsAt = new Date('2026-12-26T18:30:00.000Z');
    const text = formatCursor({ startsAt, id: ID });
    expect(text).toBe(`2026-12-26T18:30:00.000Z_${ID}`);
    expect(parseCursor(text)).toEqual({ startsAt, id: ID });
  });

  it.each([
    ['', 'nothing'],
    ['2026-12-26T18:30:00.000Z', 'no id'],
    [`2026-12-26T18:30:00.000Z_not-an-id`, 'an id that is not one'],
    [`yesterday_${ID}`, 'a time that is not a time'],
    [`2026-12-26_${ID}`, 'a time that is not an exact instant'],
    [`2026-12-26T18:30:00Z_${ID}`, 'a time without the milliseconds the server writes'],
    [`_${ID}`, 'an empty time'],
  ])('refuses %s (%s)', (value) => {
    expect(parseCursor(value)).toBeNull();
  });
});

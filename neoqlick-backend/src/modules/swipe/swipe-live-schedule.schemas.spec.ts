import { describe, expect, it } from 'vitest';
import {
  createScheduleSchema,
  scheduleQuerySchema,
  updateScheduleSchema,
} from './swipe-live-schedule.schemas.js';

const ID = '3fa85f64-5717-4562-b3fc-2c963f66afa6';

describe('creating a scheduled Live', () => {
  it('needs a time and makes the title optional', () => {
    const parsed = createScheduleSchema.parse({ startsAt: '2026-12-26T18:30:00Z' });
    expect(parsed.title).toBe('');
    expect(parsed.startsAt).toEqual(new Date('2026-12-26T18:30:00.000Z'));
    expect(createScheduleSchema.safeParse({ title: 'x' }).success).toBe(false);
  });

  it('keeps the instant whatever the offset says', () => {
    const parsed = createScheduleSchema.parse({ startsAt: '2026-12-26T20:30:00+02:00' });
    expect(parsed.startsAt).toEqual(new Date('2026-12-26T18:30:00.000Z'));
  });

  it('refuses a time that is not an instant with its offset', () => {
    for (const startsAt of ['2026-12-26', '2026-12-26T18:30:00', 'tomorrow', 5, null]) {
      expect(createScheduleSchema.safeParse({ startsAt }).success).toBe(false);
    }
  });

  it('trims the title, makes it one line and caps it at 80', () => {
    const base = { startsAt: '2026-12-26T18:30:00Z' };
    expect(createScheduleSchema.parse({ ...base, title: '  Friday\nnight  ' }).title).toBe(
      'Friday night',
    );
    expect(createScheduleSchema.parse({ ...base, title: '   ' }).title).toBe('');
    expect(createScheduleSchema.safeParse({ ...base, title: 'x'.repeat(80) }).success).toBe(true);
    expect(createScheduleSchema.safeParse({ ...base, title: 'x'.repeat(81) }).success).toBe(false);
  });

  it("takes no other field (the audience is the Live's, never the schedule's)", () => {
    expect(
      createScheduleSchema.safeParse({ startsAt: '2026-12-26T18:30:00Z', audience: 'DECK' })
        .success,
    ).toBe(false);
  });
});

describe('changing a scheduled Live', () => {
  it('takes a title, a time or both, and refuses nothing at all', () => {
    expect(updateScheduleSchema.safeParse({ title: 'New' }).success).toBe(true);
    expect(updateScheduleSchema.safeParse({ startsAt: '2026-12-26T18:30:00Z' }).success).toBe(true);
    expect(updateScheduleSchema.safeParse({}).success).toBe(false);
    expect(updateScheduleSchema.safeParse({ title: 'a', other: 1 }).success).toBe(false);
  });

  it('keeps an empty title as a change to no title', () => {
    expect(updateScheduleSchema.parse({ title: '' }).title).toBe('');
  });
});

describe('the cursor of the lists', () => {
  it('is optional and read as its values', () => {
    expect(scheduleQuerySchema.parse({}).after).toBeUndefined();
    const after = scheduleQuerySchema.parse({ after: `2026-12-26T18:30:00.000Z_${ID}` }).after;
    expect(after).toEqual({ startsAt: new Date('2026-12-26T18:30:00.000Z'), id: ID });
  });

  it('refuses what is not a cursor', () => {
    expect(scheduleQuerySchema.safeParse({ after: 'x' }).success).toBe(false);
    expect(scheduleQuerySchema.safeParse({ after: `${'x'.repeat(100)}_${ID}` }).success).toBe(
      false,
    );
  });
});

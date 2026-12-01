import { describe, expect, it } from 'vitest';
import {
  NOW_LIST_MAX,
  NOW_MIN_PEOPLE,
  NOW_STARTS_PER_DAY,
  changesFilters,
  fitsBothWays,
  filtersAccept,
  startsToday,
  type NowFilters,
} from './swipe-now.rules.js';
import { startNowSchema } from './swipe-now.schemas.js';

const NOW = new Date('2026-12-01T12:00:00Z');

const person = (extra: Partial<NowFilters> = {}): NowFilters => ({
  gender: 'MAN',
  seeking: [],
  ageMin: 18,
  ageMax: 99,
  sameCountry: false,
  country: 'ES',
  birthYear: 1990,
  ...extra,
});

describe('the constants of Now', () => {
  it('are the spec: 5 people, 30 cards, 3 starts a day', () => {
    expect([NOW_MIN_PEOPLE, NOW_LIST_MAX, NOW_STARTS_PER_DAY]).toEqual([5, 30, 3]);
  });
});

describe("what a person's filters accept", () => {
  it('takes anyone with no filters, also someone with no year of birth', () => {
    expect(filtersAccept(person(), person({ gender: null, birthYear: null }), NOW)).toBe(true);
  });

  it("needs the other's gender to be in `seeking` when it is not empty", () => {
    const viewer = person({ seeking: ['WOMAN'] });
    expect(filtersAccept(viewer, person({ gender: 'WOMAN' }), NOW)).toBe(true);
    expect(filtersAccept(viewer, person({ gender: 'MAN' }), NOW)).toBe(false);
    expect(filtersAccept(viewer, person({ gender: null }), NOW)).toBe(false);
  });

  it('takes the age range from the year of birth, ends included', () => {
    const viewer = person({ ageMin: 30, ageMax: 40 });
    const born = (age: number) => person({ birthYear: NOW.getUTCFullYear() - age });
    expect([29, 30, 40, 41].map((age) => filtersAccept(viewer, born(age), NOW))).toEqual([
      false,
      true,
      true,
      false,
    ]);
    expect(filtersAccept(viewer, person({ birthYear: null }), NOW)).toBe(false);
  });

  it('needs the same country when "only my country" is on, and the person to have one', () => {
    expect(filtersAccept(person({ sameCountry: true }), person({ country: 'ES' }), NOW)).toBe(true);
    expect(filtersAccept(person({ sameCountry: true }), person({ country: 'MX' }), NOW)).toBe(
      false,
    );
    expect(filtersAccept(person({ sameCountry: true }), person({ country: null }), NOW)).toBe(
      false,
    );
    expect(
      filtersAccept(person({ sameCountry: true, country: null }), person({ country: null }), NOW),
    ).toBe(false);
  });
});

describe('fitting both ways', () => {
  it('needs each one to fit the other: one way is not enough', () => {
    const a = person({ gender: 'MAN', seeking: ['WOMAN'] });
    const b = person({ gender: 'WOMAN', seeking: ['MAN'] });
    const c = person({ gender: 'WOMAN', seeking: ['WOMAN'] });
    expect(fitsBothWays(a, b, NOW)).toBe(true);
    expect(fitsBothWays(b, a, NOW)).toBe(true);
    expect(filtersAccept(a, c, NOW)).toBe(true);
    expect(fitsBothWays(a, c, NOW)).toBe(false);
    expect(fitsBothWays(c, a, NOW)).toBe(false);
  });

  it('holds "only my country" from either side', () => {
    const strict = person({ sameCountry: true, country: 'ES' });
    const abroad = person({ country: 'MX' });
    expect(fitsBothWays(strict, abroad, NOW)).toBe(false);
    expect(fitsBothWays(abroad, strict, NOW)).toBe(false);
  });

  it('holds the age range from either side', () => {
    const young = person({ birthYear: NOW.getUTCFullYear() - 22, ageMin: 18, ageMax: 25 });
    const old = person({ birthYear: NOW.getUTCFullYear() - 50 });
    expect(filtersAccept(old, young, NOW)).toBe(true);
    expect(fitsBothWays(young, old, NOW)).toBe(false);
  });
});

describe('the start counter', () => {
  it('counts inside 24 hours and is nothing after them', () => {
    const since = new Date(NOW.getTime() - 23 * 3600_000);
    expect(startsToday(2, since, NOW)).toEqual({ count: 2, since });
    expect(startsToday(2, new Date(NOW.getTime() - 24 * 3600_000), NOW)).toEqual({
      count: 0,
      since: null,
    });
    expect(startsToday(null, null, NOW)).toEqual({ count: 0, since: null });
    expect(startsToday(3, null, NOW)).toEqual({ count: 0, since: null });
  });
});

describe('the body of a start', () => {
  const ok = { cityId: 'ES-madrid', intention: 'DRINK', minutes: 60 };

  it('takes a city, an intention, an optional line and 60 or 120 minutes', () => {
    expect(startNowSchema.safeParse(ok).success).toBe(true);
    expect(startNowSchema.safeParse({ ...ok, minutes: 120, line: ' hi ' })).toMatchObject({
      success: true,
      data: { line: 'hi' },
    });
    expect(startNowSchema.safeParse({ ...ok, minutes: 90 }).success).toBe(false);
    expect(startNowSchema.safeParse({ ...ok, intention: 'BAR' }).success).toBe(false);
    expect(startNowSchema.safeParse({ ...ok, line: 'x'.repeat(81) }).success).toBe(false);
  });

  it('refuses any other key, a position above all', () => {
    for (const extra of [
      { lat: 40.4 },
      { lng: -3.7 },
      { latitude: 1 },
      { position: {} },
      { x: 1 },
    ]) {
      expect(startNowSchema.safeParse({ ...ok, ...extra }).success).toBe(false);
    }
  });
});

describe('changesFilters: a change of the value of a filter (rule 10)', () => {
  const mirrored = {
    user: { gender: 'MAN', country: 'ES', birthYear: 1990 },
    profile: {
      gender: 'MAN',
      country: 'ES',
      birthYear: 1990,
      seeking: ['WOMAN'],
      ageMin: 25,
      ageMax: 40,
      sameCountry: true,
    },
  };

  it('lets the same values and the omitted ones pass', () => {
    expect(changesFilters({}, mirrored)).toBe(false);
    expect(
      changesFilters(
        {
          gender: 'MAN',
          country: 'ES',
          birthYear: 1990,
          seeking: ['WOMAN'],
          ageMin: 25,
          ageMax: 40,
          sameCountry: true,
        },
        mirrored,
      ),
    ).toBe(false);
  });

  it('flags every filter that changes, and the order of seeking is not a change', () => {
    const changed = [
      { gender: 'WOMAN' },
      { country: 'MX' },
      { country: null },
      { birthYear: 1985 },
      { seeking: [] },
      { ageMin: 26 },
      { ageMax: 41 },
      { sameCountry: false },
    ];
    for (const change of changed) {
      expect([JSON.stringify(change), changesFilters(change, mirrored)]).toEqual([
        JSON.stringify(change),
        true,
      ]);
    }
    const two = { ...mirrored, profile: { ...mirrored.profile, seeking: ['WOMAN', 'MAN'] } };
    expect(changesFilters({ seeking: ['MAN', 'WOMAN'] }, two)).toBe(false);
  });

  it('compares with the account and with the mirror the list reads: both must already hold it', () => {
    const drifted = {
      user: mirrored.user,
      profile: { ...mirrored.profile, gender: 'WOMAN', country: 'MX', birthYear: 1985 },
    };
    // The account's own value is a change as far as the list is concerned.
    expect(changesFilters({ gender: 'MAN' }, drifted)).toBe(true);
    expect(changesFilters({ country: 'ES' }, drifted)).toBe(true);
    expect(changesFilters({ birthYear: 1990 }, drifted)).toBe(true);
    // And the mirror's value is a change of the account.
    expect(changesFilters({ gender: 'WOMAN' }, drifted)).toBe(true);
  });

  it('has no mirror to compare with when there is no Swipe profile', () => {
    const none = { user: mirrored.user, profile: null };
    expect(changesFilters({ gender: 'MAN' }, none)).toBe(false);
    expect(changesFilters({ gender: 'WOMAN' }, none)).toBe(true);
  });
});

import { describe, expect, it } from 'vitest';
import { ageOn, birthYearOf } from './age.js';

describe('ageOn', () => {
  it('counts whole years, the birthday included', () => {
    const today = new Date('2026-11-07T12:00:00Z');
    expect(ageOn('2008-11-07', today)).toBe(18);
    expect(ageOn('2008-11-08', today)).toBe(17);
    expect(ageOn('2008-12-01', today)).toBe(17);
    expect(ageOn('1990-01-31', today)).toBe(36);
  });
});

describe('birthYearOf', () => {
  const today = new Date('2026-11-30T12:00:00Z');

  it('keeps the year of someone who is 18 today and refuses the day before', () => {
    expect(birthYearOf('2008-11-30', today)).toBe(2008);
    expect(() => birthYearOf('2008-12-01', today)).toThrow('18');
  });

  it('refuses over 120', () => {
    expect(() => birthYearOf('1900-01-01', today)).toThrow('Bad Request');
  });
});

import { describe, expect, it } from 'vitest';
import { ApiError } from './api/errors';
import {
  birthDateProblem,
  birthDateRefusal,
  isAlreadySet,
  normalizeUsername,
  emailLanguage,
  USERNAME,
  usernameRefusal,
} from './account-profile';

const NOW = new Date('2026-11-30T12:00:00Z');

describe('usernames', () => {
  it("follow Cruising's pattern", () => {
    for (const ok of ['abc', 'a_b', 'user_123', 'a'.repeat(20)])
      expect(USERNAME.test(ok)).toBe(true);
    for (const bad of ['ab', 'a.b', 'A_b', 'a'.repeat(21), 'a b', 'ñandú'])
      expect(USERNAME.test(bad)).toBe(false);
  });

  it('are trimmed, lower-cased and lose a leading @', () => {
    expect(normalizeUsername('  @Neo_Q ')).toBe('neo_q');
    expect(normalizeUsername(null)).toBe('');
  });
});

describe('birthDateProblem', () => {
  it('accepts an adult, on the birthday itself too', () => {
    expect(birthDateProblem('1990-05-17', NOW)).toBeNull();
    expect(birthDateProblem('2008-11-30', NOW)).toBeNull();
  });

  it('refuses under 18 the day before the birthday', () => {
    expect(birthDateProblem('2008-12-01', NOW)).toBe('underage');
    expect(birthDateProblem('2020-01-01', NOW)).toBe('underage');
  });

  it('refuses what is not a real date, the future and over 120', () => {
    expect(birthDateProblem('', NOW)).toBe('required');
    expect(birthDateProblem('17/05/1990', NOW)).toBe('invalid');
    expect(birthDateProblem('1990-02-30', NOW)).toBe('invalid');
    expect(birthDateProblem('2027-01-01', NOW)).toBe('invalid');
    expect(birthDateProblem('1890-01-01', NOW)).toBe('invalid');
  });
});

describe('the API refusals', () => {
  it('maps 403 to under 18 and 400 on birthDate to invalid', () => {
    expect(birthDateRefusal(new ApiError(403, {}))).toBe('underage');
    expect(
      birthDateRefusal(new ApiError(400, { errors: [{ path: 'birthDate', message: 'bad' }] })),
    ).toBe('invalid');
    expect(birthDateRefusal(new ApiError(400, {}))).toBeNull();
    expect(birthDateRefusal(new Error('x'))).toBeNull();
  });

  it('maps 409 to taken and 400 on username to reserved', () => {
    expect(usernameRefusal(new ApiError(409, { code: 'USERNAME_TAKEN' }))).toBe('taken');
    // A bare 409 (or ALREADY_SET) is not "taken".
    expect(usernameRefusal(new ApiError(409, {}))).toBeNull();
    expect(usernameRefusal(new ApiError(409, { code: 'ALREADY_SET' }))).toBeNull();
    expect(isAlreadySet(new ApiError(409, { code: 'ALREADY_SET' }))).toBe(true);
    expect(isAlreadySet(new ApiError(409, {}))).toBe(false);
    expect(
      usernameRefusal(new ApiError(400, { errors: [{ path: 'username', message: 'x' }] })),
    ).toBe('reserved');
    expect(usernameRefusal(new ApiError(500, {}))).toBeNull();
  });
});

describe('the language the emails select shows', () => {
  it('is the saved one, whatever language the page is in', () => {
    expect(emailLanguage('es', 'en')).toBe('es');
    expect(emailLanguage('en', 'es')).toBe('en');
  });

  it('reads Cruising’s other languages as English: the rest of Neoqlick writes in English then', () => {
    for (const saved of ['fr', 'de', 'it', 'pt']) expect(emailLanguage(saved, 'es')).toBe('en');
  });

  it('falls back to the page’s language when the API does not say (an older one)', () => {
    expect(emailLanguage(undefined, 'es')).toBe('es');
    expect(emailLanguage(undefined, 'en')).toBe('en');
    expect(emailLanguage(undefined, 'de')).toBe('en');
  });
});

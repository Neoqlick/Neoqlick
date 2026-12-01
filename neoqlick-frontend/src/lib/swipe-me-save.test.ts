import { describe, expect, it } from 'vitest';
import { ApiError } from './api/errors';
import { fieldErrorsFor, isNowActive, sectionFieldErrors } from './swipe-me-save';

describe('Now locks the filters', () => {
  it('is only a 409 with the code NOW_ACTIVE', () => {
    expect(isNowActive(new ApiError(409, { code: 'NOW_ACTIVE' }))).toBe(true);
    expect(isNowActive(new ApiError(409, { code: 'ACCOUNT_INCOMPLETE' }))).toBe(false);
    expect(isNowActive(new ApiError(409))).toBe(false);
    expect(isNowActive(new ApiError(400, { code: 'NOW_ACTIVE' }))).toBe(false);
    expect(isNowActive(new Error('NOW_ACTIVE'))).toBe(false);
    expect(isNowActive(null)).toBe(false);
  });
});

describe('the API’s field errors, on the inputs they are about', () => {
  const text = (key: string, max: number) => `${key}:${max}`;

  it('maps each path to its field and its plain words', () => {
    expect(
      sectionFieldErrors(
        { sameCountry: 'x', ageMin: 'x', bio: 'x', interests: 'x', seeking: 'x' },
        text,
      ),
    ).toEqual({
      sameCountry: 'sameCountry:5',
      ageMin: 'ages:5',
      bio: 'bio:5',
      interests: 'interests:5',
      seeking: 'seeking:5',
    });
  });

  it('reads the field from the first segment of a longer path', () => {
    expect(sectionFieldErrors({ 'interests.2': 'x', 'seeking.0': 'y' }, text)).toEqual({
      interests: 'interests:5',
      seeking: 'seeking:5',
    });
  });

  it('says the ages once on each of their inputs', () => {
    expect(sectionFieldErrors({ ageMax: 'x' }, text)).toEqual({ ageMax: 'ages:5' });
  });

  it('ignores a path that is no field of these forms (the form’s own message says it)', () => {
    expect(
      sectionFieldErrors({ _form: 'x', gender: 'x', country: 'x', toString: 'x' }, text),
    ).toEqual({});
  });
});

describe('fieldErrorsFor: the same with another app’s fields', () => {
  it('knows only the fields it is given', () => {
    const text = (key: string, max: number) => `${key}:${max}`;
    expect(
      fieldErrorsFor(
        { language: 'lang', interests: 'list' },
        { language: 'x', 'interests.0': 'x', bio: 'x', constructor: 'x' },
        text,
      ),
    ).toEqual({ language: 'lang:5', interests: 'list:5' });
  });
});

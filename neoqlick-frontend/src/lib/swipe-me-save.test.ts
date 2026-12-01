import { describe, expect, it } from 'vitest';
import { sectionFieldErrors } from './swipe-me-save';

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

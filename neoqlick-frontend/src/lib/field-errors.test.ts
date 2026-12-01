import { describe, expect, it } from 'vitest';
import { fieldErrorsFor } from './field-errors';

describe('fieldErrorsFor', () => {
  const text = (key: string, max: number) => `${key}:${max}`;

  it('knows only the fields it is given, and reads a longer path by its first segment', () => {
    expect(
      fieldErrorsFor(
        { language: 'lang', interests: 'list' },
        { language: 'x', 'interests.0': 'x', bio: 'x', constructor: 'x' },
        text,
      ),
    ).toEqual({ language: 'lang:5', interests: 'list:5' });
  });

  it('says a field once, however many of its paths were refused', () => {
    const calls: string[] = [];
    fieldErrorsFor({ interests: 'list' }, { 'interests.0': 'x', 'interests.3': 'y' }, (key) => {
      calls.push(key);
      return key;
    });
    expect(calls).toEqual(['list']);
  });

  it('ignores the form’s own path and names of Object.prototype', () => {
    expect(
      fieldErrorsFor({ bio: 'bio' }, { _form: 'x', toString: 'x', __proto__: 'x' }, text),
    ).toEqual({});
  });
});

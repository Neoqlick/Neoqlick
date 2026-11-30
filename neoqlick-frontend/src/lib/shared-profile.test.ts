import { describe, expect, it } from 'vitest';
import { sharedChange } from './shared-profile';
import { PROFILE_COUNTRIES } from './countries';

const isCountry = (value: string) => PROFILE_COUNTRIES.includes(value);

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
}

describe('sharedChange', () => {
  it('leaves a field the form does not show alone', () => {
    expect(sharedChange(form({ bio: 'x' }), 'country', isCountry)).toBeUndefined();
  });

  it('leaves an unchanged field alone, empty or not', () => {
    expect(
      sharedChange(form({ country: 'AL', countryWas: 'AL' }), 'country', isCountry),
    ).toBeUndefined();
    expect(
      sharedChange(form({ country: '', countryWas: '' }), 'country', isCountry),
    ).toBeUndefined();
  });

  it('sends a changed value, and null when it was cleared', () => {
    expect(sharedChange(form({ country: 'NO', countryWas: 'ES' }), 'country', isCountry)).toBe(
      'NO',
    );
    expect(sharedChange(form({ country: '', countryWas: 'ES' }), 'country', isCountry)).toBeNull();
    expect(sharedChange(form({ country: 'NO' }), 'country', isCountry)).toBe('NO');
  });

  it('knows a country outside the old short list', () => {
    expect(PROFILE_COUNTRIES).toContain('AL');
    expect(sharedChange(form({ country: 'AL', countryWas: 'ES' }), 'country', isCountry)).toBe(
      'AL',
    );
  });

  it('ignores a value that is not on the list', () => {
    expect(
      sharedChange(form({ country: 'ZZ', countryWas: 'ES' }), 'country', isCountry),
    ).toBeUndefined();
  });
});

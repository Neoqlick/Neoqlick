import { describe, expect, it } from 'vitest';
import { PLACE_COUNTRIES } from './countries';
import { countryText, FRENCH_COUNTRIES } from './country-grammar';
import { countryName } from './cruising';

const inCountry = (locale: string, code: string) =>
  countryText(locale, code, countryName(code, locale)).inCountry;

describe('a country inside a sentence', () => {
  it('writes the French preposition and article of each gender and number', () => {
    expect(inCountry('fr', 'ES')).toBe('en Espagne');
    expect(inCountry('fr', 'IT')).toBe('en Italie');
    expect(inCountry('fr', 'PT')).toBe('au Portugal');
    expect(inCountry('fr', 'MX')).toBe('au Mexique');
    expect(inCountry('fr', 'EC')).toBe('en Équateur');
    expect(inCountry('fr', 'US')).toBe('aux États-Unis');
    expect(inCountry('fr', 'NL')).toBe('aux Pays-Bas');
    expect(inCountry('fr', 'GB')).toBe('au Royaume-Uni');
    expect(inCountry('fr', 'CU')).toBe('à Cuba');
    expect(inCountry('fr', 'PR')).toBe('à Porto Rico');
  });

  it('writes the English "the", the German and Italian articles and the Portuguese ones', () => {
    expect(inCountry('en', 'ES')).toBe('in Spain');
    expect(inCountry('en', 'US')).toBe('in the United States');
    expect(inCountry('en', 'NL')).toBe('in the Netherlands');
    expect(inCountry('en', 'DO')).toBe('in the Dominican Republic');
    expect(inCountry('de', 'ES')).toBe('in Spanien');
    expect(inCountry('de', 'US')).toBe('in den Vereinigten Staaten');
    expect(inCountry('de', 'CH')).toBe('in der Schweiz');
    expect(inCountry('it', 'IT')).toBe('in Italia');
    expect(inCountry('it', 'US')).toBe('negli Stati Uniti');
    expect(inCountry('it', 'NL')).toBe('nei Paesi Bassi');
    expect(inCountry('pt', 'PT')).toBe('em Portugal');
    expect(inCountry('pt', 'BR')).toBe('no Brasil');
    expect(inCountry('pt', 'US')).toBe('nos Estados Unidos');
    expect(inCountry('pt', 'AR')).toBe('na Argentina');
    expect(inCountry('es', 'ES')).toBe('en España');
  });

  it('keeps the country’s own name next to it, in every language', () => {
    for (const locale of ['en', 'es', 'fr', 'de', 'it', 'pt']) {
      const text = countryText(locale, 'es', 'Name');
      expect(text.country).toBe('Name');
      expect(text.inCountry).toContain('Name');
    }
  });

  it('names in French every country a place can be in, so none is left to the default', () => {
    expect(PLACE_COUNTRIES.filter((code) => !FRENCH_COUNTRIES.includes(code))).toEqual([]);
    // The default is feminine ("en"); a masculine country that fell to it would read "en Portugal".
    // These are the masculine, plural and island ones of the list the API accepts for places.
    const notEn = PLACE_COUNTRIES.filter((code) => !inCountry('fr', code).startsWith('en '));
    expect(notEn).toEqual(
      expect.arrayContaining([
        'MX',
        'CL',
        'PE',
        'VE',
        'GT',
        'CU',
        'HN',
        'PY',
        'SV',
        'NI',
        'CR',
        'PA',
        'PR',
        'US',
        'CA',
        'GB',
        'PT',
        'NL',
        'DK',
      ]),
    );
    const enList = PLACE_COUNTRIES.filter((code) => inCountry('fr', code).startsWith('en '));
    expect(enList).not.toContain('PT');
    expect(enList).not.toContain('US');
  });
});

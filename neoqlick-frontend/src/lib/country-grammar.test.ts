import { describe, expect, it } from 'vitest';
import { PLACE_COUNTRIES } from './countries';
import { countryText, GRAMMAR_COUNTRIES } from './country-grammar';
import { countryName } from './cruising';

const words = (locale: string, code: string) =>
  countryText(locale, code, countryName(code, locale));
const inCountry = (locale: string, code: string) => words(locale, code).inCountry;
const ofCountry = (locale: string, code: string) => words(locale, code).ofCountry;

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
    expect(inCountry('pt', 'MX')).toBe('no México');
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

  it('names in every language every country a place can be in, and each one once', () => {
    for (const locale of ['en', 'es', 'fr', 'de', 'it', 'pt']) {
      const named = GRAMMAR_COUNTRIES[locale] ?? [];
      expect(
        PLACE_COUNTRIES.filter((code) => !named.includes(code)),
        `${locale}: missing`,
      ).toEqual([]);
      expect(
        named.filter((code, at) => named.indexOf(code) !== at),
        `${locale}: twice`,
      ).toEqual([]);
      expect(
        named.filter((code) => !(PLACE_COUNTRIES as readonly string[]).includes(code)),
        `${locale}: not a place country`,
      ).toEqual([]);
    }
  });

  it('writes the Portuguese article of the countries the plain "em" used to take', () => {
    expect(inCountry('pt', 'GR')).toBe('na Grécia');
    expect(inCountry('pt', 'BE')).toBe('na Bélgica');
    expect(inCountry('pt', 'IE')).toBe('na Irlanda');
    expect(inCountry('pt', 'AT')).toBe('na Áustria');
    expect(inCountry('pt', 'SE')).toBe('na Suécia');
    expect(inCountry('pt', 'NO')).toBe('na Noruega');
    expect(inCountry('pt', 'DK')).toBe('na Dinamarca');
    expect(inCountry('pt', 'FI')).toBe('na Finlândia');
    expect(inCountry('pt', 'PL')).toBe('na Polónia');
    expect(inCountry('pt', 'RO')).toBe('na Roménia');
    expect(inCountry('pt', 'CR')).toBe('na Costa Rica');
    expect(inCountry('pt', 'PA')).toBe('no Panamá');
    expect(inCountry('pt', 'GT')).toBe('na Guatemala');
    expect(inCountry('pt', 'NI')).toBe('na Nicarágua');
    expect(inCountry('pt', 'HN')).toBe('em Honduras');
    expect(inCountry('pt', 'ES')).toBe('em Espanha');
  });

  it('reads the Portuguese of Portugal, not the Brazilian spellings', () => {
    expect(countryName('PL', 'pt')).toBe('Polónia');
    expect(countryName('RO', 'pt')).toBe('Roménia');
    expect(countryName('NL', 'pt')).toBe('Países Baixos');
    // The other languages keep their own.
    expect(countryName('PL', 'es')).toBe('Polonia');
  });

  it('writes the country after "cities" with the right article in every language', () => {
    expect(ofCountry('es', 'ES')).toBe('de España');
    expect(ofCountry('es', 'GB')).toBe('del Reino Unido');
    expect(ofCountry('es', 'US')).toBe('de los Estados Unidos');
    expect(ofCountry('en', 'ES')).toBe('in Spain');
    expect(ofCountry('en', 'US')).toBe('in the United States');
    expect(ofCountry('fr', 'ES')).toBe('d’Espagne');
    expect(ofCountry('fr', 'PL')).toBe('de Pologne');
    expect(ofCountry('fr', 'PT')).toBe('du Portugal');
    expect(ofCountry('fr', 'US')).toBe('des États-Unis');
    expect(ofCountry('fr', 'EC')).toBe('d’Équateur');
    expect(ofCountry('fr', 'CU')).toBe('de Cuba');
    expect(ofCountry('de', 'ES')).toBe('in Spanien');
    expect(ofCountry('de', 'CH')).toBe('in der Schweiz');
    expect(ofCountry('de', 'GB')).toBe('im Vereinigten Königreich');
    expect(ofCountry('de', 'NL')).toBe('in den Niederlanden');
    expect(ofCountry('de', 'US')).toBe('in den Vereinigten Staaten');
    expect(ofCountry('de', 'DO')).toBe('in der Dominikanischen Republik');
    expect(ofCountry('es', 'DO')).toBe('de la República Dominicana');
    expect(inCountry('es', 'DO')).toBe('en la República Dominicana');
    expect(ofCountry('it', 'ES')).toBe('della Spagna');
    expect(ofCountry('it', 'IT')).toBe('dell’Italia');
    expect(ofCountry('it', 'MX')).toBe('del Messico');
    expect(ofCountry('it', 'US')).toBe('degli Stati Uniti');
    expect(ofCountry('it', 'NL')).toBe('dei Paesi Bassi');
    expect(ofCountry('it', 'CU')).toBe('di Cuba');
    expect(ofCountry('pt', 'ES')).toBe('de Espanha');
    expect(ofCountry('pt', 'GR')).toBe('da Grécia');
    expect(ofCountry('pt', 'US')).toBe('dos Estados Unidos');
  });

  it('keeps the French default (feminine) for the countries only the test could miss', () => {
    // The masculine, plural and island ones of the list the API accepts for places.
    const notEn = PLACE_COUNTRIES.filter((code) => !inCountry('fr', code).startsWith('en '));
    expect(notEn).toEqual(
      expect.arrayContaining(['MX', 'CL', 'PE', 'VE', 'GT', 'CU', 'HN', 'PY', 'SV', 'NI', 'CR']),
    );
    expect(notEn).toEqual(expect.arrayContaining(['PA', 'PR', 'US', 'CA', 'GB', 'PT', 'NL', 'DK']));
    const enList = PLACE_COUNTRIES.filter((code) => inCountry('fr', code).startsWith('en '));
    expect(enList).not.toContain('PT');
    expect(enList).not.toContain('US');
  });
});

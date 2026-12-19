/**
 * A country's name inside a sentence: "in Spain" is "en Espagne" in French but "au Portugal",
 * "aux États-Unis"; "in the Netherlands"; "in den Vereinigten Staaten". The messages never write the
 * preposition next to `{country}`: they take `inCountry` ("in", "en", "à", "au"… with the article)
 * from here. The tables name each country that needs more than the plain preposition, and the test
 * checks every country a place can be in. Pure: the pages, the metadata and the tests share it.
 */

export type CountryText = {
  /** The name as the language writes it. */
  country: string;
  /** "in {the} Country": the preposition and the article included ("en Espagne", "au Portugal"). */
  inCountry: string;
};

// English: the countries whose name takes "the".
const EN_THE = new Set([
  'AE',
  'BS',
  'CD',
  'CF',
  'CG',
  'DO',
  'GB',
  'GM',
  'KM',
  'MH',
  'MV',
  'NL',
  'PH',
  'SB',
  'SC',
  'US',
]);

// German: the phrases whose article is declined (the name changes with it), kept whole.
const DE_IN: Record<string, string> = {
  AE: 'in den Vereinigten Arabischen Emiraten',
  CH: 'in der Schweiz',
  DO: 'in der Dominikanischen Republik',
  GB: 'im Vereinigten Königreich',
  NL: 'in den Niederlanden',
  PH: 'auf den Philippinen',
  SK: 'in der Slowakei',
  TR: 'in der Türkei',
  UA: 'in der Ukraine',
  US: 'in den Vereinigten Staaten',
};

// Italian: the phrases with an article, or "a" for an island state; the others are "in X".
const IT: Record<string, string> = {
  AE: 'negli Emirati Arabi Uniti',
  CU: 'a Cuba',
  CY: 'a Cipro',
  CZ: 'nella Repubblica Ceca',
  DO: 'nella Repubblica Dominicana',
  GB: 'nel Regno Unito',
  HT: 'ad Haiti',
  MT: 'a Malta',
  NL: 'nei Paesi Bassi',
  PH: 'nelle Filippine',
  PR: 'a Porto Rico',
  US: 'negli Stati Uniti',
};

// Portuguese: the article each name takes; the others are "em X" and "de X".
// m masculine, f feminine, mp masculine plural, fp feminine plural.
const PT: Record<string, 'm' | 'f' | 'mp' | 'fp'> = {
  AE: 'mp',
  AR: 'f',
  AU: 'f',
  BO: 'f',
  BR: 'm',
  CA: 'm',
  CH: 'f',
  CL: 'm',
  CN: 'f',
  CO: 'f',
  CZ: 'f',
  DE: 'f',
  DO: 'f',
  EC: 'm',
  EG: 'm',
  GB: 'm',
  IN: 'f',
  JP: 'm',
  MX: 'm',
  NL: 'mp',
  PE: 'm',
  PH: 'fp',
  PY: 'm',
  RU: 'f',
  TR: 'f',
  US: 'mp',
  UY: 'm',
  VE: 'f',
};
const PT_IN = { m: 'no', f: 'na', mp: 'nos', fp: 'nas' } as const;

// French: f feminine ("en"), m masculine ("au"), mv masculine that starts with a vowel ("en"), p
// plural ("aux"), i an island or a city state ("à").
const FR: Record<string, 'f' | 'm' | 'mv' | 'p' | 'i'> = {
  AR: 'f',
  AT: 'f',
  AD: 'f',
  AU: 'f',
  BE: 'f',
  BG: 'f',
  BO: 'f',
  BR: 'm',
  CA: 'm',
  CH: 'f',
  CL: 'm',
  CN: 'f',
  CO: 'f',
  CR: 'm',
  CU: 'i',
  CY: 'i',
  CZ: 'f',
  DE: 'f',
  DK: 'm',
  DO: 'f',
  DZ: 'f',
  EC: 'mv',
  EG: 'f',
  ES: 'f',
  FI: 'f',
  FR: 'f',
  GB: 'm',
  GR: 'f',
  GT: 'm',
  HN: 'm',
  HR: 'f',
  HT: 'i',
  HU: 'f',
  IE: 'f',
  IL: 'mv',
  IN: 'f',
  IS: 'f',
  IT: 'f',
  JP: 'm',
  LU: 'm',
  MA: 'm',
  MT: 'i',
  MX: 'm',
  NI: 'm',
  NL: 'p',
  NO: 'f',
  NZ: 'f',
  PA: 'm',
  PE: 'm',
  PH: 'p',
  PL: 'f',
  PR: 'i',
  PT: 'm',
  PY: 'm',
  RO: 'f',
  RS: 'f',
  RU: 'f',
  SE: 'f',
  SG: 'i',
  SK: 'f',
  SV: 'm',
  TH: 'f',
  TN: 'f',
  TR: 'f',
  UA: 'f',
  US: 'p',
  UY: 'mv',
  VE: 'm',
  VN: 'm',
  ZA: 'f',
};

/** The countries the French table names (the test checks it holds every country of a place). */
export const FRENCH_COUNTRIES: readonly string[] = Object.keys(FR);

/** The words that put a country into a sentence, in the page's language. */
export function countryText(locale: string, code: string, name: string): CountryText {
  const upper = code.toUpperCase();
  return { country: name, inCountry: inCountry(locale, upper, name) };
}

function inCountry(locale: string, code: string, name: string): string {
  switch (locale) {
    case 'en':
      return EN_THE.has(code) ? `in the ${name}` : `in ${name}`;
    case 'es':
      return `en ${name}`;
    case 'de':
      return DE_IN[code] ?? `in ${name}`;
    case 'it':
      return IT[code] ?? `in ${name}`;
    case 'pt': {
      const kind = PT[code];
      return kind ? `${PT_IN[kind]} ${name}` : `em ${name}`;
    }
    case 'fr': {
      // A country the table does not name is taken as feminine, the most common: a place can only
      // be in the countries of `PLACE_COUNTRIES`, and a test checks that all of them are named.
      const kind = FR[code] ?? 'f';
      if (kind === 'f' || kind === 'mv') return `en ${name}`;
      if (kind === 'm') return `au ${name}`;
      if (kind === 'p') return `aux ${name}`;
      return `à ${name}`;
    }
    default:
      return `in ${name}`;
  }
}

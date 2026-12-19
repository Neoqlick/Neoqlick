/**
 * A country's name inside a sentence: "in Spain" is "en Espagne" in French but "au Portugal",
 * "aux États-Unis"; "of Spain" is "d'Espagne", "du Portugal", "des États-Unis". The messages never
 * write the preposition next to `{country}`: they take `inCountry` ("in", "en", "à", "au"… with the
 * article) or `ofCountry` ("of", "de", "d'", "du"…) from here.
 *
 * Every language has a table that names EVERY country a place can be in (`PLACE_COUNTRIES`), also
 * the ones that take the plain form (`none`), so a new country cannot fall through to a default
 * unseen: the test checks each table against the list. Pure: pages, metadata and tests share it.
 */

export type CountryText = {
  /** The name as the language writes it. */
  country: string;
  /** "in {the} Country": the preposition and the article included ("en Espagne", "au Portugal"). */
  inCountry: string;
  /** "of {the} Country" ("d'Espagne", "du Portugal", "de España"). */
  ofCountry: string;
};

/** Turns `{ kind: [codes] }` into a table by code; a code in two kinds is a mistake the test finds. */
function table<K extends string>(spec: Record<K, readonly string[]>): Record<string, K> {
  const out: Record<string, K> = {};
  for (const kind of Object.keys(spec) as K[]) {
    for (const code of spec[kind]) out[code] = kind;
  }
  return out;
}

const LISTED = (spec: Record<string, readonly string[]>) => Object.values(spec).flat();

// English: "the" for the names that take it; the others are plain.
const EN_SPEC = {
  none: [
    'ES',
    'MX',
    'AR',
    'CO',
    'CL',
    'PE',
    'VE',
    'EC',
    'GT',
    'CU',
    'BO',
    'HN',
    'PY',
    'SV',
    'NI',
    'CR',
    'PA',
    'UY',
    'PR',
    'CA',
    'IE',
    'FR',
    'PT',
    'IT',
    'DE',
    'BE',
    'CH',
    'AT',
    'SE',
    'NO',
    'DK',
    'FI',
    'PL',
    'RO',
    'GR',
    'AD',
    'AU',
  ],
  the: ['DO', 'US', 'GB', 'NL'],
} as const;

// Spanish: "en España"; "el" and "los" for the names a speaker gives an article ("del Reino Unido").
const ES_SPEC = {
  none: [
    'ES',
    'MX',
    'AR',
    'CO',
    'CL',
    'PE',
    'VE',
    'EC',
    'GT',
    'CU',
    'BO',
    'DO',
    'HN',
    'PY',
    'SV',
    'NI',
    'CR',
    'PA',
    'UY',
    'PR',
    'CA',
    'IE',
    'FR',
    'PT',
    'IT',
    'DE',
    'BE',
    'CH',
    'AT',
    'SE',
    'NO',
    'DK',
    'FI',
    'PL',
    'RO',
    'GR',
    'AD',
    'AU',
  ],
  el: ['GB'],
  los: ['US', 'NL'],
} as const;

// German: the names whose article is declined are kept whole; the others are "in X" and "von X".
const DE_ARTICLE: Record<string, { in: string; of: string }> = {
  CH: { in: 'in der Schweiz', of: 'von der Schweiz' },
  DO: { in: 'in der Dominikanischen Republik', of: 'von der Dominikanischen Republik' },
  GB: { in: 'im Vereinigten Königreich', of: 'vom Vereinigten Königreich' },
  NL: { in: 'in den Niederlanden', of: 'von den Niederlanden' },
  US: { in: 'in den Vereinigten Staaten', of: 'von den Vereinigten Staaten' },
};
const DE_SPEC = {
  none: [
    'ES',
    'MX',
    'AR',
    'CO',
    'CL',
    'PE',
    'VE',
    'EC',
    'GT',
    'CU',
    'BO',
    'HN',
    'PY',
    'SV',
    'NI',
    'CR',
    'PA',
    'UY',
    'PR',
    'CA',
    'IE',
    'FR',
    'PT',
    'IT',
    'DE',
    'BE',
    'AT',
    'SE',
    'NO',
    'DK',
    'FI',
    'PL',
    'RO',
    'GR',
    'AD',
    'AU',
  ],
  article: Object.keys(DE_ARTICLE),
} as const;

// Italian. f: "in Spagna", "della Spagna"; fv: a vowel ("dell'Argentina"); m: "in Messico", "del
// Messico"; mv: "dell'Ecuador"; fa / ma: an article after "in" too ("nella Repubblica Dominicana",
// "nel Regno Unito"); mp / mpv: plural ("nei Paesi Bassi", "negli Stati Uniti"); x: no article
// ("in Costa Rica", "di Costa Rica"); a / av: "a Cuba", "ad Andorra" and "di".
const IT_SPEC = {
  f: ['ES', 'CO', 'BO', 'FR', 'DE', 'CH', 'SE', 'NO', 'DK', 'FI', 'PL', 'RO', 'GR'],
  fv: ['AR', 'IE', 'IT', 'AT', 'AU'],
  m: ['MX', 'CL', 'PE', 'VE', 'PY', 'UY', 'CA', 'PT', 'BE', 'GT', 'NI'],
  mv: ['EC'],
  fa: ['DO'],
  ma: ['GB'],
  mp: ['NL'],
  mpv: ['US'],
  x: ['HN', 'SV', 'CR', 'PA'],
  a: ['CU', 'PR'],
  av: ['AD'],
} as const;

// Portuguese (Portugal): none "em X" ("de X"), m "no" ("do"), f "na" ("da"), mp "nos" ("dos").
const PT_SPEC = {
  none: ['ES', 'FR', 'IT', 'PT', 'CU', 'PR', 'AD', 'SV', 'HN'],
  m: ['MX', 'CL', 'PE', 'EC', 'PY', 'UY', 'PA', 'CA', 'GB'],
  f: [
    'AR',
    'CO',
    'VE',
    'GT',
    'BO',
    'DO',
    'NI',
    'CR',
    'IE',
    'DE',
    'BE',
    'CH',
    'AT',
    'SE',
    'NO',
    'DK',
    'FI',
    'PL',
    'RO',
    'GR',
    'AU',
  ],
  mp: ['US', 'NL'],
} as const;

// French: f feminine ("en", "d'"/"de"), m masculine ("au", "du"), mv masculine that starts with a
// vowel ("en", "d'"), p plural ("aux", "des"), i an island or a city state ("à", "de"/"d'").
const FR_SPEC = {
  f: [
    'AR',
    'AT',
    'AD',
    'AU',
    'BE',
    'CH',
    'CO',
    'BO',
    'DE',
    'DO',
    'ES',
    'FI',
    'FR',
    'GR',
    'IE',
    'IT',
    'PL',
    'RO',
    'SE',
    'NO',
  ],
  m: ['CA', 'CL', 'CR', 'DK', 'GB', 'GT', 'HN', 'MX', 'NI', 'PA', 'PE', 'PT', 'PY', 'SV', 'VE'],
  mv: ['EC', 'UY'],
  p: ['NL', 'US'],
  i: ['CU', 'PR'],
} as const;

const EN = table(EN_SPEC);
const ES = table(ES_SPEC);
const IT = table(IT_SPEC);
const PT = table(PT_SPEC);
const FR = table(FR_SPEC);

/** The countries each language's table names (the test checks that each holds every place country). */
export const GRAMMAR_COUNTRIES: Record<string, readonly string[]> = {
  en: LISTED(EN_SPEC),
  es: LISTED(ES_SPEC),
  de: LISTED(DE_SPEC),
  it: LISTED(IT_SPEC),
  pt: LISTED(PT_SPEC),
  fr: LISTED(FR_SPEC),
};

const VOWEL = /^[AEIOUYÀÂÄÉÈÊËÎÏÔÖÛÜ]/i;

/** The words that put a country into a sentence, in the page's language. */
export function countryText(locale: string, code: string, name: string): CountryText {
  const upper = code.toUpperCase();
  const [inCountry, ofCountry] = phrases(locale, upper, name);
  return { country: name, inCountry, ofCountry };
}

/** ["in X", "of X"] in the language; a country a table does not name takes the plain form. */
function phrases(locale: string, code: string, name: string): [string, string] {
  switch (locale) {
    case 'en':
      return EN[code] === 'the'
        ? [`in the ${name}`, `of the ${name}`]
        : [`in ${name}`, `of ${name}`];
    case 'es': {
      const kind = ES[code];
      if (kind === 'el') return [`en el ${name}`, `del ${name}`];
      if (kind === 'los') return [`en los ${name}`, `de los ${name}`];
      return [`en ${name}`, `de ${name}`];
    }
    case 'de': {
      const article = DE_ARTICLE[code];
      return article ? [article.in, article.of] : [`in ${name}`, `von ${name}`];
    }
    case 'it':
      return italian(IT[code], name);
    case 'pt': {
      const kind = PT[code];
      if (kind === 'm') return [`no ${name}`, `do ${name}`];
      if (kind === 'f') return [`na ${name}`, `da ${name}`];
      if (kind === 'mp') return [`nos ${name}`, `dos ${name}`];
      return [`em ${name}`, `de ${name}`];
    }
    case 'fr': {
      // The default is feminine, the most common; the test checks every place country is named.
      const kind = FR[code] ?? 'f';
      const de = VOWEL.test(name) ? `d’${name}` : `de ${name}`;
      if (kind === 'f') return [`en ${name}`, de];
      if (kind === 'mv') return [`en ${name}`, de];
      if (kind === 'm') return [`au ${name}`, `du ${name}`];
      if (kind === 'p') return [`aux ${name}`, `des ${name}`];
      return [`à ${name}`, de];
    }
    default:
      return [`in ${name}`, `of ${name}`];
  }
}

function italian(kind: keyof typeof IT_SPEC | undefined, name: string): [string, string] {
  switch (kind) {
    case 'f':
    case 'fv':
      return [`in ${name}`, kind === 'f' ? `della ${name}` : `dell’${name}`];
    case 'm':
      return [`in ${name}`, `del ${name}`];
    case 'mv':
      return [`in ${name}`, `dell’${name}`];
    case 'fa':
      return [`nella ${name}`, `della ${name}`];
    case 'ma':
      return [`nel ${name}`, `del ${name}`];
    case 'mp':
      return [`nei ${name}`, `dei ${name}`];
    case 'mpv':
      return [`negli ${name}`, `degli ${name}`];
    case 'a':
      return [`a ${name}`, `di ${name}`];
    case 'av':
      return [`ad ${name}`, `di ${name}`];
    default:
      return [`in ${name}`, `di ${name}`];
  }
}

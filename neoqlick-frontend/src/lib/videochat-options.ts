/**
 * Choices of the profiles: countries (ISO 3166-1 alpha-2, the one list every country select of the
 * account and the three apps uses) and the video chat's languages (ISO 639-1), named in the reader's language by Intl. Shared by server and client.
 */

import { PROFILE_COUNTRIES as COUNTRIES } from './countries';

const LANGUAGES = (
  'ar bg bn ca cs da de el en es et eu fa fi fr ga gl he hi hr hu id it ja ko lt lv ms nl no pl ' +
  'pt ro ru sk sl sq sr sv sw th tl tr uk ur vi zh'
).split(' ');

type Option = { value: string; label: string };

function sorted(
  codes: readonly string[],
  name: (code: string) => string,
  locale: string,
): Option[] {
  const collator = new Intl.Collator(locale);
  return codes
    .map((value) => ({ value, label: name(value) }))
    .sort((a, b) => collator.compare(a.label, b.label));
}

export function countryName(code: string, locale: string): string {
  return new Intl.DisplayNames([locale], { type: 'region' }).of(code) ?? code;
}

export function languageName(code: string, locale: string): string {
  return new Intl.DisplayNames([locale], { type: 'language' }).of(code) ?? code;
}

export function countryOptions(locale: string): Option[] {
  return sorted(COUNTRIES, (code) => countryName(code, locale), locale);
}

export function languageOptions(locale: string): Option[] {
  return sorted(LANGUAGES, (code) => languageName(code, locale), locale);
}

export function isCountry(code: string): boolean {
  return COUNTRIES.includes(code);
}

export function isLanguage(code: string): boolean {
  return LANGUAGES.includes(code);
}

/** The country's flag as emoji (regional indicator letters). */
export function countryFlag(code: string): string {
  return String.fromCodePoint(...[...code].map((letter) => 0x1f1a5 + letter.charCodeAt(0)));
}

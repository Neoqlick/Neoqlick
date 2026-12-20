import { defineRouting } from 'next-intl/routing';

/**
 * Every locale the app knows. The portal, the account host and the three apps speak all seven (`pt` is
 * European Portuguese, `pt-br` Brazilian, both lower case in the address);
 * the admin host speaks English and Spanish (`SITE_LOCALES`). The proxy keeps each host to its
 * own (`src/lib/locales.ts`).
 */
export const routing = defineRouting({
  locales: ['en', 'es', 'fr', 'de', 'it', 'pt', 'pt-br'],
  defaultLocale: 'en',
  localePrefix: 'always',
  // The pages' own hreflang links (metadata) are the only ones: on app hosts the proxy rewrites
  // paths, so next-intl's `Link` header named internal URLs such as /en/cruising/places.
  alternateLinks: false,
});

export type AppLocale = (typeof routing.locales)[number];

/** The admin host's languages, and the two the account emails are written in. */
export const SITE_LOCALES = ['en', 'es'] as const satisfies readonly AppLocale[];
export type SiteLocale = (typeof SITE_LOCALES)[number];

/** The languages of the portal, the account host and every app: all of them. */
export const CRUISING_LOCALES = routing.locales;

/** The five languages beyond English and Spanish. */
export const CRUISING_ONLY_LOCALES = [
  'fr',
  'de',
  'it',
  'pt',
  'pt-br',
] as const satisfies readonly AppLocale[];

/** A locale as the admin host's and the account emails': the five extra languages fall back to English. */
export function siteLocale(locale: string): SiteLocale {
  return locale === 'es' ? 'es' : 'en';
}

/** Open Graph's `og:locale` of each language. */
export const OG_LOCALES: Record<AppLocale, string> = {
  en: 'en_US',
  es: 'es_ES',
  fr: 'fr_FR',
  de: 'de_DE',
  it: 'it_IT',
  pt: 'pt_PT',
  'pt-br': 'pt_BR',
};

/**
 * The BCP 47 tag of each language, for `<html lang>`, `hreflang` and the `lang` of a link: the
 * address says `pt-br` in lower case, the tag says `pt-BR`, and `pt` is named for its country
 * (`pt-PT`) so a search engine can tell the two Portuguese apart.
 */
export const HTML_LANG: Record<AppLocale, string> = {
  en: 'en',
  es: 'es',
  fr: 'fr',
  de: 'de',
  it: 'it',
  pt: 'pt-PT',
  'pt-br': 'pt-BR',
};

/** The BCP 47 tag of a locale code for machines (`inLanguage`, `lang`); an unknown code is kept as it is. */
export function htmlLangOf(locale: string): string {
  return (HTML_LANG as Record<string, string>)[locale] ?? locale;
}

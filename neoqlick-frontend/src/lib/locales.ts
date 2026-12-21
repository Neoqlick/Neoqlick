/**
 * Which languages each host speaks: all seven of `routing.locales` on the portal, the account host and
 * the three apps (Cruising, Swipe and Videochat, on their hosts and on the app host), English and Spanish only on the admin host.
 * A new text for any of them comes in all seven.
 * Pure functions: the proxy, the links and the language switcher use them.
 */
import {
  CRUISING_LOCALES,
  CRUISING_ONLY_LOCALES,
  SITE_LOCALES,
  routing,
  type AppLocale,
} from '@/i18n/routing';
import { classifyHost } from './hosts';
import { webappForHost, type Webapp } from './webapps';

/** What a host serves for its languages: a web app, the app host, the account, the portal or the admin. */
export type HostApp = Webapp | 'shell' | 'account' | 'portal' | 'admin' | null;

/** The app of a host, its kind for the hosts that are not one app's, null for an unknown one. */
export function hostApp(host: string | null | undefined): HostApp {
  const { kind } = classifyHost(host);
  if (kind === 'account' || kind === 'portal' || kind === 'admin' || kind === 'shell') return kind;
  return webappForHost(host);
}

/** Whether a host speaks every language of `routing.locales`: every host but the admin's (and an unknown one's). */
function speaksAll(app: HostApp): boolean {
  return (
    app === 'cruising' ||
    app === 'swipe' ||
    app === 'videochat' ||
    app === 'shell' ||
    app === 'account' ||
    app === 'portal'
  );
}

/** `en|es|fr|de|it|pt|pt-br`, for the patterns that read a locale prefix. */
export const LOCALE_PATTERN = routing.locales.join('|');

const LOCALE_PREFIX = new RegExp(`^/(${LOCALE_PATTERN})(?=/|$)(?:/([^/]*))?`);

/** The locale prefix of a path and the section after it (`/fr/map` → fr, map), or null. */
export function localeOf(pathname: string): { locale: AppLocale; section: string } | null {
  const match = LOCALE_PREFIX.exec(pathname);
  if (!match) return null;
  return { locale: match[1] as AppLocale, section: match[2] ?? '' };
}

/** Whether a locale is one of the five beyond English and Spanish (fr, de, it, pt, pt-br). */
export function isCruisingOnlyLocale(locale: string): boolean {
  return (CRUISING_ONLY_LOCALES as readonly string[]).includes(locale);
}

/**
 * The languages a request may be served in: all seven on the apps' and the account's hosts and on
 * their routes (`/fr/cruising/…`, `/fr/swipe/…`, `/fr/videochat/…`, which the main host sends to
 * the app's host and Next.js fetches from itself by its IP address), English and Spanish everywhere
 * else (the admin).
 */
export function requestLocales(pathname: string, app: HostApp): readonly AppLocale[] {
  // The admin host speaks two, whatever the path: `/fr/swipe` there has no page to serve.
  if (app === 'admin') return SITE_LOCALES;
  const section = localeOf(pathname)?.section;
  if (speaksAll(app)) return CRUISING_LOCALES;
  if (
    section === 'cruising' ||
    section === 'swipe' ||
    section === 'videochat' ||
    section === 'account' ||
    section === 'neoqlick'
  ) {
    return CRUISING_LOCALES;
  }
  return SITE_LOCALES;
}

/**
 * Where a request in a language its host doesn't speak goes: the same path in English
 * (`/fr/users` on admin.neoqlick.com → `/en/users`), or null when it is served as it is.
 */
export function localeRedirect(pathname: string, app: HostApp): string | null {
  const prefix = localeOf(pathname);
  if (!prefix || requestLocales(pathname, app).includes(prefix.locale)) return null;
  return `/${routing.defaultLocale}${pathname.slice(prefix.locale.length + 1)}`;
}

/** The languages a host's language switcher, sitemap and hreflang list. */
export function appLocales(app: HostApp): readonly AppLocale[] {
  return speaksAll(app) ? CRUISING_LOCALES : SITE_LOCALES;
}

/** The language a host's pages are in for a visitor reading in `locale`: its own, or English. */
export function localeFor(app: HostApp, locale: string): AppLocale {
  const known = appLocales(app).find((l) => l === locale);
  return known ?? routing.defaultLocale;
}

/** Each language by its own name, as the language switcher lists them. */
export const LOCALE_NAMES: Record<AppLocale, string> = {
  en: 'English',
  es: 'Español',
  fr: 'Français',
  de: 'Deutsch',
  it: 'Italiano',
  pt: 'Português (Portugal)',
  'pt-br': 'Português (Brasil)',
};

const INTL_LOCALES: Record<AppLocale, string> = {
  en: 'en-GB',
  es: 'es-ES',
  fr: 'fr-FR',
  de: 'de-DE',
  it: 'it-IT',
  pt: 'pt-PT',
  'pt-br': 'pt-BR',
};

/**
 * A language as the switcher's button writes it: two letters. Brazilian Portuguese is `br` (the
 * menu names it in full): `PT-BR` is wider than the header's room on a 360 px phone.
 */
export function localeCode(locale: string): string {
  return locale === 'pt-br' ? 'br' : locale;
}

/** The language tag dates and numbers are written with (British English for English). */
export function intlLocale(locale: string): string {
  return INTL_LOCALES[locale as AppLocale] ?? INTL_LOCALES.en;
}

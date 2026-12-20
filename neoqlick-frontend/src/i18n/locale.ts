import { notFound } from 'next/navigation';
import { hasLocale } from 'next-intl';
import { SITE_LOCALES, routing, type AppLocale, type SiteLocale } from './routing';

/**
 * Narrows a `[locale]` route param to one of the admin host's locales (English or Spanish), or
 * renders the 404 page: the admin panel is only in those two, so `/fr/users` never renders even
 * if it gets past the proxy.
 */
export function resolveLocale(value: string): SiteLocale {
  if (!hasLocale(SITE_LOCALES, value)) notFound();
  return value;
}

/** Narrows a `[locale]` route param to any of the seven locales (the apps' and the portal's), or renders the 404 page. */
export function resolveCruisingLocale(value: string): AppLocale {
  if (!hasLocale(routing.locales, value)) notFound();
  return value;
}

/** Narrows an untrusted value (form field, header) to an admin-host locale, falling back to English. */
export function localeOrDefault(value: unknown): SiteLocale {
  return hasLocale(SITE_LOCALES, value) ? value : 'en';
}

/** Narrows an untrusted value to any of the seven locales, falling back to English. */
export function cruisingLocaleOrDefault(value: unknown): AppLocale {
  return hasLocale(routing.locales, value) ? value : routing.defaultLocale;
}

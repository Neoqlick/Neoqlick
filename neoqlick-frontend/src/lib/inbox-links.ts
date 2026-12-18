import 'server-only';
import { siteLocale } from '@/i18n/routing';
import { accountUrl } from '@/lib/account-links';
import { webappUrl } from '@/lib/webapp-seo';
import type { InboxApp } from './inbox';

/**
 * A page of an app on its own host, absolute, as the app switcher links it (the app's host signs
 * the person in). Cruising speaks the six languages, Swipe English and Spanish.
 */
export function inboxAppUrl(app: InboxApp, locale: string, path = ''): string {
  return webappUrl(app, app === 'cruising' ? locale : siteLocale(locale), path);
}

/**
 * The inbox as an app's messages page links it: absolute on the account host (or on this host
 * where single sign-on is off). Shown to everyone who sees that page and naming no app, so its
 * presence says nothing about the other app.
 */
export function inboxPageUrl(locale: string): string {
  return accountUrl(locale, '/inbox');
}

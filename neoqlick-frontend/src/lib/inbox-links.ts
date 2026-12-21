import 'server-only';
import { accountUrl } from '@/lib/account-links';
import { webappUrl } from '@/lib/webapp-seo';
import { CHATS_HREF } from '@/lib/shell-bar';
import type { InboxApp } from './inbox';
import { localeFor } from '@/lib/locales';

/**
 * A page of an app on its own host, absolute, as the app switcher links it (the app's host signs
 * the person in), in the page's language: both apps speak all seven.
 */
export function inboxAppUrl(app: InboxApp, locale: string, path = ''): string {
  return webappUrl(app, localeFor(app, locale), path);
}

/**
 * The inbox as an app's messages page links it: absolute on the account host (or on this host
 * where single sign-on is off). Shown to everyone who sees that page and naming no app, so its
 * presence says nothing about the other app. On the app host (`onShell`) it is Chats.
 */
export function inboxPageUrl(locale: string, onShell = false): string {
  if (onShell) return `/${locale}${CHATS_HREF}`;
  return accountUrl(locale, '/inbox');
}

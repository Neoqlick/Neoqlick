import 'server-only';
import { siteLocale } from '@/i18n/routing';
import { accountApps } from '@/lib/api/auth';
import { neoqlickAccountUrl } from '@/lib/portal-links';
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
 * The address of the inbox for an app's own messages page, or null: only a person who has entered
 * both Swipe and Cruising gets the link, and the link names no app. Any failure (the API down)
 * leaves the page without it rather than failing the page.
 */
export async function allMessagesHref(locale: string): Promise<string | null> {
  const apps = await accountApps().catch(() => null);
  if (!apps) return null;
  const entered = new Set(apps.items.map((item) => item.app));
  return entered.has('swipe') && entered.has('cruising')
    ? neoqlickAccountUrl(locale, '/inbox')
    : null;
}

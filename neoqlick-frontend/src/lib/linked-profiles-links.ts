import 'server-only';
import { siteLocale } from '@/i18n/routing';
import { PROFILE_ROUTES, profileName } from '@/lib/profile-address';
import { webappOrigin } from '@/lib/webapp-seo';
import type { LinkApp } from './linked-profiles';

/**
 * The other app's profile address, absolute on its host: the short `https://<host>/<name>` with no
 * language and no query (the host picks the language), or, for a name that equals a page address,
 * the long `https://<host>/<locale>/<members|people>/<name>` in the viewer's language (Swipe in
 * English or Spanish). It is the same rule as `profileHref`, written for another host.
 */
export function alsoOnUrl(app: LinkApp, nickname: string, locale: string): string {
  const origin = webappOrigin(app);
  const name = nickname.toLowerCase();
  if (profileName(nickname)) return `${origin}/${name}`;
  const language = app === 'swipe' ? siteLocale(locale) : locale;
  return `${origin}/${language}/${PROFILE_ROUTES[app] ?? 'members'}/${name}`;
}

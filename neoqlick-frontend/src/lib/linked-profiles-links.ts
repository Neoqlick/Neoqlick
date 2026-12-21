import 'server-only';
import { appLocaleFor } from '@/lib/account-profiles';
import { PROFILE_ROUTES, profileHref, profileName } from '@/lib/profile-address';
import { webappOrigin, webappUrl } from '@/lib/webapp-seo';
import type { LinkApp } from './linked-profiles';

/**
 * The other app's profile address, absolute on its host, written with the rules the account's
 * "Your profiles" block uses: the short `https://<host>/<name>` with no language and no query, or,
 * for a name that equals a page address, the app's own route in the viewer's language
 * (`appLocaleFor`: every app speaks all seven languages). On the app host (`onShell`) it is that
 * route there, in the page's language.
 */
export function alsoOnUrl(app: LinkApp, nickname: string, locale: string, onShell = false): string {
  const name = nickname.toLowerCase();
  if (onShell) return `/${locale}${profileHref(app, name, false).href}`;
  if (profileName(nickname)) return `${webappOrigin(app)}/${name}`;
  return webappUrl(app, appLocaleFor(app, locale), `/${PROFILE_ROUTES[app] ?? 'members'}/${name}`);
}

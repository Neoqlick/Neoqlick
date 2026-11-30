import 'server-only';
import { redirect } from 'next/navigation';
import { siteLocale } from '@/i18n/routing';
import { accountUrl, ssoEnabled } from '@/lib/account-links';
import { safeNextPath } from '@/lib/auth/session';
import { webappUrl } from '@/lib/webapp-seo';
import { WEBAPPS, type Webapp } from '@/lib/webapps';

/**
 * The completion page (architecture 5.5): where an account that lacks its age or a username
 * valid in every app fills them in, and where it goes back afterwards.
 */

/** The app a request names, when it is one of ours (never an address). */
export function completionApp(value: unknown): Webapp | null {
  return WEBAPPS.find((app) => app === value) ?? null;
}

export type CompletionTarget =
  /** A path of the account host: single sign-on's authorize step. */
  { kind: 'path'; path: string } | { kind: 'app'; app: Webapp } | { kind: 'home' };

/** Where the completion page leads: the authorize step it interrupted, else the app, else home. */
export function completionTarget(locale: string, app: unknown, next: unknown): CompletionTarget {
  const path = safeNextPath(next, locale);
  if (path) return { kind: 'path', path };
  const named = completionApp(app);
  return named ? { kind: 'app', app: named } : { kind: 'home' };
}

/** The address of a completion target, as a redirect needs it. */
export function completionDestination(locale: string, target: CompletionTarget): string {
  if (target.kind === 'path') return target.path;
  if (target.kind === 'home') return `/${locale}${ssoEnabled ? '' : '/account'}`;
  // Without single sign-on (staging) every page is on this host: the app's own route.
  if (!ssoEnabled) return `/${locale}/${target.app}`;
  // The app's sign-in, which the account's session passes through at once (single sign-on).
  const appLocale = target.app === 'cruising' ? locale : siteLocale(locale);
  return webappUrl(target.app, appLocale, '/login');
}

/** An app's entry found the account incomplete: send the person to complete it, then back. */
export function redirectToCompletion(locale: string, app: Webapp): never {
  redirect(accountUrl(locale, `/complete?app=${app}`));
}

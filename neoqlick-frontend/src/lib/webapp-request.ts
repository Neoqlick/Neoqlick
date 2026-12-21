import 'server-only';
import { headers } from 'next/headers';
import type { Role } from '@/lib/api/types';
import { ACCOUNT, isAccountHost, isAdminHost } from '@/lib/account-host';
import { publicPath, webappForHost, type Webapp } from '@/lib/webapps';

/**
 * The web app whose host this request came to (videochat.neoqlick.com → videochat), or null. Null on
 * the app host too, which is no app's own: addresses keep the app's folder there, and what a page or
 * an action is of comes from its route folder.
 */
export async function requestWebapp(): Promise<Webapp | null> {
  return webappForHost((await headers()).get('host'));
}

/**
 * Where to land after signing in or up: the host's own home (`/{locale}`): an app's home, the
 * account host's overview or the admin panel's. The portal has no session.
 */
export async function homeAfterSignIn(_locale: string, _role: Role): Promise<string> {
  return `/${_locale}`;
}

/** Whether this request came to the admin host (admin.neoqlick.com). */
export async function onAdminHost(): Promise<boolean> {
  return isAdminHost((await headers()).get('host'));
}

/** Whether this request came to the account host (account.neoqlick.com). */
export async function onAccountHost(): Promise<boolean> {
  return isAccountHost((await headers()).get('host'));
}

/**
 * A route path (`/{locale}/videochat/room`) as the short address on this app's host (`/{locale}/room`),
 * for redirects: a Server Action's redirect doesn't pass through the proxy's redirect of old addresses.
 */
export async function appPath(path: string, locale: string): Promise<string> {
  if (await onAdminHost()) {
    const rest = path.slice(locale.length + 7);
    if (path.startsWith(`/${locale}/admin`) && (rest === '' || rest.startsWith('/'))) {
      return `/${locale}${rest}`;
    }
  }
  if ((await onAccountHost()) && path.startsWith(`/${locale}/${ACCOUNT}`)) {
    const rest = path.slice(locale.length + ACCOUNT.length + 2);
    if (rest === '' || rest.startsWith('/') || rest.startsWith('?')) return `/${locale}${rest}`;
  }
  const app = await requestWebapp();
  if (!app || !path.startsWith(`/${locale}/`)) return path;
  return `/${locale}${publicPath(app, path.slice(locale.length + 1))}`;
}

/** A `next` path to land on after signing in, as the short address on an app's host. */
export async function shortNext(next: string | null, locale: string): Promise<string | null> {
  return next ? appPath(next, locale) : null;
}

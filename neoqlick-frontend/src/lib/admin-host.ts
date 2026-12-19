/**
 * The admin host, admin.neoqlick.com: Neoqlick's moderation panel (reports, takedowns, sanctions,
 * appeals, adult verifications, suspensions, users). Only administrators enter. It has its own
 * sign-in page (no single sign-on: the panel's session is the host's own), and everything else on
 * it is the route `/{locale}/admin/…` (`/es/users` is `/es/admin/users`). Pure functions: the
 * proxy uses them, so no `server-only` and no env module here.
 */
import { ACCOUNT, accountHostFor } from './account-host';
import { ADMIN_LABEL } from './hosts';
import { localeOf } from './locales';
import type { WebappRoute } from './webapps';

/** The route folder of the panel's pages (`app/[locale]/admin`). */
export const ADMIN = ADMIN_LABEL;

/** Pages the admin host serves as they are: signing in (and the second step). */
export const ADMIN_HOST_PAGES = ['login'];

/**
 * Pages of the account host: recovering a password and creating an account are not done on the
 * admin host, they go to the account host.
 */
export const ADMIN_TO_ACCOUNT_PAGES = [
  'register',
  'forgot-password',
  'reset-password',
  'confirm-email',
];

/**
 * Where a request goes on the admin host:
 * - the sign-in pages are served as they are;
 * - account recovery goes to the account host;
 * - the old addresses with the folder's name (`/{locale}/admin/…`) go to the short ones;
 * - everything else is the panel's route: `/{locale}/users` is `/{locale}/admin/users`.
 */
export function routeAdmin(
  pathname: string,
  host: string,
  protocol: string,
  redirectOld = true,
): WebappRoute {
  const prefix = localeOf(pathname);
  if (!prefix) return { action: 'pass' };
  const { locale, section } = prefix;
  const rest = pathname.slice(locale.length + 1);
  if (ADMIN_HOST_PAGES.includes(section)) return { action: 'pass' };
  if (ADMIN_TO_ACCOUNT_PAGES.includes(section)) {
    // Temporary: it holds only while the account host does single sign-on (a stack without it
    // serves these pages itself), so a search engine must not carry the old address over.
    return {
      action: 'redirect',
      to: `${protocol}//${accountHostFor(host)}/${locale}${rest}`,
      temporary: true,
    };
  }
  if (section === ADMIN) {
    if (!redirectOld) return { action: 'pass' };
    return { action: 'redirect', to: `/${locale}${rest.slice(ADMIN.length + 1)}` };
  }
  if (section === ACCOUNT) return { action: 'pass' };
  return { action: 'rewrite', to: `/${locale}/${ADMIN}${rest === '/' ? '' : rest}` };
}

import 'server-only';
import { env } from '@/lib/env';
import { accountHref } from './account-host';
import { SHELL_LABEL } from './hosts';

/** The portal's origin (`https://neoqlick.com`). */
export function portalOrigin(): string {
  return env.SITE_URL;
}

/** A page of the portal, absolute (`/terms` → `https://neoqlick.com/es/terms`). */
export function portalUrl(locale: string, path = ''): string {
  return `${portalOrigin()}/${locale}${path}`;
}

/** A page of the account host, absolute: `account.neoqlick.com`. */
export function neoqlickAccountUrl(locale: string, path = ''): string {
  if (env.ACCOUNT_URL) return `${env.ACCOUNT_URL}/${locale}${path}`;
  const url = new URL(env.SITE_URL);
  return accountHref(locale, path, { host: url.host, protocol: url.protocol }, true);
}

/** A page of the app host (`app.neoqlick.com`), absolute; its home is Discover. */
export function shellUrl(locale: string, path = ''): string {
  const url = new URL(env.SITE_URL);
  return `${url.protocol}//${SHELL_LABEL}.${url.host.replace(/^www\./, '')}/${locale}${path}`;
}

/** A page of the admin host (`admin.neoqlick.com`), absolute. */
export function adminUrl(locale: string, path = ''): string {
  const url = new URL(env.SITE_URL);
  return `${url.protocol}//admin.${url.host.replace(/^www\./, '')}/${locale}${path}`;
}

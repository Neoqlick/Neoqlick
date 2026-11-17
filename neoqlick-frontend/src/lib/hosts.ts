/**
 * The host table: which kind of host a request came to. The portal is the main host from
 * `SITE_URL` (`https://neoqlick.com`, or `http://neoqlick.localhost:3000` in development); the
 * account host, the admin host and each app's host are its subdomains `account.`, `admin.`,
 * `cruising.`, `swipe.` and `videochat.`. Pure functions over the host (and, by default,
 * `process.env.SITE_URL`), so the proxy, the server and the tests share them: no `server-only` and
 * no env module here.
 */

/** The apps of Neoqlick, each on its own subdomain. */
export const NEOQLICK_APPS = ['cruising', 'swipe', 'videochat'] as const;

/**
 * - `portal`: the main host (and anything that is not a subdomain of it: an IP address, `localhost`);
 * - `account`, `admin`: the account and the moderation hosts;
 * - `app`: one of the apps' hosts;
 * - `site`: any other subdomain, which the proxy answers with 404.
 */
export type HostKind = 'site' | 'app' | 'account' | 'admin' | 'portal';

/** The first label of the account host and of the admin host, and of nothing else. */
export const ACCOUNT_LABEL = 'account';
export const ADMIN_LABEL = 'admin';

const DEFAULT_SITE_URL = 'https://neoqlick.com';

/** `https://neoqlick.com` → `neoqlick.com`; `http://neoqlick.localhost:3000` keeps its port. */
export function hostOfUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url).host.toLowerCase().replace(/^www\./, '') || null;
  } catch {
    return null;
  }
}

/** The main host from `SITE_URL`. */
export function mainHost(url: string | null | undefined = process.env.SITE_URL): string {
  return hostOfUrl(url) ?? hostOfUrl(DEFAULT_SITE_URL)!;
}

/** A host without its default port, lower-cased. */
function normalize(host: string): string {
  return host
    .trim()
    .toLowerCase()
    .replace(/:(443|80)$/, '');
}

/** Classifies a host (see `HostKind`). */
export function classifyHost(
  host: string | null | undefined,
  main: string = mainHost(),
): { kind: HostKind } {
  if (!host) return { kind: 'portal' };
  const name = normalize(host);
  if (name === main || name === `www.${main}` || !name.endsWith(`.${main}`)) {
    return { kind: 'portal' };
  }
  const first = name.split('.')[0] ?? '';
  if (first === ACCOUNT_LABEL) return { kind: 'account' };
  if (first === ADMIN_LABEL) return { kind: 'admin' };
  if ((NEOQLICK_APPS as readonly string[]).includes(first)) return { kind: 'app' };
  return { kind: 'site' };
}

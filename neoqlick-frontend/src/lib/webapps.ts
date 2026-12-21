/**
 * Neoqlick's three apps, each on its subdomain (cruising.neoqlick.com, …) and served by this same
 * Next.js app under /{locale}/<app>. On its host an app's addresses don't repeat
 * its name: videochat.neoqlick.com/es/room is the route /es/videochat/room. Pure functions: the
 * proxy and the links use them, so no `server-only` and no env module here.
 *
 * Adding an app: its name in `hosts.ts`, and its pages under `app/[locale]/<name>/`.
 */
import { routing } from '@/i18n/routing';
import { NEOQLICK_APPS } from './hosts';
import { isCruisingOnlyLocale, localeOf } from './locales';

export { NEOQLICK_APPS };

export const WEBAPPS = NEOQLICK_APPS;
export type Webapp = (typeof WEBAPPS)[number];

/** The apps the "Apps" menu lists inside `current`: the other two. */
export function switcherApps(current: Webapp): { app: Webapp }[] {
  return WEBAPPS.filter((app) => app !== current).map((app) => ({ app }));
}

/** What the app switcher lists for a signed-in person: the apps entered, then the rest. */
export type SwitcherSplit = { entered: Webapp[]; explore: Webapp[] };

/**
 * Splits the three apps by the parts of the platform the person uses (`GET /auth/apps`): the
 * entered ones first, then the others to explore, each in the apps' own order. Anything that is
 * not one of the three apps (the admin panel, retired parts) is left out. `null` (no session, or
 * the list could not be read) is `null` again: the caller shows the plain list, which names no
 * app as the person's.
 */
export function splitApps(
  items: readonly { app: string }[] | null | undefined,
): SwitcherSplit | null {
  if (!items) return null;
  const used = new Set(items.map((item) => item.app));
  return {
    entered: WEBAPPS.filter((app) => used.has(app)),
    explore: WEBAPPS.filter((app) => !used.has(app)),
  };
}

/**
 * Pages of the main site a web app's host also serves: single sign-on's callback (`auth`) and, while single sign-on is off (staging), signing in and creating the account.
 */
export const SHARED_PAGES = ['login', 'register', 'forgot-password', 'reset-password', 'auth'];

/**
 * The main site's other sections (`app/[locale]/…`): on an app's host they go to the main host
 * instead of being read as the app's addresses. Kept in sync with the folders by a test; the
 * API's Citas reserves them as page links.
 */
export const SITE_SECTIONS = [
  'account',
  'admin',
  'confirm-email',
  'legal',
  'privacy',
  'safety-contact',
  'terms',
];

/**
 * Whether the page `section` of the main host is only in English and Spanish, so a visitor in French,
 * German, Italian or Portuguese is sent to the English one: the admin panel (the portal, the
 * account site and the three apps speak all six).
 */
export function inEnglishOnly(section: string, locale: string): boolean {
  if (!isCruisingOnlyLocale(locale)) return false;
  return section === 'admin';
}

/** The web app whose subdomain `host` is (`videochat.neoqlick.com:443` → videochat), or null. */
export function webappForHost(host: string | null | undefined): Webapp | null {
  if (!host) return null;
  const first = host.split(':')[0]?.split('.')[0]?.toLowerCase();
  return WEBAPPS.find((app) => app === first) ?? null;
}

/** The host of a web app next to the main site's host: neoqlick.com → videochat.neoqlick.com. */
export function webappHost(app: Webapp, mainHost: string): string {
  return `${app}.${mainHost.replace(/^www\./, '')}`;
}

/** `127.0.0.1:3000`, `[::1]:3000`: hosts that can't have a subdomain. */
function isIpHost(host: string): boolean {
  const name = host.startsWith('[') ? host : (host.split(':')[0] ?? '');
  return name.startsWith('[') || /^\d{1,3}(\.\d{1,3}){3}$/.test(name);
}

export type WebappRoute =
  /** Leave it to the normal routing. */
  | { action: 'pass' }
  /** Serve this route (a path) while the browser keeps its address. */
  | { action: 'rewrite'; to: string }
  /**
   * Send the browser elsewhere: a path on this host, or a full URL. Permanent (308) unless
   * `temporary`: a move that depends on how the stack is set up, not on the address alone.
   */
  | { action: 'redirect'; to: string; temporary?: true }
  /** Nothing is served at this address of this host. */
  | { action: 'notFound' };

/**
 * Where a request goes, for web apps:
 * - on an app's host: `/{locale}/…` is the app's route `/{locale}/<app>/…` (rewritten), the shared
 *   pages are served as they are, the site's other sections go to the main host, and the old
 *   addresses with the app's name (`/{locale}/<app>/…`) are sent to the short ones. `redirectOld` is false for requests that aren't navigations
 *   (images, form posts): those are served without a round trip;
 * - on the main host: the app's pages are sent to its host, without the app's name.
 * Paths without a locale are left to next-intl, which adds it first.
 */
export function routeWebapp(
  pathname: string,
  host: string,
  protocol: string,
  redirectOld = true,
): WebappRoute {
  const prefix = localeOf(pathname);
  if (!prefix) return { action: 'pass' };
  const { locale, section } = prefix;
  const rest = pathname.slice(locale.length + 1); // '', '/', '/room', '/videochat/room'…
  const app = webappForHost(host);

  if (app) {
    if (SHARED_PAGES.includes(section)) return { action: 'pass' };
    if (section === app) {
      if (!redirectOld) return { action: 'pass' };
      return { action: 'redirect', to: `/${locale}${publicPath(app, rest)}` };
    }
    if (SITE_SECTIONS.includes(section) || WEBAPPS.some((name) => name === section)) {
      const mainHost = host.slice(app.length + 1);
      const path = inEnglishOnly(section, locale) ? `/${routing.defaultLocale}${rest}` : pathname;
      return { action: 'redirect', to: `${protocol}//${mainHost}${path}` };
    }
    return { action: 'rewrite', to: `/${locale}/${app}${rest === '/' ? '' : rest}` };
  }

  const target = WEBAPPS.find((name) => name === section);
  // An IP address has no subdomains: Next.js's own requests to itself (127.0.0.1) are served.
  if (!target || isIpHost(host)) return { action: 'pass' };
  const to = `/${locale}${publicPath(target, rest)}`;
  return { action: 'redirect', to: `${protocol}//${webappHost(target, host)}${to}` };
}

/**
 * The address on an app's host of one of its routes, without the locale: `/videochat/room` →
 * `/room`, `/videochat` → `''` (the app's home). Other paths are left as they are.
 */
export function publicPath(app: string, path: string): string {
  if (path === `/${app}`) return '';
  if (path.startsWith(`/${app}/`) || path.startsWith(`/${app}?`) || path.startsWith(`/${app}#`)) {
    return path.slice(app.length + 1);
  }
  return path;
}

/** A link inside an app, as written in the code (`/videochat/room`), for its host: `/room`. */
export function appHref(app: string, href: string): string {
  const short = publicPath(app, href);
  return short === '' || short.startsWith('?') || short.startsWith('#') ? `/${short}` : short;
}

/** The portal's route folder (`app/[locale]/neoqlick`). */
export const PORTAL = 'neoqlick';

/** Pages of the main routes that the portal host serves as they are: Cruising's safety contact. */
export const PORTAL_SHARED_PAGES = ['safety-contact'];

/**
 * Where a request goes on the portal host (`neoqlick.com`): the apps' addresses go to their hosts
 * (without the app's name), the shared pages are served as they are, the old addresses with the
 * folder's name go to the short ones (on navigations), and everything else is the portal's route
 * `/{locale}/neoqlick/...` (its own 404 for what doesn't exist).
 */
export function routePortal(
  pathname: string,
  host: string,
  protocol: string,
  redirectOld = true,
): WebappRoute {
  const prefix = localeOf(pathname);
  if (!prefix) return { action: 'pass' };
  const { locale, section } = prefix;
  const rest = pathname.slice(locale.length + 1);
  if (PORTAL_SHARED_PAGES.includes(section)) return { action: 'pass' };
  if (section === PORTAL) {
    if (!redirectOld) return { action: 'pass' };
    return { action: 'redirect', to: `/${locale}${rest.slice(PORTAL.length + 1)}` };
  }
  const target = WEBAPPS.find((name) => name === section);
  if (target && !isIpHost(host)) {
    const to = `/${locale}${publicPath(target, rest)}`;
    return { action: 'redirect', to: `${protocol}//${webappHost(target, host)}${to}` };
  }
  return { action: 'rewrite', to: `/${locale}/${PORTAL}${rest === '/' ? '' : rest}` };
}

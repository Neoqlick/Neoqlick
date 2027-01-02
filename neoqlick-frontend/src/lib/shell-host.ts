/**
 * The app host, app.neoqlick.com: the signed-in screens of the three apps on one host. Its
 * addresses keep the app's folder (`/es/swipe/deck` is the route `/es/swipe/deck`), because the
 * three apps repeat names (`/me`, `/rules`, `/notifications`), so a link written as the app's route
 * is already the address here. Pure functions: the proxy uses them, so no `server-only` and no env
 * module here.
 */
import { ACCOUNT, accountHostFor, mainHostOf } from './account-host';
import { SOCKET_APPS, appSocketPath } from './app-socket';
import { ADMIN_LABEL } from './hosts';
import { localeOf } from './locales';
import { SHARED_PAGES, SITE_SECTIONS, WEBAPPS, type Webapp, type WebappRoute } from './webapps';

/** What the app host opens with: Discover. */
export const SHELL_HOME = '/swipe/deck';

/** The pages of the app host that are no app's: Chats and Create (`app/[locale]/(shell)`). */
export const SHELL_PAGES: readonly string[] = ['chats', 'create'];

const SOCKET_PATHS = SOCKET_APPS.map((app) => appSocketPath(app, false));

/** The app whose folder an address of the app host is in (`/es/swipe/deck` → swipe), or null. */
export function shellApp(pathname: string): Webapp | null {
  const section = localeOf(pathname)?.section;
  return WEBAPPS.find((app) => app === section) ?? null;
}

/**
 * The first folder, under an app's, of its route handlers: what a page asks for (its data, its
 * images), not a page. They answer for themselves when nobody is signed in, as on the app's own
 * host. A test reads the route folders and fails when one is missing here.
 */
export const HANDLER_SEGMENTS: Readonly<Record<Webapp, readonly string[]>> = {
  cruising: ['api', 'media', 'og', 'verification-photo'],
  swipe: [
    'api',
    'archive-file',
    'flash-file',
    'highlight-cover',
    'highlight-file',
    'img',
    'og',
    'place-tile',
    'recording',
  ],
  videochat: ['api', 'og', 'verification-photo'],
};

/**
 * The page folders that only one of the three apps has, by app: a short address in one of them
 * (`/es/matches`) says which app it is of. A folder two apps share (`me`, `rules`, `notifications`…)
 * is in none, and neither is `create`, a page of this host. A test reads the route folders.
 */
export const OWN_SEGMENTS: Readonly<Record<Webapp, readonly string[]>> = {
  cruising: [
    'favorites',
    'health',
    'map',
    'meetups',
    'members',
    'messages',
    'my-spots',
    'new',
    'places',
    'rooms',
    'spots',
    'trips',
  ],
  swipe: [
    'archive',
    'deck',
    'flash',
    'highlight',
    'live',
    'matches',
    'my-flashes',
    'notices',
    'now',
    'people',
    'photos',
    'place',
    'recordings',
  ],
  videochat: [
    'contacts',
    'gay-video-chat',
    'random-video-chat',
    'room',
    'safe-video-chat',
    'settings',
  ],
};

/**
 * Whether an address of the app host is a page of an app or one of its own. Every one of them asks to sign in, also
 * those that are public on the app's own host (the map, the rules).
 */
export function isShellPage(pathname: string): boolean {
  const app = shellApp(pathname);
  const segment = pathname.split('/')[3] ?? '';
  if (!app) return SHELL_PAGES.includes(localeOf(pathname)?.section ?? '') && segment !== 'api';
  return !HANDLER_SEGMENTS[app].includes(segment);
}

/**
 * Where a request goes on the app host:
 * - the apps' addresses, Chats, Create and the shared sign-in pages are served as they are;
 * - the home is Discover (temporary: what the host opens with may change);
 * - the account's pages go to the account host, the portal's sections to the portal, and the
 *   moderation panel is not here;
 * - a short address that only one app has (`/es/matches`) goes to that app's folder, temporarily:
 *   a push stored by an API older than this host opens those;
 * - anything else is left to the routes: a 404. An address two apps share (`/es/me`) or a username
 *   alone does not say which app it is of, so neither exists here.
 * Paths without a locale are left to next-intl, which adds it first.
 */
export function routeShell(
  pathname: string,
  host: string,
  protocol: string,
  navigation = true,
): WebappRoute {
  // Nginx sends these to the API before they get here (`appSocketPath`): never a page.
  if (SOCKET_PATHS.includes(pathname)) return { action: 'notFound' };
  const prefix = localeOf(pathname);
  if (!prefix) return { action: 'pass' };
  const { locale, section } = prefix;
  const rest = pathname.slice(locale.length + 1);
  if (rest === '' || rest === '/') {
    return { action: 'redirect', to: `/${locale}${SHELL_HOME}`, temporary: true };
  }
  if (shellApp(pathname) || SHARED_PAGES.includes(section)) return { action: 'pass' };
  if (section === ADMIN_LABEL) return { action: 'notFound' };
  if (section === ACCOUNT || section === 'confirm-email') {
    const path = section === ACCOUNT ? rest.slice(ACCOUNT.length + 1) : rest;
    return {
      action: 'redirect',
      to: `${protocol}//${accountHostFor(host)}/${locale}${path}`,
      temporary: true,
    };
  }
  if (SITE_SECTIONS.includes(section)) {
    return { action: 'redirect', to: `${protocol}//${mainHostOf(host)}${pathname}` };
  }
  const owner = WEBAPPS.find((app) => OWN_SEGMENTS[app].includes(section));
  if (owner && navigation) {
    return { action: 'redirect', to: `/${locale}/${owner}${rest}`, temporary: true };
  }
  return { action: 'pass' };
}

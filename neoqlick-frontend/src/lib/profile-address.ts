/**
 * A member's profile address: `<app host>/<username>`, with no language in the
 * address. Pure functions (no `server-only`, no env): the proxy, the links and the tests share them.
 *
 * Adding an app's profile: one entry in `PROFILE_ROUTES`, and its page folder under
 * `app/[locale]/<app>/<route>/[nickname]`.
 */
import { localeOf } from './locales';

/** The apps that have a profile address, and the route (under `/{locale}/<app>/`) that shows it. */
export const PROFILE_ROUTES: Readonly<Record<string, string | undefined>> = {
  cruising: 'members',
  swipe: 'people',
};

/** The names a profile address can have: Cruising's pattern, in either case (it is lower-cased). */
export const PROFILE_NAME = /^[A-Za-z0-9_]{3,20}$/;

/**
 * The addresses a page of a host already has at its root, which no profile can take: a page always
 * wins. A test reads the route folders and `public/` and fails when one is missing here, and the
 * API's `RESERVED_USERNAMES` must refuse each (so no new username equals one).
 */
export const PAGE_ADDRESSES: readonly string[] = [
  // Cruising's pages.
  'api',
  'favorites',
  'health',
  'map',
  'me',
  'media',
  'meetups',
  'members',
  'messages',
  'new',
  'notifications',
  'og',
  'places',
  'rooms',
  'rules',
  'spots',
  'takedown',
  'trips',
  // The sign-in pages every host shares, and the main site's sections.
  'account',
  'admin',
  'auth',
  'legal',
  'login',
  'privacy',
  'register',
  'terms',
  // The app host's own pages.
  'chats',
  // The pages of the other apps' hosts (their profiles come later), planned ones included.
  'contacts',
  'archive',
  'create',
  'deck',
  'flash',
  'highlight',
  'img',
  'matches',
  'notices',
  'live',
  'lives',
  'now',
  'people',
  'photos',
  'place',
  'recording',
  'recordings',
  'room',
  'settings',
  // The apps and the portal, and what the app itself serves.
  'app',
  'avatar',
  'cruising',
  'locales',
  'manifest',
  'neoqlick',
  'robots',
  'sitemap',
  'swipe',
  'videochat',
  '_next',
  '_vercel',
  // The languages.
  'en',
  'es',
  'fr',
  'de',
  'it',
  'pt',
  // Folders of `public/`.
  'email',
];

const PAGES = new Set(PAGE_ADDRESSES);

/** Whether `name` is the address of a page of the host (in any case). */
export function isPageAddress(name: string): boolean {
  return PAGES.has(name.toLowerCase());
}

/** The name a segment is a profile address for (lower-cased), or null: not a name, or a page. */
export function profileName(segment: string): string | null {
  if (!PROFILE_NAME.test(segment) || isPageAddress(segment)) return null;
  return segment.toLowerCase();
}

export type ProfileRoute =
  /** Not a profile address: the host's other rules apply. */
  | { action: 'pass' }
  /**
   * A permanent redirect to the one address (a path of this host). `locale` is the language of
   * an old address, which a document navigation keeps (cookie), as the language switch does.
   */
  | { action: 'redirect'; to: string; locale?: string }
  /** `/{locale}/<name>`, what the language switcher writes: remember the language, go to `to`. */
  | { action: 'language'; locale: string; to: string }
  /** Serve the profile route of `app`, in the language the request chooses. */
  | { action: 'profile'; app: string; route: string; name: string };

/**
 * What a request to an app's host means for profiles. `navigation` is false for requests that
 * aren't a person opening an address (images, form posts, the router's own fetches of itself):
 * those are served without a round trip.
 *
 * - `/ana_88` is the profile (upper case and a trailing slash go to `/ana_88`);
 * - `/{locale}/members/ana_88` and `/{locale}/cruising/members/ana_88` go to `/ana_88`, and
 *   `/{locale}/ana_88` too (after setting the language);
 * - a name that is a page address is never a profile address: it is the page, and an account that
 *   has such a name keeps its profile at the old address.
 */
export function routeProfile(
  app: string | null,
  pathname: string,
  navigation: boolean,
): ProfileRoute {
  const route = app ? PROFILE_ROUTES[app] : undefined;
  if (!app || !route) return { action: 'pass' };

  const prefix = localeOf(pathname);
  if (!prefix) {
    const match = /^\/([^/]+)(\/?)$/.exec(pathname);
    const name = match?.[1] ? profileName(match[1]) : null;
    if (!match || !name) return { action: 'pass' };
    if (navigation && (match[1] !== name || match[2]))
      return { action: 'redirect', to: `/${name}` };
    return { action: 'profile', app, route, name };
  }

  if (!navigation) return { action: 'pass' };
  const { locale } = prefix;
  const rest = pathname.slice(locale.length + 1).replace(/\/$/, '');
  const old = new RegExp(`^(?:/${app})?/${route}/([^/]+)$`).exec(rest);
  const oldName = old?.[1] ? profileName(old[1]) : null;
  if (oldName) return { action: 'redirect', to: `/${oldName}`, locale };
  const named = /^\/([^/]+)$/.exec(rest);
  const name = named?.[1] ? profileName(named[1]) : null;
  if (name) return { action: 'language', locale, to: `/${name}` };
  return { action: 'pass' };
}

/**
 * A link to a member's profile, as written in the code: the short address (`/ana_88`, for a plain
 * `<a>`: it has no language) or, for a name that equals a page address, the app's own route
 * (`/cruising/members/map`, for the language-aware `Link`). `short` says which one it is. Only an
 * app's own host has short addresses: on the app host (`ownHost` false) it is always the route.
 */
export function profileHref(
  app: string,
  nickname: string,
  ownHost = true,
): { href: string; short: boolean } {
  const name = profileName(nickname);
  const route = PROFILE_ROUTES[app];
  if (name && route && ownHost) return { href: `/${name}`, short: true };
  return { href: `/${app}/${route ?? 'members'}/${name ?? nickname}`, short: false };
}

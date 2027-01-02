/**
 * The private pages each host keeps out of search, as robots.txt rules anchored to the first
 * segment after the language. A rule is a prefix match and `*` also matches `/`, so a rule with a star for the language, then `me`, would
 * block `/es/spots/men-to-men-mtm` and a future city such as `mexico`: each rule here names one
 * language and one segment, and `/es/me` is written `/es/me$`, `/es/me/` and `/es/me?` so it never
 * catches `/es/meetups`.
 */
import { routing } from '@/i18n/routing';
import { appLocales } from '@/lib/locales';
import { VIDEOCHAT_PAGE_PATHS } from '@/lib/videochat-pages';
import type { Webapp } from '@/lib/webapps';

/** Pages behind the account on every app host (the portal lists only login and register). */
export const ACCOUNT_SEGMENTS = [
  'admin',
  'login',
  'register',
  'forgot-password',
  'reset-password',
  // Sign-in callbacks (`authorize`, `callback`, `failed`) served on every app host.
  'auth',
] as const;

/**
 * Account-only folders of each app under `app/[locale]/<app>`, plus the old addresses that carry
 * the app's name (`/es/cruising/…`) and the routes that are for the page, not for crawlers.
 */
export const APP_PRIVATE_SEGMENTS: Record<Webapp, readonly string[]> = {
  videochat: [
    'room',
    'contacts',
    'me',
    'settings',
    'notifications',
    'verification-photo',
    'api',
    'videochat',
  ],
  swipe: [
    'deck',
    'photos',
    'me',
    'matches',
    'img',
    'swipe',
    // Flash, Now and Live: the viewer, its image route and the account-only pages.
    'flash',
    'flash-file',
    // Destacados of Flashes and the archive: the viewers, the archive screen and their image routes.
    'highlight',
    'highlight-file',
    'highlight-cover',
    'archive',
    'archive-file',
    // A place's page and its map tiles, from a Flash the person opened.
    'place',
    'place-tile',
    'create',
    'my-flashes',
    'now',
    'live',
    // The host's recorded Lives: their pages and the file's route.
    'recordings',
    'recording',
    'notices',
    'people',
    'notifications',
    'api',
  ],
  cruising: [
    'new',
    'my-spots',
    'me',
    'members',
    'messages',
    'meetups',
    'trips',
    'rooms',
    'favorites',
    'notifications',
    'verification-photo',
    // The map's data route is for the page, not for crawlers.
    'api',
    'media',
    'cruising',
  ],
};

/** The folders of each app that are public pages (or images for sharing), never disallowed. */
export const APP_PUBLIC_SEGMENTS: Record<Webapp, readonly string[]> = {
  // The folders of the supporting pages are their paths without the slash.
  videochat: ['rules', 'og', ...VIDEOCHAT_PAGE_PATHS.map((path) => path.slice(1))],
  swipe: ['rules', 'takedown', 'terms-of-use', 'privacy-policy', 'og'],
  cruising: [
    'map',
    'places',
    'spots',
    'health',
    'rules',
    'takedown',
    'terms-of-use',
    'privacy-policy',
    'og',
  ],
};

/** The three rules that cover a segment in a language without touching a longer sibling. */
function anchored(locale: string, segment: string): string[] {
  return [`/${locale}/${segment}$`, `/${locale}/${segment}/`, `/${locale}/${segment}?`];
}

/** Disallow rules of an app's host (`null`: the portal), in every language the host speaks. */
export function robotsDisallow(app: Webapp | null): string[] {
  const locales = app ? appLocales(app) : routing.locales;
  const segments = app
    ? [...ACCOUNT_SEGMENTS, ...APP_PRIVATE_SEGMENTS[app]]
    : (['login', 'register'] as const);
  return locales.flatMap((locale) => segments.flatMap((segment) => anchored(locale, segment)));
}

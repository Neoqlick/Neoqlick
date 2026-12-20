import { VIDEOCHAT_PAGE_PATHS } from './videochat-pages';
import type { Webapp } from './webapps';

/**
 * Where Google's `rating: adult` label goes. Google hides every labelled page from SafeSearch
 * users and from rich results, and asks for the label only on pages with sexually explicit
 * content. Each app's layout labels all its pages (a signed-in page may show members' media); the
 * public pages that show no member's media or text take it off here, by their path on the app's
 * host (no language). A `*` is one path segment. The portal and the account
 * host carry no label at all. "SEO and installable apps" of the architecture has
 * the same list and says why each page is where it is.
 */
export const UNLABELLED_PAGES: Record<Webapp, readonly string[]> = {
  // The home is a landing page; the health pages (the list and a city's), the rules and the legal
  // texts are written by the team. The places (the list, a country, a city) show names, counts and
  // ratings of venues and no member's media or words. The map and a spot (members' descriptions,
  // tips and reviews) keep the label.
  cruising: [
    '',
    '/health',
    '/health/*/*',
    '/places',
    '/places/*',
    '/places/*/*',
    '/rules',
    '/takedown',
    '/terms-of-use',
    '/privacy-policy',
  ],
  // The landing, the rules and the supporting pages are plain text; the room is live video
  // between adults.
  videochat: ['', '/rules', ...VIDEOCHAT_PAGE_PATHS],
  // Swipe is made of intimate photos: every page keeps the label.
  swipe: [],
};

/** Whether the page at `path` of a web app (`''` is its home) carries `rating: adult`. */
export function hasAdultLabel(app: Webapp, path: string): boolean {
  return !UNLABELLED_PAGES[app].some((pattern) => matchesPage(pattern, path));
}

/** Whether `path` is the page `pattern` names: `*` stands for one whole segment. */
export function matchesPage(pattern: string, path: string): boolean {
  if (!pattern.includes('*')) return pattern === path;
  const parts = pattern.split('/');
  const segments = path.split('/');
  return (
    parts.length === segments.length &&
    parts.every((part, index) => part === '*' || part === segments[index])
  );
}

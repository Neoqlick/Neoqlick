/**
 * Where Google's `rating: adult` label goes. Google hides every labelled page from SafeSearch
 * users and from rich results, and asks for the label only on pages with sexually explicit
 * content. Each app's layout labels all its pages (a signed-in page may show members' media); the
 * public pages that are not explicit take it off here, by their path on the app's host (no
 * language). The portal and the account host carry no label at all. "SEO and installable apps" of
 * the architecture has the same list.
 */
import { VIDEOCHAT_PAGE_PATHS } from './videochat-pages';
import type { Webapp } from './webapps';

export const UNLABELLED_PAGES: Record<Webapp, readonly string[]> = {
  // The home is a landing page; health centres and the rules and legal texts are not explicit.
  // The map, the places, a country, a city and a spot describe venues for sex, and members add
  // media to them: they keep the label.
  cruising: ['', '/health', '/rules', '/takedown', '/terms-of-use', '/privacy-policy'],
  // The landing, the rules and the supporting pages are plain text; the room is live video
  // between adults.
  videochat: ['', '/rules', ...VIDEOCHAT_PAGE_PATHS],
  // Swipe is made of intimate photos: every page keeps the label.
  swipe: [],
};

/** Whether the page at `path` of a web app (`''` is its home) carries `rating: adult`. */
export function hasAdultLabel(app: Webapp, path: string): boolean {
  return !UNLABELLED_PAGES[app].includes(path);
}

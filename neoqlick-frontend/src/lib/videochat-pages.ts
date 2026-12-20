/**
 * The Videochat's supporting pages: the three public text pages that answer the searches around
 * the landing ("Videochat supporting pages" of the architecture). One English slug in every
 * language, each with a hyphen so none can be a username. Pure: the pages, the sitemap, the label
 * and robots lists and the tests share it.
 */
export const VIDEOCHAT_PAGES = ['random', 'safe', 'gay'] as const;
export type VideochatPage = (typeof VIDEOCHAT_PAGES)[number];

/** The page's path on the video chat's host (no language), also its folder under the app. */
export const VIDEOCHAT_PAGE_PATH: Record<VideochatPage, string> = {
  random: '/random-video-chat',
  safe: '/safe-video-chat',
  gay: '/gay-video-chat',
};

/** The paths of the three pages, in the order the landing lists them. */
export const VIDEOCHAT_PAGE_PATHS: readonly string[] = VIDEOCHAT_PAGES.map(
  (page) => VIDEOCHAT_PAGE_PATH[page],
);

/** The page's path as a link inside the app (`/videochat/...`, the locale added by the link). */
export function videochatPageHref(page: VideochatPage): string {
  return `/videochat${VIDEOCHAT_PAGE_PATH[page]}`;
}

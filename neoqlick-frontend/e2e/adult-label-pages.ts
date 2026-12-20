/*
 * The one list of which pages carry `<meta name="rating" content="adult">` and which do not, read
 * by the unit test of `src/lib/adult-label.ts` and by the browser test of the same label. Paths are
 * on the app's host without the language; the Cruising ones use the city and the spot that the
 * browser workflow seeds before the website starts (Madrid and its three spots). A page that is
 * public and not on either list fails the unit test, so a new page has to be decided here.
 */

export type LabelApp = 'cruising' | 'videochat' | 'swipe' | 'portal';

/** Pages that are not explicit: they must carry no `rating` meta. */
export const MUST_NOT_CARRY_THE_LABEL: Record<LabelApp, string[]> = {
  portal: ['', '/terms'],
  cruising: [
    '',
    '/health',
    '/health/es/madrid',
    '/places',
    '/places/es',
    '/places/es/madrid',
    '/rules',
    '/takedown',
    '/terms-of-use',
    '/privacy-policy',
  ],
  videochat: ['', '/rules', '/random-video-chat', '/safe-video-chat', '/gay-video-chat'],
  swipe: [],
};

/** Pages that can show explicit content or members' words: they must carry `rating: adult`. */
export const MUST_CARRY_THE_LABEL: Record<LabelApp, string[]> = {
  portal: [],
  cruising: ['/map', '/spots/seed-madrid-sauna'],
  videochat: [],
  swipe: ['', '/rules', '/takedown'],
};

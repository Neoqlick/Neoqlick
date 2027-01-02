import { LOCALE_PATTERN } from '@/lib/locales';

/** Cookie holding the short-lived JWT access token (httpOnly). */
export const ACCESS_COOKIE = 'cq_at';
/** Cookie holding the rotating refresh token (httpOnly, 30 days). */
export const REFRESH_COOKIE = 'cq_rt';

export const REFRESH_TOKEN_MAX_AGE = 60 * 60 * 24 * 30;

/** Cookie holding the two-step sign-in challenge between the password and the code (httpOnly). */
export const TWO_FACTOR_COOKIE = 'cq_2fa';
/** Same lifetime as the API's challenge token. */
export const TWO_FACTOR_MAX_AGE = 5 * 60;

/**
 * Paths that need a session (each app's notifications page too): /es/admin/users, /es/videochat/room and contacts, Swipe's own pages
 * and a person's page (its landing, rules and removal form are public), Cruising's proposal, "my
 * spots", profile, members, messages, favourites, meetups and trips pages (the map, spots, places and legal pages are public) and the
 * account site's pages (not the data download, which checks the session itself). Single sign-on's
 * `auth/authorize` only refreshes one.
 */
export const PROTECTED_PATH = new RegExp(
  `^/(${LOCALE_PATTERN})/(admin|videochat\\/(?:room|contacts|me|notifications)|swipe\\/(?:deck|photos|me|matches|img|people|create|my-flashes|flash|flash-file|archive|archive-file|highlight|highlight-file|highlight-cover|place|place-tile|now|notices|notifications|recordings|recording)|cruising\\/(?:new|my-spots|me|members|messages|favorites|meetups|trips|rooms|notifications)|account(?!\\/export(?:\\/|$)))(\\/|$)`,
);

/**
 * Paths open to everyone that still show the signed-in person when there is one: the proxy
 * refreshes an expiring session there, but never sends anyone to sign in. Videochat's page is open
 * only for its bell's route handler, and Chats for the counts of the app host's bar.
 */
export const OPTIONAL_SESSION_PATH = new RegExp(
  `^/(${LOCALE_PATTERN})/(swipe|cruising|videochat\\/api\\/notifications|account|auth\\/authorize|chats\\/api)(\\/|$)`,
);

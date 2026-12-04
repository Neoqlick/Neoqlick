import type { MyFlash } from './api/swipe-social';

/** How a Flash is opened (`ONCE`: one time each) and who may open it (the deck's filters, or matches). */
export const FLASH_MODES = ['WINDOW', 'ONCE'] as const;
export type FlashMode = (typeof FLASH_MODES)[number];
export const FLASH_AUDIENCES = ['DECK', 'MATCHES'] as const;
export type FlashAudience = (typeof FLASH_AUDIENCES)[number];

/** The six reactions, one per person. */
export const REACTION_KINDS = ['HEART', 'FIRE', 'EYES', 'WOW', 'LAUGH', 'CLAP'] as const;
export type ReactionKind = (typeof REACTION_KINDS)[number];

/** What the author is told about one of their Flashes (`authorStatus`). */
export type FlashStatus = 'LIVE' | 'EXPIRED' | 'HIDDEN' | 'REMOVED' | 'HELD';

/**
 * Pure rules of the Flash pages: what a refusal of publishing says, when a
 * Flash is still live, when the page asks the server again. The page, the actions and the tests
 * share it.
 */

/** The text of one refusal of publishing (`Swipe.flash.errors.<key>`). */
export type PublishRefusal =
  | 'removedImage'
  | 'notImage'
  | 'cropTooSmall'
  | 'tooBig'
  | 'cannotPublish'
  | 'suspended'
  | 'accountIncomplete'
  | 'liveFull'
  | 'rulesChanged'
  | 'dayFull'
  | 'busy'
  | 'slowDown'
  | 'diskFull'
  | 'error';

/**
 * What the API's answer to `POST /swipe/flashes` is told to the person. Only the status, the
 * account's own code and the sentence the API sends for each limit are read: a 403 that is not the
 * suspension is the one generic text (it never says why), and a failure of the network or the API
 * (503 here) is the one generic error: Flash has no "unavailable" state.
 */
export function publishRefusal(
  status: number,
  detail: string | undefined,
  code: string | undefined,
): PublishRefusal {
  const said = detail ?? '';
  if (status === 400 && code === 'CROP_TOO_SMALL') return 'cropTooSmall';
  if (status === 400) return /removed/i.test(said) ? 'removedImage' : 'notImage';
  if (status === 413) return 'tooBig';
  if (status === 403) return /suspended/i.test(said) ? 'suspended' : 'cannotPublish';
  if (status === 409) {
    if (code === 'ACCOUNT_INCOMPLETE') return 'accountIncomplete';
    if (/accept the rules|terms/i.test(said)) return 'rulesChanged';
    return 'liveFull';
  }
  if (status === 429) {
    if (/today/i.test(said)) return 'dayFull';
    if (/busy/i.test(said)) return 'busy';
    return 'slowDown';
  }
  if (status === 507) return 'diskFull';
  return 'error';
}

/** A Flash that is live now: its status says so and its time has not come (a stale page may not). */
export function isLive(flash: Pick<MyFlash, 'status' | 'expiresAt'>, now: number): boolean {
  return flash.status === 'LIVE' && Date.parse(flash.expiresAt) > now;
}

/** What the author may do with a Flash: end it while it is live or hidden; the others are over. */
export function canDelete(status: FlashStatus): boolean {
  return status === 'LIVE' || status === 'HIDDEN';
}

/** The state a Flash is shown in: a live one past its time is shown as ended, whatever it says. */
export function shownStatus(
  flash: Pick<MyFlash, 'status' | 'expiresAt'>,
  now: number,
): FlashStatus {
  return flash.status === 'LIVE' && !isLive(flash, now) ? 'EXPIRED' : flash.status;
}

/** How often the page asks the server again while a Flash is live and the page is visible. */
export const REFRESH_EVERY_MS = 15_000;

/** The most LIVE Flashes one author may have (6.2.1.7): at it, the tray draws no + badge. */
export const MAX_LIVE_FLASHES = 3;

/** The nearest time one of the live Flashes ends, in milliseconds, or null when none is live. */
export function nextEnd(
  flashes: Pick<MyFlash, 'status' | 'expiresAt'>[],
  now: number,
): number | null {
  const ends = flashes
    .filter((flash) => isLive(flash, now))
    .map((flash) => Date.parse(flash.expiresAt));
  return ends.length > 0 ? Math.min(...ends) : null;
}

/** The id of the oldest Flash that is live now in `GET /swipe/flashes/mine`'s newest-first list. */
export function oldestLiveId(
  flashes: Pick<MyFlash, 'id' | 'status' | 'expiresAt'>[],
  now: number,
): string | null {
  return flashes.findLast((flash) => isLive(flash, now))?.id ?? null;
}

/** The longest a timer may wait (a larger delay fires at once). */
export const MAX_TIMER_MS = 2_147_483_647;

/** The activity sheet of the viewer (6.2.1.18 rule 23): 20 people a page, "See more" for the rest. */
export const SHEET_PAGE_SIZE = 20;
/** The most pages the sheet holds at once (400 people); each refresh reads them all again. */
export const SHEET_MAX_PAGES = 20;

/** A Flash shows for 24 hours (6.2.1.1): its age is the 24 hours less what is left. */
const FLASH_LIFE_MS = 24 * 60 * 60 * 1000;

/** Whole hours since one of my own Flashes was published, from the time it ends (never negative). */
export function ownAgeHours(expiresAt: string, now: number): number {
  const published = Date.parse(expiresAt) - FLASH_LIFE_MS;
  if (!Number.isFinite(published)) return 0;
  return Math.max(0, Math.floor((now - published) / (60 * 60 * 1000)));
}

/** The most people the API sends in one page of the list of a Flash. */
export const VIEWERS_PAGE_SIZE = 100;
/** The most pages of one list the page reads at once: "See more" stops at 2,000 people. */
export const VIEWERS_MAX_PAGES = 20;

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
  | 'rulesChanged'
  | 'busy'
  | 'flashBusy'
  | 'slowDown'
  | 'diskFull'
  | 'overlayInvalid'
  | 'filterInvalid'
  | 'stickersInvalid'
  | 'mentionInvalid'
  | 'placeInvalid'
  | 'textsInvalid'
  | 'altTextInvalid'
  | 'contactSharing'
  | 'error';

/** Every refusal of the API that has its own text, by `code`: the website never reads English. */
const BY_CODE: Record<string, PublishRefusal> = {
  CROP_TOO_SMALL: 'cropTooSmall',
  IMAGE_REFUSED: 'removedImage',
  IMAGE_INVALID: 'notImage',
  FILE_REQUIRED: 'notImage',
  ACCOUNT_INCOMPLETE: 'accountIncomplete',
  ACCOUNT_SUSPENDED: 'suspended',
  TERMS_NOT_ACCEPTED: 'rulesChanged',
  FLASH_SERVER_FULL: 'busy',
  FLASH_BUSY: 'flashBusy',
  OVERLAY_INVALID: 'overlayInvalid',
  FILTER_INVALID: 'filterInvalid',
  STICKERS_INVALID: 'stickersInvalid',
  MENTION_INVALID: 'mentionInvalid',
  // One line for every way a place can be refused: the person picks it again.
  PLACE_TOKEN_INVALID: 'placeInvalid',
  PLACE_CONFLICT: 'placeInvalid',
  PLACE_BOX_INVALID: 'placeInvalid',
  PLACE_TEXT_INVALID: 'placeInvalid',
  TEXTS_INVALID: 'textsInvalid',
  ALT_TEXT_INVALID: 'altTextInvalid',
  CONTACT_SHARING: 'contactSharing',
};

/**
 * What the API's answer to `POST /swipe/flashes` is told to the person. By `code` first; without a
 * code only what the status says on its own is read: 413 (ours, the API's or Nginx's), 507, a 403
 * (the one generic "not available": it never says why) and a 429 with no code (the throttle). A 503
 * with no code is the generic error: only `FLASH_BUSY` is "busy for a moment".
 */
export function publishRefusal(status: number, code: string | undefined): PublishRefusal {
  if (code && BY_CODE[code]) return BY_CODE[code];
  if (status === 413) return 'tooBig';
  if (status === 403) return 'cannotPublish';
  if (status === 429) return 'slowDown';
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

/** The activity sheet of the viewer: 20 people a page, "See more" for the rest. */
export const SHEET_PAGE_SIZE = 20;
/** The most pages the sheet holds at once (400 people); each refresh reads them all again. */
export const SHEET_MAX_PAGES = 20;

/** A Flash shows for 24 hours: its age is the 24 hours less what is left. */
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

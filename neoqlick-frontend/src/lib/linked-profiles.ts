/**
 * Linked profiles ("Also on ..."): the switches on the account host's page and the row on a
 * profile page. Pure functions (no `server-only`, no env): the page, the row, the action and the
 * tests share them.
 *
 * Nothing here joins people: the row is built from what the profile route returned (`alsoOn`),
 * which the API sends only when both of the person's switches are on and the other profile is
 * openable by the viewer.
 */
import { z } from 'zod';
import { PROFILE_NAME } from './profile-address';

/** The apps with a switch: the two with a profile page of others. Videochat has none. */
export const LINK_APPS = ['cruising', 'swipe'] as const;
export type LinkApp = (typeof LINK_APPS)[number];

/** The API's spelling of an app. */
export type ApiLinkApp = 'CRUISING' | 'SWIPE';

export const API_LINK_APP: Readonly<Record<LinkApp, ApiLinkApp>> = {
  cruising: 'CRUISING',
  swipe: 'SWIPE',
};

/**
 * The version of the sentence the switch shows beside it (`LinkedProfiles.page.<app>.consent`).
 * It is the API's current one; a changed text moves both together, and a page that was loaded
 * before sends the version of the text it showed, so the API refuses it (409 `LINKS_TEXT_CHANGED`)
 * rather than record consent to a text the person did not read.
 */
export const LINKS_TEXT_VERSION = '2026-12-18.1';

/** `GET /adult/links`. */
export type AdultLinks = {
  textVersion: string;
  apps: {
    app: ApiLinkApp;
    entered: boolean;
    enabled: boolean;
    enabledAt?: string;
    /** The link between the two profiles shows now (the same on both entries). */
    shown: boolean;
  }[];
};

/** One entry of `alsoOn` on a profile route. */
export type AlsoOnEntry = { app: ApiLinkApp; nickname: string };

/** What a form posts for one switch. */
export const linkFormSchema = z
  .object({
    app: z.enum(LINK_APPS),
    enabled: z.boolean(),
    textVersion: z.string().trim().max(40),
  })
  // Turning on needs the version of the text read; turning off needs nothing.
  .refine((form) => !form.enabled || form.textVersion !== '', { path: ['textVersion'] });

/** What a switch's line says. */
export type LinkState =
  /** No profile in the app: the switch cannot be turned on. */
  | 'notEntered'
  | 'off'
  /** On here, off in the other app: nobody sees a row yet. */
  | 'waitingOther'
  /** Both on, but a profile is not openable by a stranger (no live photo, suspended, ...). */
  | 'hidden'
  | 'shown';

export function linkState(links: AdultLinks, app: LinkApp): LinkState {
  const own = links.apps.find((entry) => entry.app === API_LINK_APP[app]);
  const other = links.apps.find((entry) => entry.app !== API_LINK_APP[app]);
  if (!own?.enabled) return own?.entered ? 'off' : 'notEntered';
  if (own.shown) return 'shown';
  return other?.enabled ? 'hidden' : 'waitingOther';
}

/** The app that is not `app`. */
export function otherLinkApp(app: LinkApp): LinkApp {
  return app === 'cruising' ? 'swipe' : 'cruising';
}

/**
 * The rows to show on the page of `page`: the other app's entries only, once each, with a name
 * that can be an address. Anything else the API might one day send is dropped.
 */
export function visibleAlsoOn(
  entries: readonly AlsoOnEntry[] | undefined,
  page: LinkApp,
): { app: LinkApp; nickname: string }[] {
  const other = otherLinkApp(page);
  const found = entries?.find(
    (entry) => entry.app === API_LINK_APP[other] && PROFILE_NAME.test(entry.nickname),
  );
  return found ? [{ app: other, nickname: found.nickname }] : [];
}

/** What the page says after a switch was posted (`?result=`): one word, never an app. */
export const LINK_RESULTS = ['saved', 'textChanged', 'notEntered', 'unavailable', 'error'] as const;
export type LinkResult = (typeof LINK_RESULTS)[number];

/** The word for an API refusal of a switch: the three 409s of a turn-on, anything else "error". */
export function linkResultFor(error: { status: number; code?: string } | null): LinkResult {
  if (error?.status === 409) {
    if (error.code === 'LINKS_TEXT_CHANGED') return 'textChanged';
    if (error.code === 'NOT_ENTERED') return 'notEntered';
    if (error.code === 'LINKS_UNAVAILABLE') return 'unavailable';
  }
  return 'error';
}

/** `?result=` of the page, when it is one of the words above. */
export function parseLinkResult(value: string | string[] | undefined): LinkResult | null {
  const first = Array.isArray(value) ? value[0] : value;
  return LINK_RESULTS.find((result) => result === first) ?? null;
}

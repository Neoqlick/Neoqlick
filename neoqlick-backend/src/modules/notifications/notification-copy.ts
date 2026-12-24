import type { AccountLocale } from '../../common/schemas/common.schemas.js';
import type { AdultApp } from '../../generated/prisma/enums.js';

/** The title of every push: the brand, never an app, a person or a place. */
export const PUSH_TITLE = 'Neoqlick';

/**
 * The one sentence of every push, in the seven languages, written by hand: the lock screen must not
 * tell a message from a call, a match or an alert. Not built from a kind, a count or a name.
 */
export const PUSH_BODY: Record<AccountLocale, string> = {
  en: 'You have something new.',
  es: 'Tienes una novedad.',
  fr: 'Tu as du nouveau.',
  de: 'Es gibt etwas Neues für dich.',
  it: 'Hai una novità.',
  pt: 'Tens uma novidade.',
  'pt-br': 'Você tem uma novidade.',
};

/**
 * The page a kind opens today, relative to its app's host. It names a page of the app and holds no
 * id, no name and no count. Until every host has the centre's page this is where a push leads.
 */
const PATHS: Record<AdultApp, Record<string, string>> = {
  CRUISING: {
    MESSAGE: '/messages',
    ALBUM_SHARED: '/messages',
    INCOMING_CALL: '/messages',
    MISSED_CALL: '/messages',
    WINK: '/notifications?view=winks',
    FAVORITE_ACTIVITY: '/favorites',
    SAFETY_ALERT: '/favorites',
    MEETUP_PLANNED: '/meetups',
    MEETUP_CANCELLED: '/meetups',
  },
  SWIPE: {
    MESSAGE: '/matches',
    MATCH: '/matches',
    LOVED: '/deck',
    LIVE_STARTED: '/live',
    LIVE_REMINDER: '/live',
    INCOMING_CALL: '/matches',
    MISSED_CALL: '/matches',
  },
  VIDEOCHAT: {
    WAITING: '/room',
    PEAK_TIME: '/room',
    INCOMING_CALL: '/contacts',
    GROUP_INVITE: '/contacts',
  },
};

/** The language a push opens its page in: all three adult apps' hosts speak all seven languages. */
export function hostLocale(_app: AdultApp, locale: AccountLocale): AccountLocale {
  return locale;
}

/**
 * A page of an app as an address of the device's own host: short on the app's own (`/es/matches`),
 * with the app's folder on the app host (`/es/swipe/matches`).
 */
export function pushPath(
  app: AdultApp,
  locale: AccountLocale,
  path: string,
  appHost = false,
): string {
  return `/${hostLocale(app, locale)}${appHost ? `/${app.toLowerCase()}` : ''}${path}`;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The page of a call of an app: the match's or the conversation's call page. */
const CALL_PAGES: Partial<Record<AdultApp, (tieId: string) => string>> = {
  SWIPE: (tieId) => `/matches/${tieId}/call`,
  CRUISING: (tieId) => `/messages/${tieId}/call`,
};

/**
 * The path a push opens: a path, never a full address, so the worker keeps its own host. A ring
 * (`INCOMING_CALL` of Swipe or Cruising) opens the call's own page, which asks whether it still
 * rings; the id is the tie's, never a name or a token. The start of a Live opens that Live, whose
 * page checks who may see it, or the list of Lives without an id.
 */
export function pushUrl(
  app: AdultApp,
  kind: string,
  locale: AccountLocale,
  data?: Record<string, unknown> | null,
  appHost = false,
): string {
  const tieId = data?.tieId;
  const callPage = kind === 'INCOMING_CALL' ? CALL_PAGES[app] : undefined;
  const liveId = kind === 'LIVE_STARTED' || kind === 'LIVE_REMINDER' ? data?.liveId : undefined;
  let path = PATHS[app][kind] ?? '/notifications';
  if (callPage && typeof tieId === 'string' && UUID.test(tieId)) path = callPage(tieId);
  if (typeof liveId === 'string' && UUID.test(liveId)) path = `/live/${liveId}`;
  return pushPath(app, locale, path, appHost);
}

export interface PushPayload {
  title: string;
  body: string;
  url: string;
  tag: string;
}

/** The payload of every kind: exactly four fields, the same words whatever the kind. */
export function pushPayload(
  entry: { id: string; app: AdultApp; kind: string; data?: unknown },
  locale: AccountLocale,
  appHost = false,
): PushPayload {
  return {
    title: PUSH_TITLE,
    body: PUSH_BODY[locale],
    url: pushUrl(
      entry.app,
      entry.kind,
      locale,
      entry.data && typeof entry.data === 'object' ? (entry.data as Record<string, unknown>) : null,
      appHost,
    ),
    tag: `nq-${entry.id}`,
  };
}

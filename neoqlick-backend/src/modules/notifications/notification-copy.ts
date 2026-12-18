import type { AccountLocale } from '../../common/schemas/common.schemas.js';
import type { AdultApp } from '../../generated/prisma/enums.js';
import { siteLocale } from '../../common/schemas/common.schemas.js';

/** The title of every push: the brand, never an app, a person or a place. */
export const PUSH_TITLE = 'Neoqlick';

/**
 * The one sentence of every push, in the six languages, written by hand: the lock screen must not
 * tell a message from a call, a match or an alert. Not built from a kind, a count or a name.
 */
export const PUSH_BODY: Record<AccountLocale, string> = {
  en: 'You have something new.',
  es: 'Tienes una novedad.',
  fr: 'Vous avez du nouveau.',
  de: 'Es gibt etwas Neues für dich.',
  it: 'Hai una novità.',
  pt: 'Tens uma novidade.',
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

/** Cruising's host speaks all six languages, the other two only English and Spanish. */
export function hostLocale(app: AdultApp, locale: AccountLocale): AccountLocale {
  return app === 'CRUISING' ? locale : siteLocale(locale);
}

/** The path a push opens: a path, never a full address, so the worker keeps its own host. */
export function pushUrl(app: AdultApp, kind: string, locale: AccountLocale): string {
  const path = PATHS[app][kind] ?? '/notifications';
  return `/${hostLocale(app, locale)}${path}`;
}

export interface PushPayload {
  title: string;
  body: string;
  url: string;
  tag: string;
}

/** The payload of every kind: exactly four fields, the same words whatever the kind. */
export function pushPayload(
  entry: { id: string; app: AdultApp; kind: string },
  locale: AccountLocale,
): PushPayload {
  return {
    title: PUSH_TITLE,
    body: PUSH_BODY[locale],
    url: pushUrl(entry.app, entry.kind, locale),
    tag: `nq-${entry.id}`,
  };
}

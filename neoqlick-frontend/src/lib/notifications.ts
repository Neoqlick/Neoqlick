import { WEBAPPS, type Webapp } from './webapps';

/**
 * The notification centre of the three apps: the shapes of the API's routes and the pure helpers
 * the bell, the pages and the account host's settings share (server and browser, no
 * `server-only`). Notifications hold ids, counts and flags and never a text: the words come from
 * the messages, built from the kind and the data.
 */

/** The API's name of each app (`AdultApp`). */
export const API_APPS = ['CRUISING', 'SWIPE', 'VIDEOCHAT'] as const;
export type ApiApp = (typeof API_APPS)[number];

const API_APP_OF: Record<Webapp, ApiApp> = {
  cruising: 'CRUISING',
  swipe: 'SWIPE',
  videochat: 'VIDEOCHAT',
};

/** The API's app of a web app. */
export function apiApp(app: Webapp): ApiApp {
  return API_APP_OF[app];
}

/** The web app of an API app. */
export function webApp(app: ApiApp): Webapp {
  return WEBAPPS.find((name) => API_APP_OF[name] === app) ?? 'cruising';
}

/** Whether a value is one of the API's app names. */
export function isApiApp(value: unknown): value is ApiApp {
  return (API_APPS as readonly unknown[]).includes(value);
}

/** One entry of the centre, as `GET /notifications` sends it. */
export type NotificationItem = {
  id: string;
  app: ApiApp;
  kind: string;
  /** Ids, counts and flags: never a text, a name or a place. */
  data: Record<string, string | number | boolean>;
  /** The other person's name in that app, only when they may be named now. */
  actor?: { name: string };
  read: boolean;
  createdAt: string;
};

export type NotificationList = { items: NotificationItem[]; nextCursor: string | null };

/** `GET /notifications/unread`. */
export type UnreadCounts = { total: number; apps: Record<ApiApp, number> };

/** What the bell's route handler answers: this app's count, the total and every app's. */
export type BellCounts = { app: number; total: number; apps: Record<ApiApp, number> };

/** The kinds of every app, as the account host's settings list them (the API's catalogue). */
export const NOTIFICATION_KINDS: Record<ApiApp, readonly string[]> = {
  CRUISING: [
    'MESSAGE',
    'WINK',
    'FAVORITE_ACTIVITY',
    'MEETUP_PLANNED',
    'MEETUP_CANCELLED',
    'ALBUM_SHARED',
    'SAFETY_ALERT',
    'VISITS',
    'SPOT_PUBLISHED',
    'SPOT_REJECTED',
    'SPOT_REMOVED',
    'MEDIA_REMOVED',
    'VERIFICATION_DECIDED',
  ],
  SWIPE: ['MESSAGE', 'MATCH', 'LOVED', 'LIVE_STARTED', 'LIVE_REMINDER'],
  VIDEOCHAT: ['WAITING', 'PEAK_TIME', 'INCOMING_CALL', 'GROUP_INVITE'],
};

/** Kinds that never push (the API refuses `push: true` for them): the day's visits. */
const NO_PUSH = new Set(['CRUISING:VISITS']);

/** Whether a kind can push at all. */
export function kindPushes(app: ApiApp, kind: string): boolean {
  return !NO_PUSH.has(`${app}:${kind}`);
}

/** Whether the website has words for a kind of an app (a newer API kind is simply not listed). */
export function isKnownKind(app: ApiApp, kind: string): boolean {
  return NOTIFICATION_KINDS[app].includes(kind);
}

/** The bell asks every minute (and on every navigation) while the page is visible. */
export const BELL_POLL_MS = 60_000;

/** The bell's label count: nothing at zero, "99+" past 99. */
export function bellCount(unread: number): string {
  if (!Number.isFinite(unread) || unread <= 0) return '';
  return unread > 99 ? '99+' : String(Math.floor(unread));
}

/**
 * The three apps' unread counts from what a route handler answered (`{ apps: { CRUISING, … } }`),
 * or null when the body is not that (a failure shows the list without counts).
 */
export function countsByApp(body: unknown): Record<Webapp, number> | null {
  const apps = (body as { apps?: Record<string, unknown> } | null)?.apps;
  if (!apps || typeof apps !== 'object') return null;
  const counts = {} as Record<Webapp, number>;
  for (const app of WEBAPPS) {
    const value = apps[apiApp(app)];
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null;
    counts[app] = value;
  }
  return counts;
}

/** The app's own notifications page, as a locale-less link inside the app. */
export function notificationsHref(app: Webapp): string {
  return `/${app}/notifications`;
}

/**
 * Where the bell asks for the counts: the route handler of the app's own folder, which the
 * app's host answers as `/{locale}/api/notifications` (never a root `/api` path, which the proxy
 * does not cover) and the main host as `/{locale}/<app>/api/notifications`.
 */
export function notificationsEndpoint(app: Webapp, locale: string, onHost: boolean): string {
  return onHost ? `/${locale}/api/notifications` : `/${locale}/${app}/api/notifications`;
}

/**
 * Where the switcher asks on the account host (`onHost`: the request came to `account.`; else the
 * same route under `/account`, as the account pages are without single sign-on).
 */
export function accountNotificationsEndpoint(locale: string, onHost: boolean): string {
  return onHost ? `/${locale}/api/notifications` : `/${locale}/account/api/notifications`;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Where an entry leads: a path on the entry's own app host (locale-less, as the host shows it),
 * built from the kind and the data and never stored. Anything an entry cannot name leads to the
 * app's home page for that kind.
 */
export function notificationTarget(item: Pick<NotificationItem, 'app' | 'kind' | 'data'>): string {
  const id = (key: string) => {
    const value = item.data[key];
    return typeof value === 'string' && UUID.test(value) ? value : null;
  };
  switch (item.app) {
    case 'CRUISING':
      switch (item.kind) {
        case 'MESSAGE':
        case 'ALBUM_SHARED': {
          const conversation = id('conversationId');
          return conversation ? `/messages/${conversation}` : '/messages';
        }
        case 'WINK':
          return '/notifications?view=winks';
        case 'VISITS':
          return '/notifications?view=visitors';
        case 'FAVORITE_ACTIVITY':
        case 'SAFETY_ALERT':
          return '/favorites';
        case 'MEETUP_PLANNED':
        case 'MEETUP_CANCELLED':
          return '/meetups';
        case 'SPOT_PUBLISHED':
        case 'SPOT_REJECTED':
        case 'SPOT_REMOVED':
          return '/my-spots';
        case 'MEDIA_REMOVED':
        case 'VERIFICATION_DECIDED':
          return '/me';
        default:
          return '/notifications';
      }
    case 'SWIPE':
      switch (item.kind) {
        case 'MESSAGE':
        case 'MATCH': {
          const match = id('matchId');
          return match ? `/matches/${match}` : '/matches';
        }
        case 'LOVED':
          return '/deck';
        case 'LIVE_STARTED':
        case 'LIVE_REMINDER': {
          const live = id('liveId');
          return live ? `/live/${live}` : '/live';
        }
        default:
          return '/notifications';
      }
    case 'VIDEOCHAT':
      switch (item.kind) {
        case 'WAITING':
        case 'PEAK_TIME':
          return '/room';
        case 'INCOMING_CALL':
        case 'GROUP_INVITE':
          return '/contacts';
        default:
          return '/notifications';
      }
  }
}

/** The count a folded entry carries (winks, visits), at least 1. */
export function notificationCount(item: Pick<NotificationItem, 'data'>): number {
  const count = Number(item.data.count);
  return Number.isInteger(count) && count > 0 ? count : 1;
}

/** The verification decision an entry carries. */
export function verificationOutcome(
  item: Pick<NotificationItem, 'data'>,
): 'APPROVED' | 'REJECTED' | 'WITHDRAWN' {
  const status = item.data.status;
  return status === 'APPROVED' || status === 'REJECTED' ? status : 'WITHDRAWN';
}

/** A zone name the runtime knows, or `fallback`. */
export function knownTimeZone(zone: string | null | undefined, fallback: string): string {
  if (!zone) return fallback;
  try {
    new Intl.DateTimeFormat('en', { timeZone: zone });
    return zone;
  } catch {
    return fallback;
  }
}

/**
 * "Today" or "Earlier": the heading of an entry's day, in the same zone as the times shown beside
 * it (the person's stored zone when there is one, else the site's).
 */
export function dayHeading(
  createdAt: string,
  now: Date = new Date(),
  timeZone: string = 'UTC',
): 'today' | 'earlier' {
  const at = new Date(createdAt);
  if (Number.isNaN(at.getTime())) return 'earlier';
  const day = new Intl.DateTimeFormat('en-CA', { timeZone, dateStyle: 'short' });
  return day.format(at) === day.format(now) ? 'today' : 'earlier';
}

/** The longest cursor the API accepts; a longer one is not sent. */
const CURSOR_MAX = 200;

/** The filters of an app's page, from its address. Anything else in the address is ignored. */
export type CentreFilter = { scope: 'app' | 'all'; cursor: string | null };

type Param = string | string[] | undefined;
const first = (value: Param) => (Array.isArray(value) ? value[0] : value);

/** Reads `?app=all&cursor=`: this app's entries by default, every app's with `app=all`. */
export function parseCentreFilter(search: Record<string, Param>): CentreFilter {
  const cursor = first(search.cursor);
  return {
    scope: first(search.app) === 'all' ? 'all' : 'app',
    cursor: cursor && cursor.length <= CURSOR_MAX ? cursor : null,
  };
}

/** The page's address for a filter, locale-less (`/notifications?app=all&cursor=…`). */
export function centreHref(filter: Partial<CentreFilter>, base = '/notifications'): string {
  const params = new URLSearchParams();
  if (filter.scope === 'all') params.set('app', 'all');
  if (filter.cursor) params.set('cursor', filter.cursor);
  const query = params.toString();
  return query ? `${base}?${query}` : base;
}

/**
 * What the bell's polite region says after a count: how many new entries came, or null for
 * nothing. Only a rise is announced, and at most once a minute (`lastAt`: when it last spoke).
 */
export function announcement(
  previous: number,
  next: number,
  lastAt: number | null,
  now: number,
): number | null {
  if (next <= previous) return null;
  if (lastAt !== null && now - lastAt < BELL_POLL_MS) return null;
  return next - previous;
}

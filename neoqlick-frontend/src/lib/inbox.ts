/**
 * The inbox on the account host: one list of a person's conversations from the apps that keep
 * them, each row one conversation of one app. Pure functions (no `server-only`): the page, the
 * links and the tests use them.
 *
 * Rows are never joined: nothing here groups, compares or matches the names of two apps.
 */

/** The apps with conversations. Videochat keeps no messages and is not in the inbox. */
export const INBOX_APPS = ['swipe', 'cruising'] as const;
export type InboxApp = (typeof INBOX_APPS)[number];

/** The person's standing in one app, as the API reports it. */
export type InboxState = 'OK' | 'TERMS' | 'SUSPENDED' | 'NOT_ENTERED';

/** One conversation, exactly what the API sends: no text, photo, badge, age or country. */
export type InboxItem = {
  app: 'SWIPE' | 'CRUISING';
  id: string;
  name: string;
  unread: number;
  mine: boolean;
  lastMessageAt: string | null;
  createdAt: string;
};

export type InboxPage = {
  items: InboxItem[];
  nextCursor: string | null;
  apps: Record<'SWIPE' | 'CRUISING', InboxState>;
};

/** An unread count above this shows as "99+". */
export const INBOX_UNREAD_SHOWN_MAX = 99;

/** The filters of the page, from its address. Anything else in the address is ignored. */
export type InboxFilter = { app: InboxApp | null; unread: boolean; cursor: string | null };

type Param = string | string[] | undefined;
const first = (value: Param) => (Array.isArray(value) ? value[0] : value);

/** The longest cursor the API accepts; a longer one is not sent. */
const CURSOR_MAX = 200;

/**
 * Reads `?app=&unread=&cursor=`. `app` is `swipe` or `cruising` (anything else, Videochat
 * included, means all apps), `unread` is `true`, and the cursor is passed on as it came: it is
 * opaque, and the API rejects one that is not its own.
 */
export function parseInboxFilter(search: Record<string, Param>): InboxFilter {
  const app = INBOX_APPS.find((name) => name === first(search.app)) ?? null;
  const cursor = first(search.cursor);
  return {
    app,
    unread: first(search.unread) === 'true',
    cursor: cursor && cursor.length <= CURSOR_MAX ? cursor : null,
  };
}

/** The address of the page for a filter, locale-less (`/inbox?app=swipe&unread=true`). */
export function inboxHref(filter: Partial<InboxFilter>, base = '/inbox'): string {
  const params = new URLSearchParams();
  if (filter.app) params.set('app', filter.app);
  if (filter.unread) params.set('unread', 'true');
  if (filter.cursor) params.set('cursor', filter.cursor);
  const query = params.toString();
  return query ? `${base}?${query}` : base;
}

/** The API's query for a filter: the limit is the API's default, never taken from the address. */
export function inboxApiQuery(filter: InboxFilter) {
  return {
    app: filter.app === null ? undefined : filter.app === 'swipe' ? 'SWIPE' : 'CRUISING',
    unread: filter.unread ? 'true' : undefined,
    cursor: filter.cursor ?? undefined,
  };
}

/** A row's app in the page's own spelling. */
export function itemApp(item: Pick<InboxItem, 'app'>): InboxApp {
  return item.app === 'SWIPE' ? 'swipe' : 'cruising';
}

/** The app's own page of the conversation, locale-less, on the app's host. */
export function conversationPath(app: InboxApp, id: string): string {
  return `${app === 'swipe' ? '/matches/' : '/messages/'}${encodeURIComponent(id)}`;
}

/** The unread count as shown: capped, with the plus sign, and which wording to use. */
export function unreadShown(count: number): { text: string; capped: boolean } | null {
  if (!Number.isFinite(count) || count <= 0) return null;
  const whole = Math.floor(count);
  return whole > INBOX_UNREAD_SHOWN_MAX
    ? { text: `${INBOX_UNREAD_SHOWN_MAX}+`, capped: true }
    : { text: String(whole), capped: false };
}

/** When the conversation last moved: its last message, or when it began. */
export function activityAt(item: Pick<InboxItem, 'lastMessageAt' | 'createdAt'>): string {
  return item.lastMessageAt ?? item.createdAt;
}

/** The apps whose standing the page explains (the ones in the filter), with their reason. */
export function standingNotes(
  apps: InboxPage['apps'],
  filter: Pick<InboxFilter, 'app'>,
): { app: InboxApp; state: 'TERMS' | 'SUSPENDED' }[] {
  const notes: { app: InboxApp; state: 'TERMS' | 'SUSPENDED' }[] = [];
  for (const app of INBOX_APPS) {
    if (filter.app && filter.app !== app) continue;
    const state = apps[app === 'swipe' ? 'SWIPE' : 'CRUISING'];
    if (state === 'TERMS' || state === 'SUSPENDED') notes.push({ app, state });
  }
  return notes;
}

/** The apps the person has entered: every state but `NOT_ENTERED`, old terms and suspensions too. */
export function enteredApps(apps: InboxPage['apps']): InboxApp[] {
  return INBOX_APPS.filter((app) => apps[app === 'swipe' ? 'SWIPE' : 'CRUISING'] !== 'NOT_ENTERED');
}

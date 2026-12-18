/** The apps whose conversations the inbox lists, in the order that breaks a tie on time. */
export const INBOX_APPS = ['CRUISING', 'SWIPE'] as const;
export type InboxApp = (typeof INBOX_APPS)[number];

/** The person's standing in one app, as the app's own list rules read it. */
export type InboxState = 'OK' | 'TERMS' | 'SUSPENDED' | 'NOT_ENTERED';

export const INBOX_DEFAULT_LIMIT = 30;
export const INBOX_MAX_LIMIT = 50;
/** An unread count never goes past this: the page shows "99+" and nobody needs more. */
export const INBOX_UNREAD_CAP = 100;

/** One conversation of one app, exactly what the response shows of it. */
export interface InboxItem {
  app: InboxApp;
  id: string;
  name: string;
  unread: number;
  mine: boolean;
  lastMessageAt: string | null;
  createdAt: string;
}

/** An item with the time it last moved (`coalesce(lastMessageAt, createdAt)`), which orders it. */
export interface InboxEntry {
  item: InboxItem;
  activityAt: Date;
}

/** Where the previous page ended in the merged order. */
export interface InboxCursor {
  activityAt: Date;
  app: InboxApp;
  id: string;
}

/** What an app answers: the person's standing in it and, when it is `OK`, its rows. */
export interface InboxRead {
  state: InboxState;
  entries: InboxEntry[];
}

export interface InboxReadOptions {
  unreadOnly: boolean;
  after: InboxCursor | null;
  /** How many rows to return at most; 0 asks for the standing only. */
  limit: number;
  now: Date;
}

/** What each app exposes to the inbox: one read-only query. */
export interface InboxSource {
  readonly app: InboxApp;
  read(userId: string, options: InboxReadOptions): Promise<InboxRead>;
}

/** How an app's rows tie with the cursor's time: none, any id, or only ids after the cursor's. */
export type CursorTies = 'none' | 'all' | 'idBefore';

/** The part of the merged order that an app's own rows must come after. */
export function cursorBound(
  app: InboxApp,
  cursor: InboxCursor | null,
): { at: Date; ties: CursorTies; id: string } | null {
  if (!cursor) return null;
  if (app === cursor.app) return { at: cursor.activityAt, ties: 'idBefore', id: cursor.id };
  return { at: cursor.activityAt, ties: app > cursor.app ? 'all' : 'none', id: cursor.id };
}

/** The total order: newest first, then the app, then the id (descending). */
export function compareEntries(a: InboxEntry, b: InboxEntry): number {
  const byTime = b.activityAt.getTime() - a.activityAt.getTime();
  if (byTime !== 0) return byTime;
  if (a.item.app !== b.item.app) return a.item.app < b.item.app ? -1 : 1;
  if (a.item.id === b.item.id) return 0;
  return a.item.id > b.item.id ? -1 : 1;
}

export function encodeCursor(entry: InboxEntry): string {
  return Buffer.from(
    JSON.stringify([entry.activityAt.toISOString(), entry.item.app, entry.item.id]),
  ).toString('base64url');
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** The cursor a page gave, or null when it is not one (the caller answers 400). */
export function decodeCursor(value: string): InboxCursor | null {
  try {
    const parsed: unknown = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
    if (!Array.isArray(parsed) || parsed.length !== 3) return null;
    const [at, app, id] = parsed as unknown[];
    if (typeof at !== 'string' || typeof id !== 'string' || !UUID.test(id)) return null;
    if (!INBOX_APPS.includes(app as InboxApp)) return null;
    const activityAt = new Date(at);
    if (Number.isNaN(activityAt.getTime()) || activityAt.toISOString() !== at) return null;
    return { activityAt, app: app as InboxApp, id };
  } catch {
    return null;
  }
}

/** Merges each app's rows into the one order and cuts the page. */
export function mergePage(
  lists: InboxEntry[][],
  limit: number,
): { items: InboxItem[]; next: InboxEntry | null } {
  const all = lists.flat().toSorted(compareEntries);
  const page = all.slice(0, limit);
  const more = all.length > limit;
  return { items: page.map((entry) => entry.item), next: more ? page[page.length - 1]! : null };
}

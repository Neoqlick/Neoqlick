import { describe, expect, it } from 'vitest';
import {
  INBOX_APPS,
  activityAt,
  conversationPath,
  enteredApps,
  inboxApiQuery,
  inboxHref,
  itemApp,
  parseInboxFilter,
  standingNotes,
  unreadShown,
  type InboxPage,
} from './inbox';

const apps = (swipe: string, cruising: string) =>
  ({ SWIPE: swipe, CRUISING: cruising }) as InboxPage['apps'];

describe('the inbox filter', () => {
  it('only knows Swipe and Cruising: Videochat and anything else means all apps', () => {
    expect(INBOX_APPS).toEqual(['swipe', 'cruising']);
    expect(parseInboxFilter({ app: 'swipe' }).app).toBe('swipe');
    expect(parseInboxFilter({ app: 'videochat' }).app).toBeNull();
    expect(parseInboxFilter({ app: 'SWIPE' }).app).toBeNull();
    expect(parseInboxFilter({}).app).toBeNull();
  });

  it('keeps the unread filter only for the exact value', () => {
    expect(parseInboxFilter({ unread: 'true' }).unread).toBe(true);
    expect(parseInboxFilter({ unread: '1' }).unread).toBe(false);
    expect(parseInboxFilter({ unread: ['true', 'x'] }).unread).toBe(true);
  });

  it('passes the opaque cursor on as it came, and drops one that is too long', () => {
    expect(parseInboxFilter({ cursor: 'abc_-123' }).cursor).toBe('abc_-123');
    expect(parseInboxFilter({ cursor: 'a'.repeat(201) }).cursor).toBeNull();
    expect(parseInboxFilter({ cursor: '' }).cursor).toBeNull();
  });

  it('never sends a limit: the API default is used whatever the address says', () => {
    const query = inboxApiQuery(parseInboxFilter({ limit: '50', app: 'cruising', unread: 'true' }));
    expect(query).toEqual({ app: 'CRUISING', unread: 'true', cursor: undefined });
    expect('limit' in query).toBe(false);
  });

  it('maps the apps to the API spelling and sends no unread flag when it is off', () => {
    expect(inboxApiQuery({ app: 'swipe', unread: false, cursor: 'c' })).toEqual({
      app: 'SWIPE',
      unread: undefined,
      cursor: 'c',
    });
    expect(inboxApiQuery({ app: null, unread: false, cursor: null }).app).toBeUndefined();
  });
});

describe('the inbox links', () => {
  it('writes plain links with the filters and the cursor', () => {
    expect(inboxHref({})).toBe('/inbox');
    expect(inboxHref({ app: 'swipe', unread: true })).toBe('/inbox?app=swipe&unread=true');
    expect(inboxHref({ cursor: 'a-b' }, '/account/inbox')).toBe('/account/inbox?cursor=a-b');
  });

  it("points each row at its app's own conversation page and escapes the id", () => {
    expect(conversationPath('swipe', 'm1')).toBe('/matches/m1');
    expect(conversationPath('cruising', 'c1')).toBe('/messages/c1');
    expect(conversationPath('swipe', 'a/../b')).toBe('/matches/a%2F..%2Fb');
  });
});

describe('the rows', () => {
  it('names the app of a row without joining anything', () => {
    expect(itemApp({ app: 'SWIPE' })).toBe('swipe');
    expect(itemApp({ app: 'CRUISING' })).toBe('cruising');
  });

  it('dates a row by its last message, or by when it began', () => {
    expect(
      activityAt({ lastMessageAt: '2026-12-02T10:00:00Z', createdAt: '2026-12-01T10:00:00Z' }),
    ).toBe('2026-12-02T10:00:00Z');
    expect(activityAt({ lastMessageAt: null, createdAt: '2026-12-01T10:00:00Z' })).toBe(
      '2026-12-01T10:00:00Z',
    );
  });

  it('caps the unread count at 99+ and shows nothing for none', () => {
    expect(unreadShown(0)).toBeNull();
    expect(unreadShown(-1)).toBeNull();
    expect(unreadShown(Number.NaN)).toBeNull();
    expect(unreadShown(3)).toEqual({ text: '3', capped: false });
    expect(unreadShown(99)).toEqual({ text: '99', capped: false });
    expect(unreadShown(100)).toEqual({ text: '99+', capped: true });
  });
});

describe('the standing of each app', () => {
  it('explains old terms and suspensions, and leaves out the apps not entered', () => {
    expect(standingNotes(apps('TERMS', 'SUSPENDED'), { app: null })).toEqual([
      { app: 'swipe', state: 'TERMS' },
      { app: 'cruising', state: 'SUSPENDED' },
    ]);
    expect(standingNotes(apps('OK', 'NOT_ENTERED'), { app: null })).toEqual([]);
  });

  it('only explains the app of the filter', () => {
    expect(standingNotes(apps('TERMS', 'SUSPENDED'), { app: 'cruising' })).toEqual([
      { app: 'cruising', state: 'SUSPENDED' },
    ]);
  });

  it('lists the apps entered', () => {
    expect(enteredApps(apps('OK', 'NOT_ENTERED'))).toEqual(['swipe']);
    expect(enteredApps(apps('TERMS', 'SUSPENDED'))).toEqual(['swipe', 'cruising']);
  });
});

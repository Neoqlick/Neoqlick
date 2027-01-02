import { describe, expect, it } from 'vitest';
import en from '@/messages/en.json';
import es from '@/messages/es.json';
import {
  accountNotificationsEndpoint,
  announcement,
  BELL_POLL_MS,
  bellCount,
  centreHref,
  countsByApp,
  dayHeading,
  isKnownKind,
  knownTimeZone,
  kindPushes,
  NOTIFICATION_KINDS,
  notificationCount,
  notificationsEndpoint,
  notificationsHref,
  notificationTarget,
  parseCentreFilter,
  verificationOutcome,
  type ApiApp,
} from './notifications';
import { WEBAPPS } from './webapps';

const ID = '11111111-1111-4111-8111-111111111111';

describe('the notification centre helpers', () => {
  it('has words for every kind of every app, in English and Spanish', () => {
    for (const app of Object.keys(NOTIFICATION_KINDS) as ApiApp[]) {
      for (const kind of NOTIFICATION_KINDS[app]) {
        expect(
          en.Notifications.kinds[app][kind as keyof (typeof en.Notifications.kinds)[typeof app]],
        ).toBeTruthy();
        expect(
          es.Notifications.kinds[app][kind as keyof (typeof es.Notifications.kinds)[typeof app]],
        ).toBeTruthy();
        expect(
          en.Notifications.settings.kindNames[app][
            kind as keyof (typeof en.Notifications.settings.kindNames)[typeof app]
          ],
        ).toBeTruthy();
      }
    }
    expect(isKnownKind('CRUISING', 'WINK')).toBe(true);
    expect(isKnownKind('SWIPE', 'WINK')).toBe(false);
    expect(isKnownKind('CRUISING', 'SOMETHING_FROM_THE_FUTURE')).toBe(false);
  });

  it('knows which kind never pushes', () => {
    expect(kindPushes('CRUISING', 'VISITS')).toBe(false);
    expect(kindPushes('CRUISING', 'MESSAGE')).toBe(true);
    expect(kindPushes('SWIPE', 'MATCH')).toBe(true);
  });

  it('shows the bell count up to 99', () => {
    expect(bellCount(0)).toBe('');
    expect(bellCount(-1)).toBe('');
    expect(bellCount(Number.NaN)).toBe('');
    expect(bellCount(7)).toBe('7');
    expect(bellCount(99)).toBe('99');
    expect(bellCount(100)).toBe('99+');
    expect(bellCount(150)).toBe('99+');
  });

  it('asks the app route handler of its own folder, never a root /api path', () => {
    for (const app of WEBAPPS) {
      expect(notificationsEndpoint(app, 'es', true)).toBe('/es/api/notifications');
      expect(notificationsEndpoint(app, 'en', false)).toBe(`/en/${app}/api/notifications`);
      expect(notificationsHref(app)).toBe(`/${app}/notifications`);
    }
  });

  it('announces only a rise, and at most once a minute', () => {
    expect(announcement(2, 5, null, 1_000)).toBe(3);
    expect(announcement(5, 5, null, 1_000)).toBeNull();
    expect(announcement(5, 2, null, 1_000)).toBeNull();
    // It spoke 30 s ago: silent. A minute ago: speaks again.
    expect(announcement(0, 1, 1_000, 31_000)).toBeNull();
    expect(announcement(0, 1, 1_000, 1_000 + BELL_POLL_MS)).toBe(1);
  });

  it('links each entry to its target on its own app, from the kind and the data', () => {
    const target = (app: ApiApp, kind: string, data: Record<string, string> = {}) =>
      notificationTarget({ app, kind, data });
    expect(target('CRUISING', 'MESSAGE', { conversationId: ID })).toBe(`/messages/${ID}`);
    expect(target('CRUISING', 'MESSAGE', { conversationId: '../admin' })).toBe('/messages');
    expect(target('CRUISING', 'WINK')).toBe('/notifications?view=winks');
    expect(target('CRUISING', 'VISITS')).toBe('/notifications?view=visitors');
    expect(target('CRUISING', 'SAFETY_ALERT', { spotId: ID })).toBe('/favorites');
    expect(target('CRUISING', 'VERIFICATION_DECIDED')).toBe('/me');
    expect(target('SWIPE', 'MATCH', { matchId: ID })).toBe(`/matches/${ID}`);
    expect(target('SWIPE', 'MESSAGE', { matchId: 'x' })).toBe('/matches');
    expect(target('SWIPE', 'LOVED')).toBe('/deck');
    expect(target('SWIPE', 'LIVE_STARTED', { liveId: ID })).toBe(`/live/${ID}`);
    expect(target('SWIPE', 'LIVE_REMINDER', { liveId: ID })).toBe(`/live/${ID}`);
    expect(target('SWIPE', 'LIVE_REMINDER')).toBe('/live');
    expect(target('VIDEOCHAT', 'WAITING')).toBe('/room');
    expect(target('VIDEOCHAT', 'INCOMING_CALL')).toBe('/contacts');
    // A kind the website does not know leads to the page itself.
    expect(target('SWIPE', 'FROM_THE_FUTURE')).toBe('/notifications');
  });

  it('reads counts and decisions defensively', () => {
    expect(notificationCount({ data: { count: 4 } })).toBe(4);
    expect(notificationCount({ data: { count: 'x' } })).toBe(1);
    expect(notificationCount({ data: {} })).toBe(1);
    expect(verificationOutcome({ data: { status: 'APPROVED' } })).toBe('APPROVED');
    expect(verificationOutcome({ data: { status: 'REJECTED' } })).toBe('REJECTED');
    expect(verificationOutcome({ data: {} })).toBe('WITHDRAWN');
  });

  it('groups entries by day', () => {
    const now = new Date('2026-12-18T10:00:00Z');
    expect(dayHeading('2026-12-18T00:00:01Z', now)).toBe('today');
    expect(dayHeading('2026-12-17T23:59:59Z', now)).toBe('earlier');
    expect(dayHeading('not a date', now)).toBe('earlier');
    // The same instants are another day in another zone: the headings follow the shown times.
    const late = new Date('2026-12-18T23:30:00Z');
    expect(dayHeading('2026-12-18T22:30:00Z', late, 'UTC')).toBe('today');
    expect(dayHeading('2026-12-18T22:30:00Z', late, 'Europe/Madrid')).toBe('earlier');
    expect(dayHeading('2026-12-19T00:10:00Z', late, 'Europe/Madrid')).toBe('today');
    expect(knownTimeZone('Not/AZone', 'Europe/Madrid')).toBe('Europe/Madrid');
    expect(knownTimeZone('Asia/Tokyo', 'Europe/Madrid')).toBe('Asia/Tokyo');
    expect(knownTimeZone(null, 'Europe/Madrid')).toBe('Europe/Madrid');
  });

  it('reads the page filter from the address and ignores the rest', () => {
    expect(parseCentreFilter({})).toEqual({ scope: 'app', cursor: null });
    expect(parseCentreFilter({ app: 'all', cursor: 'abc' })).toEqual({
      scope: 'all',
      cursor: 'abc',
    });
    // An app name is not a filter: the page is always this app's, or all of them.
    expect(parseCentreFilter({ app: 'SWIPE' })).toEqual({ scope: 'app', cursor: null });
    expect(parseCentreFilter({ cursor: 'x'.repeat(201) }).cursor).toBeNull();
    expect(centreHref({ scope: 'app' })).toBe('/notifications');
    expect(centreHref({ scope: 'all', cursor: 'c' }, '/swipe/notifications')).toBe(
      '/swipe/notifications?app=all&cursor=c',
    );
  });
});

describe('what the switcher reads from the route handler', () => {
  const apps = { CRUISING: 4, SWIPE: 0, VIDEOCHAT: 120 };

  it('reads each app’s count under the API’s name', () => {
    expect(countsByApp({ app: 1, total: 124, apps })).toEqual({
      cruising: 4,
      swipe: 0,
      videochat: 120,
    });
  });

  it('is null for anything that is not three counts, so the list shows none', () => {
    for (const body of [
      null,
      undefined,
      'x',
      {},
      { apps: null },
      { apps: { CRUISING: 1, SWIPE: 2 } },
      { apps: { ...apps, SWIPE: '2' } },
      { apps: { ...apps, SWIPE: -1 } },
      { apps: { ...apps, SWIPE: Number.NaN } },
    ]) {
      expect(countsByApp(body)).toBeNull();
    }
  });

  it('asks the account host’s own route, never a root /api path', () => {
    expect(accountNotificationsEndpoint('fr', true)).toBe('/fr/api/notifications');
    expect(accountNotificationsEndpoint('fr', false)).toBe('/fr/account/api/notifications');
  });
});

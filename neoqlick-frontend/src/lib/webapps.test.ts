import { describe, expect, it } from 'vitest';
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  appHref,
  routeWebapp,
  SITE_SECTIONS,
  splitApps,
  switcherApps,
  WEBAPPS,
  webappForHost,
  webappHost,
} from './webapps';

const SHARED = ['login', 'register', 'forgot-password', 'reset-password', 'auth'];
/** The portal's legal pages: routes under `app/[locale]/neoqlick`, not folders of their own. */
const PORTAL_PAGES = ['legal', 'privacy', 'terms'];

describe('web apps on subdomains', () => {
  it('finds the app of a host', () => {
    expect(webappForHost('cruising.neoqlick.com')).toBe('cruising');
    expect(webappForHost('videochat.neoqlick.com:443')).toBe('videochat');
    expect(webappForHost('swipe.localhost:3000')).toBe('swipe');
    expect(webappForHost('meetings.neoqlick.com')).toBeNull();
    expect(webappForHost('account.neoqlick.com')).toBeNull();
    expect(webappForHost('neoqlick.com')).toBeNull();
    expect(webappForHost('www.neoqlick.com')).toBeNull();
    expect(webappForHost(undefined)).toBeNull();
    expect(webappHost('swipe', 'www.neoqlick.com')).toBe('swipe.neoqlick.com');
  });

  it("serves the app's routes at its host's short addresses", () => {
    const host = 'videochat.neoqlick.com';
    expect(routeWebapp('/es', host, 'https:')).toEqual({ action: 'rewrite', to: '/es/videochat' });
    expect(routeWebapp('/en/', host, 'https:')).toEqual({ action: 'rewrite', to: '/en/videochat' });
    expect(routeWebapp('/es/room', host, 'https:')).toEqual({
      action: 'rewrite',
      to: '/es/videochat/room',
    });
    expect(routeWebapp('/es/login', host, 'https:')).toEqual({ action: 'pass' });
    expect(routeWebapp('/es/register', host, 'https:')).toEqual({ action: 'pass' });
    expect(routeWebapp('/', host, 'https:')).toEqual({ action: 'pass' });
  });

  it('sends the old addresses with the app name to the short ones, on navigations only', () => {
    const host = 'videochat.neoqlick.com';
    expect(routeWebapp('/es/videochat', host, 'https:')).toEqual({ action: 'redirect', to: '/es' });
    expect(routeWebapp('/es/videochat/room', host, 'https:')).toEqual({
      action: 'redirect',
      to: '/es/room',
    });
    expect(routeWebapp('/es/videochat/room', host, 'https:', false)).toEqual({ action: 'pass' });
  });

  it("sends the portal's pages back to the main host, in English for Cruising-only languages", () => {
    expect(routeWebapp('/es/terms', 'swipe.neoqlick.com', 'https:')).toEqual({
      action: 'redirect',
      to: 'https://neoqlick.com/es/terms',
    });
    expect(routeWebapp('/es/account', 'swipe.localhost:3000', 'http:')).toEqual({
      action: 'redirect',
      to: 'http://localhost:3000/es/account',
    });
    expect(routeWebapp('/es/cruising', 'swipe.neoqlick.com', 'https:')).toEqual({
      action: 'redirect',
      to: 'https://neoqlick.com/es/cruising',
    });
  });

  it("sends the app's pages on the main host to its subdomain, without the app name", () => {
    expect(routeWebapp('/es/videochat/room', 'neoqlick.com', 'https:')).toEqual({
      action: 'redirect',
      to: 'https://videochat.neoqlick.com/es/room',
    });
    expect(routeWebapp('/en/swipe', 'localhost:3000', 'http:')).toEqual({
      action: 'redirect',
      to: 'http://swipe.localhost:3000/en',
    });
    expect(routeWebapp('/es/legal', 'neoqlick.com', 'https:')).toEqual({ action: 'pass' });
  });

  it('writes links inside an app as its short addresses', () => {
    expect(appHref('videochat', '/videochat')).toBe('/');
    expect(appHref('videochat', '/videochat/room')).toBe('/room');
    expect(appHref('cruising', '/cruising/map?x=1')).toBe('/map?x=1');
    expect(appHref('swipe', '/login?next=/swipe/deck')).toBe('/login?next=/swipe/deck');
    expect(appHref('swipe', '/swiper')).toBe('/swiper');
  });

  it("lists every section of the portal, so an app's host never takes it for its own", () => {
    const root = fileURLToPath(new URL('../app/[locale]/', import.meta.url));
    const folders = readdirSync(root, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith('('))
      .map((entry) => entry.name)
      .filter(
        (name) =>
          !WEBAPPS.some((app) => app === name) && name !== 'neoqlick' && !SHARED.includes(name),
      );
    expect([...folders, ...PORTAL_PAGES].toSorted()).toEqual([...SITE_SECTIONS].toSorted());
  });

  it('serves app pages asked for by IP address (Next.js calling itself)', () => {
    expect(routeWebapp('/es/videochat/room', '127.0.0.1:3000', 'http:')).toEqual({
      action: 'pass',
    });
    expect(routeWebapp('/es/videochat/room', '[::1]:3000', 'http:')).toEqual({ action: 'pass' });
  });
});

describe('the apps menu', () => {
  it('lists the other two apps', () => {
    expect(switcherApps('videochat')).toEqual([{ app: 'cruising' }, { app: 'swipe' }]);
    expect(switcherApps('cruising')).toEqual([{ app: 'swipe' }, { app: 'videochat' }]);
  });
});

describe('the app switcher split', () => {
  it('has no split without a session or when the list could not be read', () => {
    expect(splitApps(null)).toBeNull();
    expect(splitApps(undefined)).toBeNull();
  });

  it('lists every app to explore for an account that has entered none', () => {
    expect(splitApps([])).toEqual({ entered: [], explore: ['cruising', 'swipe', 'videochat'] });
  });

  it('puts the entered apps first, in the apps’ own order, whatever order the API answers', () => {
    expect(splitApps([{ app: 'videochat' }, { app: 'swipe' }])).toEqual({
      entered: ['swipe', 'videochat'],
      explore: ['cruising'],
    });
    expect(splitApps([{ app: 'cruising' }])).toEqual({
      entered: ['cruising'],
      explore: ['swipe', 'videochat'],
    });
  });

  it('has nothing left to explore once all three are entered', () => {
    const all = [{ app: 'swipe' }, { app: 'cruising' }, { app: 'videochat' }];
    expect(splitApps(all)).toEqual({ entered: ['cruising', 'swipe', 'videochat'], explore: [] });
  });

  it('leaves the admin panel and anything that is not one of the three apps out', () => {
    const split = splitApps([{ app: 'admin' }, { app: 'portal' }, { app: 'cloud' }]);
    expect(split).toEqual({ entered: [], explore: ['cruising', 'swipe', 'videochat'] });
    expect(JSON.stringify(splitApps([{ app: 'admin' }, { app: 'swipe' }]))).not.toContain('admin');
  });

  it('counts an app twice in the list once', () => {
    expect(splitApps([{ app: 'swipe' }, { app: 'swipe' }])?.entered).toEqual(['swipe']);
  });
});

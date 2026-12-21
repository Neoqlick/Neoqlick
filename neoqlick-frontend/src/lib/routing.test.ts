import { describe, expect, it } from 'vitest';
import { routeAccount } from './account-host';
import { routeAdmin } from './admin-host';
import { hostApp, localeRedirect, requestLocales } from './locales';
import { callbackUrl, parseAuthorizeQuery, routeSignIn, ssoClientForHost } from './sso';
import { routePortal, routeWebapp, switcherApps, webappForHost } from './webapps';

const P = 'https:';

describe('the hosts of neoqlick.com', () => {
  it('knows only the three apps', () => {
    expect(webappForHost('cruising.neoqlick.com')).toBe('cruising');
    expect(webappForHost('meetings.neoqlick.com')).toBeNull();
    expect(webappForHost('neoqlick.com')).toBeNull();
    expect(hostApp('neoqlick.com')).toBe('portal');
    expect(hostApp('account.neoqlick.com')).toBe('account');
    expect(hostApp('admin.neoqlick.com')).toBe('admin');
    // The app host is no app: what a page is of comes from its folder.
    expect(hostApp('app.neoqlick.com')).toBe('shell');
    expect(webappForHost('app.neoqlick.com')).toBeNull();
  });

  it('serves the portal, the account and the three apps in seven languages, the admin in two', () => {
    expect(requestLocales('/fr', hostApp('neoqlick.com'))).toHaveLength(7);
    expect(requestLocales('/fr', hostApp('account.neoqlick.com'))).toHaveLength(7);
    expect(requestLocales('/fr', hostApp('cruising.neoqlick.com'))).toHaveLength(7);
    expect(requestLocales('/fr', hostApp('swipe.neoqlick.com'))).toHaveLength(7);
    expect(requestLocales('/fr', hostApp('videochat.neoqlick.com'))).toHaveLength(7);
    expect(requestLocales('/fr', hostApp('app.neoqlick.com'))).toHaveLength(7);
    expect(requestLocales('/fr', hostApp('admin.neoqlick.com'))).toHaveLength(2);
    expect(localeRedirect('/de/users', hostApp('admin.neoqlick.com'))).toBe('/en/users');
  });

  it('rewrites the portal’s pages to its route and sends the apps to their hosts', () => {
    expect(routePortal('/es', 'neoqlick.com', P)).toEqual({
      action: 'rewrite',
      to: '/es/neoqlick',
    });
    expect(routePortal('/de/terms', 'neoqlick.com', P)).toEqual({
      action: 'rewrite',
      to: '/de/neoqlick/terms',
    });
    expect(routePortal('/en/safety-contact', 'neoqlick.com', P)).toEqual({ action: 'pass' });
    expect(routePortal('/en/neoqlick/privacy', 'neoqlick.com', P)).toEqual({
      action: 'redirect',
      to: '/en/privacy',
    });
    expect(routePortal('/en/cruising/map', 'neoqlick.com', P)).toEqual({
      action: 'redirect',
      to: 'https://cruising.neoqlick.com/en/map',
    });
  });

  it('keeps an app’s host to its own pages and the portal’s sections on the portal', () => {
    expect(routeWebapp('/es/map', 'cruising.neoqlick.com', P)).toEqual({
      action: 'rewrite',
      to: '/es/cruising/map',
    });
    expect(routeWebapp('/es/legal', 'swipe.neoqlick.com', P)).toEqual({
      action: 'redirect',
      to: 'https://neoqlick.com/es/legal',
    });
    expect(routeWebapp('/es/login', 'swipe.neoqlick.com', P)).toEqual({ action: 'pass' });
    // The old address with the app’s name goes to the short one.
    expect(routeWebapp('/es/swipe/deck', 'swipe.neoqlick.com', P)).toEqual({
      action: 'redirect',
      to: '/es/deck',
    });
  });

  it('lists the other two apps in the menu', () => {
    expect(switcherApps('cruising').map((entry) => entry.app)).toEqual(['swipe', 'videochat']);
  });

  it('sends the account host’s portal sections to the portal', () => {
    expect(routeAccount('/es/terms', 'account.neoqlick.com', P)).toEqual({
      action: 'redirect',
      to: 'https://neoqlick.com/es/terms',
    });
    expect(routeAccount('/es/security', 'account.neoqlick.com', P)).toEqual({
      action: 'rewrite',
      to: '/es/account/security',
    });
  });

  it('serves the completion page as an account route, in every language of the host', () => {
    expect(routeAccount('/pt/complete', 'account.neoqlick.com', P)).toEqual({
      action: 'rewrite',
      to: '/pt/account/complete',
    });
    expect(routeAccount('/en/account/complete', 'account.neoqlick.com', P)).toEqual({
      action: 'redirect',
      to: '/en/complete',
    });
    // On an app's host (single sign-on) the account's pages are the account host's.
    const query = new URLSearchParams('app=swipe');
    expect(routeSignIn('/en/account/complete', query, 'swipe.neoqlick.com', P)).toEqual({
      action: 'redirect',
      to: 'https://account.neoqlick.com/en/complete?app=swipe',
    });
  });
});

describe('the admin host', () => {
  const host = 'admin.neoqlick.com';

  it('serves its own sign-in and rewrites everything else to the panel', () => {
    expect(routeAdmin('/en/login', host, P)).toEqual({ action: 'pass' });
    expect(routeAdmin('/en/login/verify', host, P)).toEqual({ action: 'pass' });
    expect(routeAdmin('/en', host, P)).toEqual({ action: 'rewrite', to: '/en/admin' });
    expect(routeAdmin('/en/users/42', host, P)).toEqual({
      action: 'rewrite',
      to: '/en/admin/users/42',
    });
  });

  it('sends the old address with the folder’s name to the short one', () => {
    expect(routeAdmin('/en/admin/users', host, P)).toEqual({
      action: 'redirect',
      to: '/en/users',
    });
    expect(routeAdmin('/en/admin/users', host, P, false)).toEqual({ action: 'pass' });
  });

  it('leaves account recovery to the account host', () => {
    expect(routeAdmin('/es/forgot-password', host, P)).toEqual({
      action: 'redirect',
      to: 'https://account.neoqlick.com/es/forgot-password',
      // It holds only while the account host does single sign-on: not a permanent move.
      temporary: true,
    });
    expect(routeAdmin('/es/register', host, P)).toMatchObject({ action: 'redirect' });
  });

  it('is no single sign-on client and keeps its sign-in to itself', () => {
    expect(ssoClientForHost(host)).toBeNull();
    expect(routeSignIn('/en/login', new URLSearchParams(), host, P)).toEqual({ action: 'pass' });
  });
});

describe('single sign-on', () => {
  it('has clients only on the apps’ hosts and the app host (the portal has no session)', () => {
    expect(ssoClientForHost('app.neoqlick.com')).toBe('app');
    expect(ssoClientForHost('cruising.neoqlick.com')).toBe('cruising');
    expect(ssoClientForHost('neoqlick.com')).toBeNull();
    expect(ssoClientForHost('account.neoqlick.com')).toBeNull();
  });

  it('derives the callback from the account host', () => {
    expect(callbackUrl('swipe', 'account.neoqlick.com', P, 'es')).toBe(
      'https://swipe.neoqlick.com/es/auth/callback',
    );
  });

  it('accepts only the three apps and the app host as clients', () => {
    const query = (client: string) =>
      new URLSearchParams({
        client,
        state: 'a'.repeat(32),
        code_challenge: 'b'.repeat(43),
        code_challenge_method: 'S256',
      });
    expect(parseAuthorizeQuery(query('cruising'))?.client).toBe('cruising');
    expect(parseAuthorizeQuery(query('app'))?.client).toBe('app');
    expect(parseAuthorizeQuery(query('site'))).toBeNull();
    expect(parseAuthorizeQuery(query('admin'))).toBeNull();
    expect(parseAuthorizeQuery(query('meetings'))).toBeNull();
  });

  it('starts the flow on an app and sends the portal to the account host', () => {
    const none = new URLSearchParams();
    expect(routeSignIn('/en/login', none, 'cruising.neoqlick.com', P)).toMatchObject({
      action: 'start',
    });
    expect(routeSignIn('/en/login', none, 'neoqlick.com', P)).toEqual({
      action: 'redirect',
      to: 'https://account.neoqlick.com/en/login',
    });
  });
});

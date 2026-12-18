import { describe, expect, it } from 'vitest';
import {
  accountHostFor,
  accountHref,
  isAccountHost,
  isAdminHost,
  mainHostOf,
  routeAccount,
} from './account-host';

describe('the account host ', () => {
  it('finds it and its neighbours', () => {
    expect(isAccountHost('account.neoqlick.com')).toBe(true);
    expect(isAccountHost('account.localhost:3000')).toBe(true);
    expect(isAccountHost('neoqlick.com')).toBe(false);
    expect(mainHostOf('account.neoqlick.com')).toBe('neoqlick.com');
    expect(mainHostOf('swipe.localhost:3000')).toBe('localhost:3000');
    expect(accountHostFor('www.neoqlick.com')).toBe('account.neoqlick.com');
    expect(accountHostFor('cruising.neoqlick.com')).toBe('account.neoqlick.com');
  });

  it('serves its pages at short addresses and the sign-in pages as they are', () => {
    const host = 'account.neoqlick.com';
    expect(routeAccount('/fr', host, 'https:')).toEqual({ action: 'rewrite', to: '/fr/account' });
    expect(routeAccount('/fr/security', host, 'https:')).toEqual({
      action: 'rewrite',
      to: '/fr/account/security',
    });
    expect(routeAccount('/pt/inbox', host, 'https:')).toEqual({
      action: 'rewrite',
      to: '/pt/account/inbox',
    });
    expect(routeAccount('/es/linked-profiles', host, 'https:')).toEqual({
      action: 'rewrite',
      to: '/es/account/linked-profiles',
    });
    expect(routeAccount('/en/complete', host, 'https:')).toEqual({
      action: 'rewrite',
      to: '/en/account/complete',
    });
    expect(routeAccount('/en/authorize', host, 'https:')).toEqual({
      action: 'rewrite',
      to: '/en/auth/authorize',
    });
    for (const page of [
      '/en/login',
      '/en/register/confirm',
      '/de/reset-password',
      '/en/auth/failed',
    ]) {
      expect(routeAccount(page, host, 'https:')).toEqual({ action: 'pass' });
    }
    expect(routeAccount('/en/account/apps', host, 'https:')).toEqual({
      action: 'redirect',
      to: '/en/apps',
    });
    expect(routeAccount('/en/account/apps', host, 'https:', false)).toEqual({ action: 'pass' });
  });

  it("sends the portal's sections and the apps to the main host", () => {
    const host = 'account.neoqlick.com';
    expect(routeAccount('/es/terms', host, 'https:')).toEqual({
      action: 'redirect',
      to: 'https://neoqlick.com/es/terms',
    });
    // The portal speaks six languages; the apps (but Cruising) and the admin two.
    expect(routeAccount('/fr/terms', host, 'https:')).toEqual({
      action: 'redirect',
      to: 'https://neoqlick.com/fr/terms',
    });
    expect(routeAccount('/fr/swipe/deck', host, 'https:')).toEqual({
      action: 'redirect',
      to: 'https://neoqlick.com/en/swipe/deck',
    });
    expect(routeAccount('/fr/cruising/map', host, 'https:')).toEqual({
      action: 'redirect',
      to: 'https://neoqlick.com/fr/cruising/map',
    });
  });

  it('finds the admin host too', () => {
    expect(isAdminHost('admin.neoqlick.com')).toBe(true);
    expect(isAdminHost('account.neoqlick.com')).toBe(false);
    expect(mainHostOf('admin.neoqlick.com')).toBe('neoqlick.com');
    expect(accountHostFor('admin.neoqlick.com')).toBe('account.neoqlick.com');
  });

  it('links to it from anywhere, or under /account without single sign-on', () => {
    const origin = { host: 'neoqlick.com', protocol: 'https:' };
    expect(accountHref('es', '/security', origin)).toBe('https://account.neoqlick.com/es/security');
    expect(accountHref('es', '', origin)).toBe('https://account.neoqlick.com/es');
    expect(accountHref('es', '/security', origin, false)).toBe('/es/account/security');
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  callbackUrl,
  clientHost,
  decodeSsoCookie,
  encodeSsoCookie,
  landingPath,
  parseAuthorizeQuery,
  pkceChallenge,
  randomToken,
  routeSignIn,
  safeEqual,
  safeReturnPath,
  ssoClientForHost,
  ssoCookieName,
  startSso,
} from './sso';

describe('single sign-on helpers', () => {
  beforeEach(() => vi.stubEnv('NEOQLICK_URL', 'https://neoqlick.com'));
  afterEach(() => vi.unstubAllEnvs());

  it('computes the S256 challenge of RFC 7636', async () => {
    expect(await pkceChallenge('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk')).toBe(
      'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
    );
  });

  it('makes 43-character random tokens, never twice the same', () => {
    const a = randomToken();
    expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(randomToken()).not.toBe(a);
  });

  it('compares states in full', () => {
    expect(safeEqual('abc', 'abc')).toBe(true);
    expect(safeEqual('abc', 'abd')).toBe(false);
    expect(safeEqual('abc', 'abcd')).toBe(false);
  });

  it('accepts only paths of this host in this locale as the way back', () => {
    expect(safeReturnPath('/es/portal/projects/1?tab=files', 'es')).toBe(
      '/es/portal/projects/1?tab=files',
    );
    expect(safeReturnPath('/es', 'es')).toBe('/es');
    for (const bad of [
      'https://evil.example/es',
      '//evil.example/es/portal',
      '/es//evil.example',
      '/es/\\evil.example',
      '/en/portal',
      'es/portal',
      '/es/auth/callback',
      '/es/login?next=/es/portal',
      '/es/portal\n',
      `/es/${'a'.repeat(2050)}`,
      null,
      42,
    ]) {
      expect(safeReturnPath(bad, 'es'), String(bad)).toBeNull();
    }
  });

  it('knows each host’s client and the clients’ fixed callbacks', () => {
    expect(ssoClientForHost('neoqlick.com')).toBeNull();
    expect(ssoClientForHost('cruising.neoqlick.com')).toBe('cruising');
    expect(ssoClientForHost('account.neoqlick.com')).toBeNull();
    expect(clientHost('swipe', 'account.neoqlick.com')).toBe('swipe.neoqlick.com');
    expect(callbackUrl('cruising', 'account.neoqlick.com', 'https:', 'fr')).toBe(
      'https://cruising.neoqlick.com/fr/auth/callback',
    );
    // Every app speaks French: the callbacks keep the language.
    expect(callbackUrl('swipe', 'account.neoqlick.com', 'https:', 'fr')).toBe(
      'https://swipe.neoqlick.com/fr/auth/callback',
    );
  });

  it('sends the app host’s client to its own callback, in any of the seven languages', () => {
    for (const locale of ['es', 'fr', 'pt-br']) {
      expect(callbackUrl('app', 'account.neoqlick.com', 'https:', locale)).toBe(
        `https://app.neoqlick.com/${locale}/auth/callback`,
      );
    }
    // From the app host itself, its neighbours are the main host's, not its own subdomains.
    expect(clientHost('swipe', 'app.neoqlick.com')).toBe('swipe.neoqlick.com');
  });

  it('reads an authorize request only when everything is there and well formed', () => {
    const good = new URLSearchParams({
      client: 'videochat',
      state: 'a'.repeat(43),
      code_challenge: 'b'.repeat(43),
      code_challenge_method: 'S256',
    });
    expect(parseAuthorizeQuery(good)).toEqual({
      client: 'videochat',
      state: 'a'.repeat(43),
      codeChallenge: 'b'.repeat(43),
      register: false,
    });
    const variants: Record<string, string>[] = [
      { client: 'evil.example.com' },
      { client: 'account' },
      { client: 'site' },
      { state: 'short' },
      { code_challenge: 'plain' },
      { code_challenge_method: 'plain' },
    ];
    for (const change of variants) {
      const query = new URLSearchParams(good);
      for (const [key, value] of Object.entries(change)) query.set(key, value);
      expect(parseAuthorizeQuery(query), JSON.stringify(change)).toBeNull();
    }
  });

  it('starts a flow: the authorize URL carries the challenge, the cookie the verifier', async () => {
    const flow = await startSso({
      client: 'cruising',
      host: 'cruising.neoqlick.com',
      protocol: 'https:',
      locale: 'de',
      next: '/de/cruising/me',
    });
    const url = new URL(flow.url);
    expect(url.origin).toBe('https://account.neoqlick.com');
    expect(url.pathname).toBe('/de/authorize');
    const state = url.searchParams.get('state')!;
    expect(flow.cookie.name).toBe(ssoCookieName(state));
    const saved = decodeSsoCookie(flow.cookie.value)!;
    expect(saved).toMatchObject({ state, returnTo: '/de/cruising/me' });
    expect(url.searchParams.get('code_challenge')).toBe(await pkceChallenge(saved.verifier));
    // The verifier and the way back never leave the client host.
    expect(flow.url).not.toContain(saved.verifier);
    expect(flow.url).not.toContain('cruising%2Fme');
    expect(flow.url).not.toContain('/de/cruising/me');

    const open = await startSso({
      client: 'swipe',
      host: 'swipe.neoqlick.com',
      protocol: 'https:',
      locale: 'en',
      next: 'https://evil.example',
      register: true,
    });
    expect(new URL(open.url).searchParams.get('screen')).toBe('register');
    expect(decodeSsoCookie(open.cookie.value)?.returnTo).toBe('');
  });

  it('refuses a tampered cookie', () => {
    expect(decodeSsoCookie(undefined)).toBeNull();
    expect(decodeSsoCookie('not-base64-json')).toBeNull();
    expect(
      decodeSsoCookie(encodeSsoCookie({ state: 'x', verifier: 'y', returnTo: '/en' })),
    ).toBeNull();
  });

  it('lands on the path the flow started from, else the host’s home', () => {
    expect(landingPath('swipe', 'es', '/es/swipe/deck')).toBe('/es/deck');
    expect(landingPath('swipe', 'es', '')).toBe('/es');
    expect(landingPath('cruising', 'fr', '/fr/cruising/me')).toBe('/fr/me');
    expect(landingPath('videochat', 'en', '//evil.example')).toBe('/en');
    // The app host keeps the app's folder, and opens with Discover.
    expect(landingPath('app', 'es', '/es/cruising/me?x=1')).toBe('/es/cruising/me?x=1');
    for (const bad of ['', '//evil.example', '/en/swipe/deck', 'https://evil.example/es']) {
      expect(landingPath('app', 'es', bad), bad).toBe('/es/swipe/deck');
    }
  });

  it('routes the sign-in addresses of a client host', () => {
    const route = (path: string, host = 'cruising.neoqlick.com') => {
      const url = new URL(`https://${host}${path}`);
      return routeSignIn(url.pathname, url.searchParams, host, 'https:');
    };
    expect(route('/fr/login?next=/fr/me')).toEqual({
      action: 'start',
      locale: 'fr',
      next: '/fr/me',
      register: false,
    });
    expect(route('/en/register')).toMatchObject({ action: 'start', register: true });
    expect(route('/en/reset-password?token=abc')).toEqual({
      action: 'redirect',
      to: 'https://account.neoqlick.com/en/reset-password?token=abc',
    });
    expect(route('/en/register/confirm?token=abc')).toEqual({
      action: 'redirect',
      to: 'https://account.neoqlick.com/en/register/confirm?token=abc&app=cruising',
    });
    expect(route('/es/confirm-email?token=t', 'neoqlick.com')).toMatchObject({
      to: 'https://account.neoqlick.com/es/confirm-email?token=t',
    });
    expect(route('/es/account/security', 'neoqlick.com')).toMatchObject({
      to: 'https://account.neoqlick.com/es/security',
    });
    expect(route('/es/login/verify', 'neoqlick.com')).toMatchObject({
      to: 'https://account.neoqlick.com/es/login',
    });
    expect(route('/en/map')).toEqual({ action: 'pass' });
    // The app host is no app, so the sign-up it confirms names none.
    expect(route('/en/register/confirm?token=abc', 'app.neoqlick.com')).toEqual({
      action: 'redirect',
      to: 'https://account.neoqlick.com/en/register/confirm?token=abc',
    });
    // The account host and the admin host serve them themselves.
    expect(route('/en/login', 'account.neoqlick.com')).toEqual({ action: 'pass' });
    expect(route('/en/login', 'admin.neoqlick.com')).toEqual({ action: 'pass' });
  });
});

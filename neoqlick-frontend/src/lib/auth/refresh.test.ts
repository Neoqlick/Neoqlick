import { describe, expect, it, vi } from 'vitest';
import {
  authCookieOptions,
  jwtExpiry,
  loginRedirectUrl,
  needsRefresh,
  parseTokens,
  protectedPathLocale,
  requestTokenRefresh,
  serializeCookieHeader,
} from './refresh';

/** An unsigned JWT with this payload: only the payload is read. */
function jwt(payload: object): string {
  const encode = (value: object) =>
    btoa(JSON.stringify(value)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
  return `${encode({ alg: 'none' })}.${encode(payload)}.signature`;
}

describe('session refresh helpers', () => {
  it('reads the expiry of a JWT and ignores anything else', () => {
    expect(jwtExpiry(jwt({ sub: 'x', exp: 1_800_000_000 }))).toBe(1_800_000_000);
    expect(jwtExpiry(jwt({ sub: 'x' }))).toBeNull();
    expect(jwtExpiry('not-a-jwt')).toBeNull();
    expect(jwtExpiry('a.%%%.c')).toBeNull();
  });

  it('refreshes a missing token or one about to expire, and trusts opaque ones', () => {
    const now = 1_800_000_000;
    expect(needsRefresh(undefined, now)).toBe(true);
    expect(needsRefresh(jwt({ exp: now + 20 }), now)).toBe(true);
    expect(needsRefresh(jwt({ exp: now + 600 }), now)).toBe(false);
    expect(needsRefresh('opaque-token', now)).toBe(false);
  });

  it('only guards the admin panel, the apps’ member pages and the account site', () => {
    expect(protectedPathLocale('/es/admin/users')).toBe('es');
    expect(protectedPathLocale('/fr/account/complete')).toBe('fr');
    expect(protectedPathLocale('/en/videochat/room')).toBe('en');
    // The contacts page streams (loading.tsx), so its sign-in redirect must come from here.
    expect(protectedPathLocale('/en/videochat/contacts')).toBe('en');
    expect(protectedPathLocale('/en/account/security')).toBe('en');
    // Every page of Cruising's /me is behind the account, not only its overview.
    for (const page of [
      '',
      '/profile',
      '/media',
      '/verification',
      '/notifications',
      '/safety',
      '/privacy',
    ]) {
      expect(protectedPathLocale('/de/cruising/me' + page)).toBe('de');
    }
    expect(protectedPathLocale('/de/cruising/members/ana')).toBe('de');
    // A person's page on Swipe is for members: signed out, the visitor signs in first.
    expect(protectedPathLocale('/es/swipe/people/ana_88')).toBe('es');
    expect(protectedPathLocale('/es/swipe/peoplex')).toBeNull();
    expect(protectedPathLocale('/de/cruising/measure')).toBeNull();
    expect(protectedPathLocale('/en/portal')).toBeNull();
    expect(protectedPathLocale('/es/blog/admin')).toBeNull();
    expect(protectedPathLocale('/es')).toBeNull();
  });

  it('sends the visitor to the login page with where they were going', () => {
    const url = loginRedirectUrl(
      'https://neoqlick.com/es/admin',
      'es',
      '/es/admin/leads',
      '?page=2',
    );
    expect(url.pathname).toBe('/es/login');
    expect(url.searchParams.get('next')).toBe('/es/admin/leads?page=2');
  });

  it('accepts only well-formed token answers', () => {
    expect(parseTokens({ accessToken: 'a', refreshToken: 'r', expiresIn: 60 })).toEqual({
      accessToken: 'a',
      refreshToken: 'r',
      expiresIn: 60,
    });
    expect(parseTokens({ accessToken: 'a', refreshToken: 'r' })?.expiresIn).toBe(900);
    expect(parseTokens({ accessToken: 'a' })).toBeNull();
    expect(parseTokens('nope')).toBeNull();
  });

  it('sets httpOnly, lax cookies and serializes them for the request', () => {
    expect(authCookieOptions(59.9, true)).toEqual({
      httpOnly: true,
      secure: true,
      sameSite: 'lax',
      path: '/',
      maxAge: 59,
    });
    expect(authCookieOptions(-5, false).maxAge).toBe(0);
    expect(
      serializeCookieHeader([
        { name: 'cq_at', value: 'a' },
        { name: 'cq_rt', value: 'r' },
      ]),
    ).toBe('cq_at=a; cq_rt=r');
  });
});

describe('requestTokenRefresh', () => {
  const tokens = { accessToken: 'a', refreshToken: 'r', expiresIn: 900 };
  const answer = (status: number, body: unknown = {}) => Response.json(body, { status });
  const ask = (...answers: (Response | Error)[]) => {
    const fetchImpl = vi.fn<typeof fetch>();
    for (const one of answers) {
      if (one instanceof Error) fetchImpl.mockRejectedValueOnce(one);
      else fetchImpl.mockResolvedValueOnce(one);
    }
    return { fetchImpl, result: requestTokenRefresh('http://api', 'old', {}, fetchImpl) };
  };

  it.each([400, 401, 403])(
    'says that the session ended on a %i, without asking again',
    async (s) => {
      const { fetchImpl, result } = ask(answer(s));
      expect(await result).toBe('ended');
      expect(fetchImpl).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    ['no connection', new Error('ECONNREFUSED')],
    ['a 502', answer(502)],
    ['a 429', answer(429)],
  ])('asks once more after %s', async (_name, failure) => {
    const { fetchImpl, result } = ask(failure, answer(200, tokens));
    expect(await result).toMatchObject(tokens);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('says that the API is unavailable when it fails twice', async () => {
    const { result } = ask(answer(503), new Error('ECONNREFUSED'));
    expect(await result).toBe('unavailable');
  });
});

import { readdirSync, type Dirent } from 'node:fs';
import { join } from 'node:path';
import { matchHas } from 'next/dist/shared/lib/router/utils/prepare-destination';
import { getPathMatch } from 'next/dist/shared/lib/router/utils/path-match';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import nextConfig from '../next.config';
import { HANDLER_SEGMENTS, OWN_SEGMENTS, SHELL_PAGES } from './lib/shell-host';
import { WEBAPPS, type Webapp } from './lib/webapps';
import proxy from './proxy';

/*
 * The app host, app.neoqlick.com: host x address x signed in or out x outcome, through the proxy.
 */

const SHELL = 'app.neoqlick.com';
const LOCALES = ['en', 'es', 'fr', 'de', 'it', 'pt', 'pt-br'];
/** A session that needs no refresh: the access token's `exp` is far away. */
const TOKEN = `x.${Buffer.from(JSON.stringify({ exp: 4_000_000_000 })).toString('base64url')}.x`;

type Visit = { signedIn?: boolean; method?: string; headers?: Record<string, string> };

function visit(host: string, path: string, { signedIn, method = 'GET', headers }: Visit = {}) {
  return proxy(
    new NextRequest(`https://${host}${path}`, {
      method,
      headers: {
        host,
        'accept-language': 'en',
        'x-forwarded-proto': 'https',
        'sec-fetch-dest': 'document',
        ...(signedIn ? { cookie: `cq_at=${TOKEN}` } : {}),
        ...headers,
      },
    }),
  );
}

/** What the proxy did, in one line. */
function outcome(response: Response): string {
  const location = response.headers.get('location');
  if (location) return `${response.status} ${location}`;
  const rewrite = response.headers.get('x-middleware-rewrite');
  if (rewrite) return `rewrite ${new URL(rewrite).pathname}`;
  return response.headers.get('x-middleware-next') === '1' ? 'served' : String(response.status);
}

const login = (path: string, locale = 'es') =>
  `307 https://${SHELL}/${locale}/login?next=${encodeURIComponent(path)}`;

beforeEach(() => vi.stubEnv('SITE_URL', 'https://neoqlick.com'));
afterEach(() => vi.unstubAllEnvs());

describe('the app host: address x signed in or out', () => {
  it.each<[string, string, string]>([
    // address, signed out, signed in
    ['/', `307 https://${SHELL}/en`, `307 https://${SHELL}/en`],
    ['/es', `307 https://${SHELL}/es/swipe/deck`, `307 https://${SHELL}/es/swipe/deck`],
    ['/es/', `307 https://${SHELL}/es/swipe/deck`, `307 https://${SHELL}/es/swipe/deck`],
    ['/es/swipe/deck', login('/es/swipe/deck'), 'served'],
    ['/es/swipe/deck?x=1', login('/es/swipe/deck?x=1'), 'served'],
    ['/es/swipe/live', login('/es/swipe/live'), 'served'],
    // Public on their app's own host, not here.
    ['/es/cruising/map', login('/es/cruising/map'), 'served'],
    ['/es/cruising/rules', login('/es/cruising/rules'), 'served'],
    ['/es/videochat', login('/es/videochat'), 'served'],
    ['/es/videochat/room', login('/es/videochat/room'), 'served'],
    // Its own pages, of no app; what the bar asks for answers for itself.
    ['/es/chats', login('/es/chats'), 'served'],
    ['/es/chats?app=swipe', login('/es/chats?app=swipe'), 'served'],
    ['/es/create', login('/es/create'), 'served'],
    ['/es/chats/api/counts', 'served', 'served'],
    ['/es/chatsy', 'served', 'served'],
    // What a page asks for answers for itself.
    ['/es/cruising/api/spots', 'served', 'served'],
    ['/es/swipe/og', 'served', 'served'],
    // A profile is its app's route; a name alone says no app, so it is the routes' 404.
    ['/es/cruising/members/ana_88', login('/es/cruising/members/ana_88'), 'served'],
    ['/ana_88', `307 https://${SHELL}/en/ana_88`, `307 https://${SHELL}/en/ana_88`],
    ['/es/ana_88', 'served', 'served'],
    // A short address goes to its app when only one has it, with its query (an older push).
    ['/es/deck', `307 https://${SHELL}/es/swipe/deck`, `307 https://${SHELL}/es/swipe/deck`],
    [
      '/es/map?x=1',
      `307 https://${SHELL}/es/cruising/map?x=1`,
      `307 https://${SHELL}/es/cruising/map?x=1`,
    ],
    [
      '/es/matches/m1/call',
      `307 https://${SHELL}/es/swipe/matches/m1/call`,
      `307 https://${SHELL}/es/swipe/matches/m1/call`,
    ],
    [
      '/pt-br/messages/c1',
      `307 https://${SHELL}/pt-br/cruising/messages/c1`,
      `307 https://${SHELL}/pt-br/cruising/messages/c1`,
    ],
    [
      '/es/favorites',
      `307 https://${SHELL}/es/cruising/favorites`,
      `307 https://${SHELL}/es/cruising/favorites`,
    ],
    [
      '/es/meetups',
      `307 https://${SHELL}/es/cruising/meetups`,
      `307 https://${SHELL}/es/cruising/meetups`,
    ],
    [
      '/es/room',
      `307 https://${SHELL}/es/videochat/room`,
      `307 https://${SHELL}/es/videochat/room`,
    ],
    [
      '/es/contacts',
      `307 https://${SHELL}/es/videochat/contacts`,
      `307 https://${SHELL}/es/videochat/contacts`,
    ],
    // One that two apps share says no app: the routes' 404.
    ['/es/notifications?view=winks', 'served', 'served'],
    ['/es/me/safety', 'served', 'served'],
    ['/es/rules', 'served', 'served'],
    // The other hosts' pages.
    ['/es/account', '307 https://account.neoqlick.com/es', '307 https://account.neoqlick.com/es'],
    [
      '/es/account/security?x=1',
      '307 https://account.neoqlick.com/es/security?x=1',
      '307 https://account.neoqlick.com/es/security?x=1',
    ],
    [
      '/es/reset-password?token=t',
      '307 https://account.neoqlick.com/es/reset-password?token=t',
      '307 https://account.neoqlick.com/es/reset-password?token=t',
    ],
    [
      '/es/register/confirm?token=t',
      '307 https://account.neoqlick.com/es/register/confirm?token=t',
      '307 https://account.neoqlick.com/es/register/confirm?token=t',
    ],
    ['/es/admin', '404', '404'],
    ['/es/admin/users', '404', '404'],
    ['/es/legal', '308 https://neoqlick.com/es/legal', '308 https://neoqlick.com/es/legal'],
    ['/es/terms', '308 https://neoqlick.com/es/terms', '308 https://neoqlick.com/es/terms'],
    [
      '/es/safety-contact?t=1',
      '308 https://neoqlick.com/es/safety-contact?t=1',
      '308 https://neoqlick.com/es/safety-contact?t=1',
    ],
    ['/es/auth/callback?code=a&state=b', 'served', 'served'],
    ['/es/auth/failed', 'served', 'served'],
    ['/ES/swipe/deck', `308 https://${SHELL}/es/swipe/deck`, `308 https://${SHELL}/es/swipe/deck`],
  ])('%s', async (path, signedOut, signedIn) => {
    expect(outcome(await visit(SHELL, path)), 'signed out').toBe(signedOut);
    expect(outcome(await visit(SHELL, path, { signedIn: true })), 'signed in').toBe(signedIn);
  });

  it('serves every page and every route handler of the three apps in the seven languages', async () => {
    for (const app of WEBAPPS) {
      for (const path of pagePaths(app)) {
        for (const locale of LOCALES) {
          const address = `/${locale}${path}`;
          expect(outcome(await visit(SHELL, address, { signedIn: true })), address).toBe('served');
          expect(outcome(await visit(SHELL, address)), address).toBe(login(address, locale));
        }
      }
      // A handler never sends its caller to a page unless it already did on the app's own host.
      for (const segment of handlerFolders(app)) {
        const here = outcome(await visit(SHELL, `/es/${app}/${segment}/x`));
        const there = outcome(await visit(`${app}.neoqlick.com`, `/es/${segment}/x`));
        expect(here === 'served', `${app}/${segment}`).toBe(there.startsWith('rewrite'));
      }
    }
  });

  it('has Chats and Create and no other page of its own', () => {
    expect(walk(join(APP_DIR, '(shell)'), /^page\.tsx$/, '').toSorted()).toEqual(
      SHELL_PAGES.map((page) => `/${page}`).toSorted(),
    );
  });

  it('knows every route handler folder of the apps, so none asks for a page of sign-in', () => {
    for (const app of WEBAPPS) {
      expect([...HANDLER_SEGMENTS[app]].toSorted(), app).toEqual(handlerFolders(app));
    }
  });

  it('knows the page folders that only one app has, from the routes, and no other', () => {
    const pages = (app: Webapp) =>
      readdirSync(join(process.cwd(), 'src/app/[locale]', app), { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && !HANDLER_SEGMENTS[app].includes(entry.name))
        .map((entry) => entry.name);
    for (const app of WEBAPPS) {
      const others = WEBAPPS.filter((other) => other !== app).flatMap(pages);
      const own = pages(app).filter(
        (name) => !others.includes(name) && !SHELL_PAGES.includes(name),
      );
      expect([...OWN_SEGMENTS[app]].toSorted(), app).toEqual(own.toSorted());
    }
  });

  it('takes the addresses of the two WebSockets, which are Nginx’s, for no page', async () => {
    for (const path of ['/swipe/ws', '/videochat/ws']) {
      expect(outcome(await visit(SHELL, path)), path).toBe('404');
      expect(outcome(await visit(SHELL, path, { signedIn: true })), path).toBe('404');
    }
  });

  it('moves a form post nowhere but where its address goes, and never signs it in as a page', async () => {
    const post = { method: 'POST', signedIn: true };
    expect(outcome(await visit(SHELL, '/es/swipe/deck', post))).toBe('served');
    expect(outcome(await visit(SHELL, '/es/admin/users', post))).toBe('404');
    expect(outcome(await visit(SHELL, '/es/matches', post))).toBe('served');
    expect(outcome(await visit(SHELL, '/es/account/security', post))).toBe(
      '307 https://account.neoqlick.com/es/security',
    );
  });
});

describe('the app host: signing in', () => {
  it('starts single sign-on as the client `app` and comes back to the page asked for', async () => {
    const asked = await visit(SHELL, '/es/cruising/map');
    const started = await visit(
      SHELL,
      asked.headers.get('location')!.slice(`https://${SHELL}`.length),
    );
    const target = new URL(started.headers.get('location')!);
    expect(target.origin).toBe('https://account.neoqlick.com');
    expect(target.pathname).toBe('/es/authorize');
    expect(target.searchParams.get('client')).toBe('app');
    const cookie = started.headers.get('set-cookie')!;
    expect(cookie).toMatch(/^cq_sso_/);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).not.toMatch(/Domain=/i);
    expect(returnTo(cookie)).toBe('/es/cruising/map');
  });

  it('drops a way back that is not a page of this host', async () => {
    for (const next of [
      'https://evil.example/es/swipe/deck',
      '//evil.example/es',
      '/es//evil.example',
      '/es/\\evil.example',
      '/en/swipe/deck',
      '/es/auth/callback',
    ]) {
      const started = await visit(SHELL, `/es/login?next=${encodeURIComponent(next)}`);
      expect(new URL(started.headers.get('location')!).host, next).toBe('account.neoqlick.com');
      expect(returnTo(started.headers.get('set-cookie')!), next).toBe('');
    }
  });

  it('is no open redirect: every redirect goes to a host of ours', async () => {
    const ours = [SHELL, 'neoqlick.com', 'account.neoqlick.com'];
    for (const path of [
      '//evil.example',
      '//evil.example/es',
      '/es//evil.example',
      '/ES//evil.example/x',
      '/es/account//evil.example',
      '/es/account/@evil.example',
      '/es/legal//evil.example',
      '/es/legal/..//evil.example',
      '/es/%5Cevil.example',
      '/es/swipe//evil.example',
      '/es/login?next=//evil.example',
      '/es/register?next=https://evil.example',
    ]) {
      for (const signedIn of [true, false]) {
        const location = (await visit(SHELL, path, { signedIn })).headers.get('location');
        if (location) expect(ours, `${path} -> ${location}`).toContain(new URL(location).host);
      }
    }
  });
});

describe('the app host is not for search', () => {
  it.each([
    ['/'],
    ['/es'],
    ['/es/swipe/deck'],
    ['/es/cruising/map'],
    ['/es/cruising/api/spots'],
    ['/es/login'],
    ['/es/admin'],
    ['/es/legal'],
    ['/es/nothing-here'],
  ])('says noindex on %s, signed in or out', async (path) => {
    for (const signedIn of [true, false]) {
      const response = await visit(SHELL, path, { signedIn });
      expect(response.headers.get('x-robots-tag'), String(signedIn)).toBe('noindex');
    }
  });

  it('says it too on what does not pass through the proxy (files, uploads)', async () => {
    for (const path of ['/robots.txt', '/neoqlick/favicon.ico', '/es/swipe/api/flash', '/es/x']) {
      expect((await configHeaders(SHELL, path))['X-Robots-Tag'], path).toBe('noindex');
    }
  });

  it('adds it to no public page of the other hosts', async () => {
    for (const [host, path] of [
      ['neoqlick.com', '/es'],
      ['cruising.neoqlick.com', '/es/map'],
      ['swipe.neoqlick.com', '/es'],
      ['videochat.neoqlick.com', '/es/rules'],
      ['account.neoqlick.com', '/es/login'],
    ] as const) {
      expect((await visit(host, path)).headers.get('x-robots-tag'), host).toBeNull();
      expect((await configHeaders(host, path))['X-Robots-Tag'], host).toBeUndefined();
    }
  });
});

describe('the app host: a page gets the policies of its app, never wider', () => {
  /** A policy without what changes in every answer: its nonce. */
  const policyOf = (response: Response) =>
    response.headers.get('content-security-policy')?.replaceAll(/'nonce-[^']+'/g, "'nonce'");

  it.each(WEBAPPS)('sends the pages of %s the policies its own host sends', async (app) => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('CSP_ENFORCE', 'true');
    const own = `${app}.neoqlick.com`;
    for (const path of pagePaths(app)) {
      const here = await visit(SHELL, `/es${path}`, { signedIn: true });
      const short = `/es${path.slice(app.length + 1)}`;
      const there = await visit(own, short, { signedIn: true });
      expect(policyOf(here), path).toContain("'strict-dynamic'");
      const same = policyOf(there)?.replaceAll(`https://${own}/`, `https://${SHELL}/`);
      expect(policyOf(here), path).toBe(same);
      expect((await configHeaders(SHELL, `/es${path}`))['Permissions-Policy'], path).toBe(
        (await configHeaders(own, short))['Permissions-Policy'],
      );
    }
  });

  it('lets the pages of Lives, and no page without calls, reach the media server', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('CSP_ENFORCE', 'true');
    vi.stubEnv('LIVEKIT_PUBLIC_URL', 'wss://rtc.neoqlick.com');
    const connect = async (host: string, path: string) => {
      const policy = policyOf(await visit(host, path, { signedIn: true })) ?? '';
      return /connect-src ([^;]+)/.exec(policy)![1]!.split(' ');
    };
    const media = ['wss://rtc.neoqlick.com', 'https://rtc.neoqlick.com'];
    for (const path of ['/live/go', '/live/0b0e8a0c-6a0e-4c5e-9d5e-1f0f5b1f2a3c']) {
      expect(await connect(SHELL, `/es/swipe${path}`), path).toEqual(expect.arrayContaining(media));
      expect(await connect('swipe.neoqlick.com', `/es${path}`), path).toEqual(
        expect.arrayContaining(media),
      );
    }
    for (const path of ['/es/chats', '/es/create', '/es/cruising/map']) {
      const allowed = await connect(SHELL, path);
      for (const origin of media) expect(allowed, path).not.toContain(origin);
    }
  });

  it('gives a page of no app the narrow ones: no camera, position, ads or map tiles', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('CSP_ENFORCE', 'true');
    for (const path of [
      '/es/auth/failed',
      '/es/login',
      '/es/nothing-here',
      '/es/chats',
      '/es/create',
    ]) {
      const policy = (await visit(SHELL, path, { signedIn: true })).headers.get(
        'content-security-policy',
      )!;
      expect(policy, path).not.toMatch(/openstreetmap|exoclick|magsrv/);
      const permissions = (await configHeaders(SHELL, path))['Permissions-Policy'];
      expect(permissions, path).toContain('camera=()');
      expect(permissions, path).toContain('microphone=()');
      expect(permissions, path).toContain('geolocation=()');
    }
    // One app's pages do not get another's.
    expect((await configHeaders(SHELL, '/es/cruising/map'))['Permissions-Policy']).toContain(
      'camera=()',
    );
    expect((await configHeaders(SHELL, '/es/videochat/room'))['Permissions-Policy']).toContain(
      'geolocation=()',
    );
  });

  it('lets the Swipe pages ask for the position on both hosts, and no other app’s', async () => {
    for (const [host, path] of [
      ['swipe.neoqlick.com', '/es/create'],
      [SHELL, '/es/swipe/create'],
      [SHELL, '/es/swipe/place/N1'],
    ] as const) {
      const permissions = (await configHeaders(host, path))['Permissions-Policy'];
      expect(permissions, `${host}${path}`).toContain('geolocation=(self)');
    }
    for (const [host, path] of [
      ['videochat.neoqlick.com', '/es/room'],
      ['account.neoqlick.com', '/es/profile'],
      [SHELL, '/es/videochat/room'],
    ] as const) {
      expect((await configHeaders(host, path))['Permissions-Policy'], path).toContain(
        'geolocation=()',
      );
    }
  });

  it('keeps a place page private and unindexed with the Flash pages’ referrer, and its tiles with none', async () => {
    for (const [host, path, referrer] of [
      ['swipe.neoqlick.com', '/es/place/N1', 'strict-origin'],
      [SHELL, '/es/swipe/place/N1', 'strict-origin'],
      ['swipe.neoqlick.com', '/es/place-tile/osm/15/1/2', 'no-referrer'],
      [SHELL, '/es/swipe/place-tile/osm/15/1/2', 'no-referrer'],
    ] as const) {
      const headers = await configHeaders(host, path);
      expect(headers['Cache-Control'], path).toBe('no-store, private');
      expect(headers['Referrer-Policy'], path).toBe(referrer);
      expect(headers['X-Robots-Tag'], path).toBe('noindex');
    }
  });

  it('lets the account host send a sign-in form on to the app host', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    const policy = (await visit('account.neoqlick.com', '/es/login')).headers.get(
      'content-security-policy',
    )!;
    expect(/form-action ([^;]+)/.exec(policy)?.[1]!.split(' ')).toContain(`https://${SHELL}`);
    // And the app host's own sign-out goes through the account host.
    const own = (await visit(SHELL, '/es/swipe/deck', { signedIn: true })).headers.get(
      'content-security-policy',
    )!;
    expect(/form-action ([^;]+)/.exec(own)?.[1]!.split(' ')).toContain(
      'https://account.neoqlick.com',
    );
  });
});

describe('the other hosts beside the app host', () => {
  it('still answers 404 to a name that is none of ours, whatever it starts with', async () => {
    for (const host of ['chats.neoqlick.com', 'app.x.neoqlick.com', 'apps.neoqlick.com']) {
      expect((await visit(host, '/es/swipe/deck')).status, host).toBe(404);
    }
  });

  it.each([
    ['cruising.neoqlick.com', '/es/map', 'rewrite /es/cruising/map'],
    ['swipe.neoqlick.com', '/es/swipe/deck', '308 https://swipe.neoqlick.com/es/deck'],
    ['neoqlick.com', '/es/swipe/deck', '308 https://swipe.neoqlick.com/es/deck'],
    ['account.neoqlick.com', '/es/swipe', '308 https://neoqlick.com/es/swipe'],
    ['cruising.neoqlick.com', '/es/app', 'rewrite /es/cruising/app'],
    // Chats and Create are the app host's: elsewhere those addresses are each host's own.
    // `chats` is no new member's name: an account that has it keeps its profile at the long route.
    ['swipe.neoqlick.com', '/es/chats', 'rewrite /es/swipe/chats'],
    [
      'swipe.neoqlick.com',
      '/es/people/chats',
      '307 https://swipe.neoqlick.com/es/login?next=%2Fes%2Fswipe%2Fpeople%2Fchats',
    ],
    ['swipe.neoqlick.com', '/es/chats/api/counts', 'rewrite /es/swipe/chats/api/counts'],
    ['neoqlick.com', '/es/chats', 'rewrite /es/neoqlick/chats'],
  ])('leaves %s%s as it was', async (host, path, expected) => {
    expect(outcome(await visit(host, path))).toBe(expected);
  });
});

/** The way back kept in a flow's cookie. */
function returnTo(cookie: string): string {
  const value = cookie.split(';')[0]!.split('=')[1]!;
  return (JSON.parse(Buffer.from(value, 'base64url').toString('utf8')) as { returnTo: string })
    .returnTo;
}

/** The headers `next.config.ts` sets on an address of a host, by Next.js's own matching. */
async function configHeaders(host: string, path: string): Promise<Record<string, string>> {
  const rules = (await nextConfig.headers?.()) ?? [];
  const request = { headers: { host } } as unknown as Parameters<typeof matchHas>[0];
  const found: Record<string, string> = {};
  for (const { source, has, missing, headers } of rules) {
    if (!getPathMatch(source, { strict: true, removeUnnamedParams: true })(path)) continue;
    if (!matchHas(request, {}, has, missing)) continue;
    // The last rule that sets a header wins.
    for (const { key, value } of headers) found[key] = value;
  }
  return found;
}

const APP_DIR = join(import.meta.dirname, 'app', '[locale]');

/** Every folder with a file of that name, as an address: groups dropped, params filled in. */
function walk(dir: string, file: RegExp, at: string): string[] {
  const entries: Dirent[] = readdirSync(dir, { withFileTypes: true });
  return [
    ...(entries.some((entry) => entry.isFile() && file.test(entry.name)) ? [at] : []),
    ...entries.flatMap((entry) => {
      if (!entry.isDirectory() || /^[@_]/.test(entry.name)) return [];
      const next = /^\(.*\)$/.test(entry.name)
        ? at
        : `${at}/${entry.name.replace(/^\[.*\]$/, 'some_one')}`;
      return walk(join(dir, entry.name), file, next);
    }),
  ];
}

function pagePaths(app: Webapp): string[] {
  const pages = walk(join(APP_DIR, app), /^page\.tsx$/, `/${app}`);
  expect(pages.length).toBeGreaterThan(10);
  return pages;
}

/** The first folder, under the app's, of each of its route handlers. */
function handlerFolders(app: Webapp): string[] {
  const routes = walk(join(APP_DIR, app), /^route\.tsx?$/, '');
  return [...new Set(routes.map((path) => path.split('/')[1]!))].toSorted();
}

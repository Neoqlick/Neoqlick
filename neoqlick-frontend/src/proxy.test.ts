import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import proxy from './proxy';
import { tileSrc } from './lib/swipe-places';

/** A browser's navigation to `path` on `host`, with its own Accept-Language. */
function visit(host: string, path: string, language = 'en') {
  return proxy(
    new NextRequest(`http://${host}${path}`, {
      headers: { host, 'accept-language': language, 'sec-fetch-dest': 'document' },
    }),
  );
}

beforeEach(() => vi.stubEnv('SITE_URL', 'https://neoqlick.com'));
afterEach(() => vi.unstubAllEnvs());

describe('proxy: languages per host', () => {
  it('redirects the four extra languages to English on the admin host (HTTP 308)', async () => {
    const admin = await visit('admin.neoqlick.com', '/de/users?x=1');
    expect(admin.status).toBe(308);
    expect(admin.headers.get('location')).toBe('http://admin.neoqlick.com/en/users?x=1');
  });

  it.each(['swipe.neoqlick.com', 'videochat.neoqlick.com'])(
    'serves %s in all seven languages, with no redirect',
    async (host) => {
      for (const locale of ['en', 'es', 'fr', 'de', 'it', 'pt', 'pt-br']) {
        const response = await visit(host, `/${locale}/rules`);
        expect(response.status, `${host} ${locale}`).toBe(200);
        expect(response.headers.get('location'), `${host} ${locale}`).toBeNull();
        const app = host.split('.')[0];
        expect(response.headers.get('x-middleware-rewrite'), `${host} ${locale}`).toContain(
          `/${locale}/${app}/rules`,
        );
      }
    },
  );

  it("serves Cruising's pages in its seven languages", async () => {
    const response = await visit('cruising.neoqlick.com', '/pt/rules');
    expect(response.headers.get('location')).toBeNull();
    expect(response.headers.get('x-middleware-rewrite')).toContain('/pt/cruising/rules');
    const brazilian = await visit('cruising.neoqlick.com', '/pt-br/rules');
    expect(brazilian.headers.get('location')).toBeNull();
    expect(brazilian.headers.get('x-middleware-rewrite')).toContain('/pt-br/cruising/rules');
  });

  it('writes the Brazilian language in lower case: /pt-BR is the same page, one permanent hop', async () => {
    const response = await visit('cruising.neoqlick.com', '/pt-BR/rules?x=1');
    expect(response.status).toBe(308);
    expect(response.headers.get('location')).toBe('http://cruising.neoqlick.com/pt-br/rules?x=1');
  });

  it.each(['/pt-BR', '/PT-BR', '/pt-BR/'])(
    'sends %s, with no page, to /pt-br in one hop',
    async (path) => {
      const response = await visit('cruising.neoqlick.com', path);
      expect(response.status).toBe(308);
      const target = new URL(response.headers.get('location') ?? '');
      expect(target.pathname === '/pt-br' || target.pathname === '/pt-br/').toBe(true);
    },
  );

  it('the NEXT_LOCALE cookie beats Accept-Language', async () => {
    const request = new NextRequest('http://cruising.neoqlick.com/', {
      headers: {
        host: 'cruising.neoqlick.com',
        'accept-language': 'pt-BR,pt;q=0.9',
        cookie: 'NEXT_LOCALE=fr',
      },
    });
    const response = await proxy(request);
    expect(new URL(response.headers.get('location') ?? 'http://x/').pathname).toBe('/fr');
  });

  it('leaves the body of a POST (a Server Action) unread for the page', async () => {
    const request = new NextRequest('http://cruising.neoqlick.com/pt-br/rules', {
      method: 'POST',
      body: 'a=1',
      headers: {
        host: 'cruising.neoqlick.com',
        'accept-language': 'pt-BR',
        'content-type': 'application/x-www-form-urlencoded',
      },
    });
    const response = await proxy(request);
    expect(response.status).toBe(200);
    expect(request.bodyUsed).toBe(false);
    expect(await request.text()).toBe('a=1');
  });

  it('sends /pt-br on the admin host to English', async () => {
    const admin = await visit('admin.neoqlick.com', '/pt-br/users');
    expect(admin.status).toBe(308);
    expect(admin.headers.get('location')).toBe('http://admin.neoqlick.com/en/users');
  });

  it("sends the portal's Cruising links to Cruising's host in their language", async () => {
    const response = await visit('neoqlick.com', '/de/cruising/map');
    expect(response.headers.get('location')).toBe('http://cruising.neoqlick.com/de/map');
  });

  it('serves the portal in seven languages', async () => {
    const response = await visit('neoqlick.com', '/pt/terms');
    expect(response.headers.get('location')).toBeNull();
    expect(response.headers.get('x-middleware-rewrite')).toContain('/pt/neoqlick/terms');
    const brazilian = await visit('neoqlick.com', '/pt-br/terms');
    expect(brazilian.headers.get('location')).toBeNull();
    expect(brazilian.headers.get('x-middleware-rewrite')).toContain('/pt-br/neoqlick/terms');
  });

  it('sends www to the apex and refuses a subdomain that is none of ours', async () => {
    const www = await visit('www.neoqlick.com', '/en/terms?x=1');
    expect(www.status).toBe(301);
    expect(www.headers.get('location')).toBe('http://neoqlick.com/en/terms?x=1');
    const unknown = await visit('stats.neoqlick.com', '/en');
    expect(unknown.status).toBe(404);
  });

  it('picks the visitor’s language among the host’s own', async () => {
    const cruising = await visit('cruising.neoqlick.com', '/', 'fr-FR,fr;q=0.9');
    expect(cruising.headers.get('location')).toMatch(/\/fr$/);
    // Swipe and Videochat speak French too.
    for (const host of ['swipe.neoqlick.com', 'videochat.neoqlick.com']) {
      const french = await visit(host, '/', 'fr-FR,fr;q=0.9');
      expect(french.headers.get('location'), host).toMatch(/\/fr$/);
      const portuguese = await visit(host, '/', 'pt-PT,pt;q=0.9');
      expect(portuguese.headers.get('location'), host).toMatch(/\/pt$/);
      // Brazil gets its own language, Portugal and the other Portuguese the European one.
      const brazilian = await visit(host, '/', 'pt-BR,pt;q=0.9,en;q=0.8');
      expect(brazilian.headers.get('location'), host).toMatch(/\/pt-br$/);
      const angolan = await visit(host, '/', 'pt-AO');
      expect(angolan.headers.get('location'), host).toMatch(/\/pt$/);
      const bare = await visit(host, '/', 'pt');
      expect(bare.headers.get('location'), host).toMatch(/\/pt$/);
    }
    const spanish = await visit('swipe.neoqlick.com', '/', 'es-ES,es;q=0.9');
    expect(spanish.headers.get('location')).toMatch(/\/es$/);
    // The admin host doesn't: English.
    const admin = await visit('admin.neoqlick.com', '/', 'fr-FR,fr;q=0.9');
    expect(admin.headers.get('location')).toMatch(/\/en$/);
    const adminBrazil = await visit('admin.neoqlick.com', '/', 'pt-BR');
    expect(adminBrazil.headers.get('location')).toMatch(/\/en$/);
    // The portal does.
    const portal = await visit('neoqlick.com', '/', 'fr-FR,fr;q=0.9');
    expect(portal.headers.get('location')).toMatch(/\/fr$/);
  });
});

describe('proxy: single sign-on through the account host ', () => {
  it('starts the flow from a client host’s sign-in page, with a host-only cookie', async () => {
    const response = await visit('cruising.neoqlick.com', '/fr/login?next=/fr/me');
    const location = new URL(response.headers.get('location')!);
    expect(location.origin).toBe('http://account.neoqlick.com');
    expect(location.pathname).toBe('/fr/authorize');
    expect(location.searchParams.get('client')).toBe('cruising');
    expect(location.searchParams.get('code_challenge_method')).toBe('S256');
    const cookie = response.headers.get('set-cookie') ?? '';
    expect(cookie).toMatch(/^cq_sso_[A-Za-z0-9_-]{16}=/);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=lax/i);
    expect(cookie).not.toMatch(/Domain=/i);
  });

  it('answers a Link’s prefetch of the sign-in page with nothing, so it never loops', async () => {
    const response = await proxy(
      new NextRequest('http://videochat.neoqlick.com/en/login?next=%2Fen%2Froom', {
        headers: { host: 'videochat.neoqlick.com', rsc: '1', 'next-router-prefetch': '1' },
      }),
    );
    expect(response.status).toBe(204);
    expect(response.headers.get('location')).toBeNull();
    expect(response.headers.get('set-cookie')).toBeNull();
  });

  it('sends the pages reached from emails to the account host, query kept', async () => {
    const response = await visit('neoqlick.com', '/es/reset-password?token=abc');
    expect(response.headers.get('location')).toBe(
      'http://account.neoqlick.com/es/reset-password?token=abc',
    );
  });

  it('serves the account pages at short addresses on the account host, in six languages', async () => {
    const response = await visit('account.neoqlick.com', '/de/privacy');
    // Signed out: the account's own sign-in page, coming back here.
    expect(response.headers.get('location')).toBe(
      'http://account.neoqlick.com/de/login?next=%2Fde%2Faccount%2Fprivacy',
    );
    const login = await visit('account.neoqlick.com', '/pt/login');
    expect(login.headers.get('location')).toBeNull();
  });

  it('serves the completion page behind a session, keeping where to go back to', async () => {
    const response = await visit('account.neoqlick.com', '/fr/complete?app=swipe');
    // Signed out: sign in first and come back to the account route, query kept.
    expect(response.headers.get('location')).toBe(
      'http://account.neoqlick.com/fr/login?next=%2Ffr%2Faccount%2Fcomplete%3Fapp%3Dswipe',
    );
  });
});

describe('proxy: the admin host', () => {
  it('rewrites its short addresses to the panel and signs in on its own page', async () => {
    const panel = await visit('admin.neoqlick.com', '/en/users', 'en');
    // Signed out: its own sign-in page, never single sign-on.
    expect(panel.headers.get('location')).toBe(
      'http://admin.neoqlick.com/en/login?next=%2Fen%2Fadmin%2Fusers',
    );
    const login = await visit('admin.neoqlick.com', '/en/login');
    expect(login.headers.get('location')).toBeNull();
    expect(login.headers.get('set-cookie')).toBeNull();
  });

  it('sends account recovery to the account host', async () => {
    const response = await visit('admin.neoqlick.com', '/es/forgot-password');
    expect(response.headers.get('location')).toBe('http://account.neoqlick.com/es/forgot-password');
  });
});

describe('proxy: Content Security Policy', () => {
  afterEach(() => vi.unstubAllEnvs());

  function page(host: string, path: string, headers: Record<string, string> = {}) {
    return proxy(
      new NextRequest(`http://${host}${path}`, {
        headers: { host, 'x-forwarded-proto': 'https', 'sec-fetch-dest': 'document', ...headers },
      }),
    );
  }

  /** The request headers the render will see (the override list the proxy answered). */
  function forwarded(response: Response): Record<string, string> {
    const names = response.headers.get('x-middleware-override-headers')?.split(',') ?? [];
    return Object.fromEntries(
      names.map((name) => [name, response.headers.get(`x-middleware-request-${name}`) ?? '']),
    );
  }

  it('sends nothing outside production', async () => {
    const response = await page('neoqlick.com', '/en');
    expect(response.headers.get('content-security-policy')).toBeNull();
  });

  it('reports the strict policy and hands its nonce to the render', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    const response = await page('neoqlick.com', '/en/terms', { 'x-nonce': 'forged' });
    const strict = response.headers.get('content-security-policy-report-only')!;
    const nonce = /'nonce-([^']+)'/.exec(strict)?.[1];
    expect(nonce).toMatch(/^[A-Za-z0-9+/]{22}==$/);
    const enforced = response.headers.get('content-security-policy');
    expect(enforced).toContain("'unsafe-inline'");
    // Next.js reads the nonce from this one, not from the forwarded header.
    expect(enforced).toContain(`script-src-nonce 'nonce-${nonce}'`);
    expect(response.headers.get('reporting-endpoints')).toBe(
      'csp="https://neoqlick.com/api/csp-report"',
    );
    const request = forwarded(response);
    expect(request['x-nonce']).toBe(nonce);
    expect(request['content-security-policy']).toBe(strict);
    // The visitor's own headers still reach the page.
    expect(request.host).toBe('neoqlick.com');
  });

  it('enforces it on an app host when CSP_ENFORCE is on, and keeps the rewrite', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('CSP_ENFORCE', 'true');
    const response = await page('videochat.neoqlick.com', '/en/rules');
    expect(response.headers.get('x-middleware-rewrite')).toContain('/en/videochat/rules');
    const policy = response.headers.get('content-security-policy')!;
    expect(policy).toContain("'strict-dynamic'");
    expect(policy).not.toContain("'unsafe-inline' https://challenges");
    expect(policy).toContain('https://videochat.neoqlick.com');
    expect(response.headers.get('content-security-policy-report-only')).toBeNull();
    expect(forwarded(response)['x-nonce']).toBe(/'nonce-([^']+)'/.exec(policy)?.[1]);
  });

  it('covers the account host: its nonce, and forms that go on to every client host', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('CSP_ENFORCE', 'true');
    const response = await page('account.neoqlick.com', '/fr/login');
    const policy = response.headers.get('content-security-policy')!;
    expect(forwarded(response)['x-nonce']).toBe(/'nonce-([^']+)'/.exec(policy)?.[1]);
    const formAction = /form-action ([^;]+)/.exec(policy)?.[1] ?? '';
    for (const origin of [
      'https://neoqlick.com',
      'https://account.neoqlick.com',
      'https://cruising.neoqlick.com',
    ]) {
      expect(formAction).toContain(origin);
    }
    // No remote images on the account host (no Markdown, no ads there).
    expect(/img-src ([^;]+)/.exec(policy)?.[1]).not.toContain('https:');
  });

  describe('the media server of a Cruising conversation call', () => {
    const connect = async (host: string, path: string) => {
      vi.stubEnv('NODE_ENV', 'production');
      vi.stubEnv('CSP_ENFORCE', 'true');
      vi.stubEnv('LIVEKIT_PUBLIC_URL', 'wss://rtc.neoqlick.com');
      const response = await page(host, path);
      const policy = response.headers.get('content-security-policy')!;
      return /connect-src ([^;]+)/.exec(policy)?.[1] ?? '';
    };

    it('reaches the SFU on the call page of its own host and of the app host', async () => {
      for (const [host, path] of [
        ['cruising.neoqlick.com', '/en/messages/7b2f6f39-7a43-4f0d-9e2c-5d3b1a9c1e11/call'],
        ['app.neoqlick.com', '/en/cruising/messages/7b2f6f39-7a43-4f0d-9e2c-5d3b1a9c1e11/call'],
      ] as const) {
        const sources = await connect(host, path);
        expect(sources, host).toContain('wss://rtc.neoqlick.com');
        expect(sources, host).toContain('https://rtc.neoqlick.com');
      }
    });

    it('does not reach it on any other Cruising path', async () => {
      for (const [host, path] of [
        ['cruising.neoqlick.com', '/en/messages/7b2f6f39-7a43-4f0d-9e2c-5d3b1a9c1e11'],
        ['cruising.neoqlick.com', '/en/map'],
        ['cruising.neoqlick.com', '/en/messages'],
        ['app.neoqlick.com', '/en/cruising/messages/7b2f6f39-7a43-4f0d-9e2c-5d3b1a9c1e11'],
      ] as const) {
        expect(await connect(host, path), `${host}${path}`).not.toContain('rtc.');
      }
    });
  });

  it('makes a new nonce for every response', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    const nonces = await Promise.all(
      [1, 2].map(async () => forwarded(await page('neoqlick.com', '/en'))['x-nonce']),
    );
    expect(nonces[0]).not.toBe(nonces[1]);
  });
});

describe("proxy: a member's profile is at <app host>/<username>", () => {
  const cruising = 'cruising.neoqlick.com';
  const rewrite = (response: Response) => response.headers.get('x-middleware-rewrite');

  /** A session that needs no refresh: the access token's `exp` is far away. */
  const token = `x.${Buffer.from(JSON.stringify({ exp: 4_000_000_000 })).toString('base64url')}.x`;

  /** A visit by someone signed in (or not), with a language, as a browser sends it. */
  function visitAs(
    path: string,
    { language = 'en', cookie = '', signedIn = true, dest = 'document' } = {},
    host = cruising,
  ) {
    const cookies = [signedIn ? `cq_at=${token}` : '', cookie].filter(Boolean).join('; ');
    return proxy(
      new NextRequest(`http://${host}${path}`, {
        headers: {
          host,
          'accept-language': language,
          ...(dest ? { 'sec-fetch-dest': dest } : {}),
          cookie: cookies,
        },
      }),
    );
  }

  it('serves /username as the profile route, in the language the host chooses', async () => {
    expect(rewrite(await visitAs('/pepe_88'))).toContain('/en/cruising/members/pepe_88');
    // Accept-Language, as the host's other addresses decide it ...
    const french = await visitAs('/pepe_88', { language: 'fr-FR,fr;q=0.9' });
    expect(rewrite(french)).toContain('/fr/cruising/members/pepe_88');
    // ... and the language cookie wins over it.
    const cookie = await visitAs('/pepe_88', {
      language: 'fr-FR,fr;q=0.9',
      cookie: 'NEXT_LOCALE=pt',
    });
    expect(rewrite(cookie)).toContain('/pt/cruising/members/pepe_88');
  });

  it('keeps the query on the rewrite and answers no redirect', async () => {
    const response = await visitAs('/pepe_88?from=wink');
    expect(response.headers.get('location')).toBeNull();
    expect(rewrite(response)).toContain('/en/cruising/members/pepe_88?from=wink');
  });

  it('sends a signed-out visitor to sign in, as the members page always did', async () => {
    const response = await visitAs('/pepe_88', { signedIn: false });
    const location = new URL(response.headers.get('location')!);
    expect(location.pathname).toBe('/en/login');
    // The way back is the route's address, which the old-address rule sends on to /pepe_88.
    expect(location.searchParams.get('next')).toBe('/en/cruising/members/pepe_88');
    const back = await visitAs('/en/cruising/members/pepe_88');
    expect(back.status).toBe(308);
    expect(back.headers.get('location')).toBe(`http://${cruising}/pepe_88`);
  });

  it('sends the old addresses to the short one for every language, query kept (HTTP 308)', async () => {
    for (const path of [
      '/en/members/pepe_88',
      '/es/members/pepe_88/',
      '/fr/cruising/members/pepe_88',
      '/pt/cruising/members/PEPE_88',
    ]) {
      const response = await visitAs(`${path}?x=1`);
      expect(response.status, path).toBe(308);
      expect(response.headers.get('location'), path).toBe(`http://${cruising}/pepe_88?x=1`);
    }
  });

  it('sends upper case and a trailing slash to the one lower-case address (HTTP 308)', async () => {
    for (const path of ['/Pepe_88', '/PEPE_88/', '/pepe_88/']) {
      const response = await visitAs(`${path}?x=1`);
      expect(response.status, path).toBe(308);
      expect(response.headers.get('location'), path).toBe(`http://${cruising}/pepe_88?x=1`);
    }
  });

  it('answers a name nobody has like any other: the page decides, the proxy knows nothing', async () => {
    const taken = await visitAs('/pepe_88');
    const nobody = await visitAs('/nobody_9');
    expect(nobody.status).toBe(taken.status);
    expect(rewrite(nobody)).toContain('/en/cruising/members/nobody_9');
  });

  it('keeps the page when the name is a page address, and the old address of such a profile', async () => {
    for (const page of ['/map', '/spots', '/login', '/notifications', '/members', '/robots']) {
      expect(rewrite(await visitAs(page)) ?? '', page).not.toContain('/members/');
    }
    // /map is the page: its address is the language redirect it has always had.
    expect((await visitAs('/map')).headers.get('location')).toBe(`http://${cruising}/en/map`);
    // An account that has such a name keeps its profile at the old address: no redirect.
    const old = await visitAs('/es/members/map');
    expect(old.headers.get('location')).toBeNull();
    expect(rewrite(old)).toContain('/es/cruising/members/map');
  });

  it('turns the language switcher’s /{locale}/name into the language cookie and /name (HTTP 307)', async () => {
    const response = await visitAs('/fr/pepe_88?x=1');
    expect(response.status).toBe(307);
    expect(response.headers.get('location')).toBe(`http://${cruising}/pepe_88?x=1`);
    expect(response.headers.get('set-cookie')).toMatch(/^NEXT_LOCALE=fr;/);
    // A page of the app is not a name.
    const page = await visitAs('/fr/map');
    expect(page.headers.get('location')).toBeNull();
    expect(rewrite(page)).toContain('/fr/cruising/map');
  });

  it('keeps the language of an address only for a person opening it, never for a prefetch', async () => {
    for (const path of ['/fr/pepe_88', '/es/members/pepe_88']) {
      const document = await visitAs(path);
      expect(document.headers.get('set-cookie'), path).toMatch(/^NEXT_LOCALE=(fr|es);/);
      expect(document.headers.get('set-cookie'), path).not.toMatch(/Max-Age|Expires/i);
      const direct = await visitAs(path, { dest: '' });
      expect(direct.headers.get('set-cookie'), path).toMatch(/^NEXT_LOCALE=/);
      const fetched = await visitAs(path, { dest: 'empty' });
      expect(fetched.status, path).toBeGreaterThanOrEqual(300);
      expect(fetched.headers.get('set-cookie'), path).toBeNull();
    }
  });

  it('never lets a redirect of the feature be cached, and keeps profiles out of search', async () => {
    for (const path of ['/fr/pepe_88', '/es/members/pepe_88', '/Pepe_88']) {
      const response = await visitAs(path);
      expect(response.headers.get('cache-control'), path).toBe('no-store');
      expect(response.headers.get('x-robots-tag'), path).toBe('noindex, nofollow');
    }
    expect((await visitAs('/pepe_88')).headers.get('x-robots-tag')).toBe('noindex, nofollow');
    expect((await visitAs('/pepe_88', { signedIn: false })).headers.get('x-robots-tag')).toBe(
      'noindex, nofollow',
    );
    expect((await visitAs('/en/map')).headers.get('x-robots-tag')).toBeNull();
  });

  it('leaves what is not a name alone: other characters, lengths and deeper paths', async () => {
    for (const path of ['/pe', '/a-b-c', '/pepe%2088', `/${'a'.repeat(21)}`, '/pepe_88/photos']) {
      const response = await visitAs(path);
      expect(`${response.headers.get('location')} ${rewrite(response)}`, path).not.toContain(
        '/members/',
      );
    }
  });

  it('is the app host only: the portal, the account host and the other apps have no such address', async () => {
    for (const host of ['neoqlick.com', 'account.neoqlick.com', 'videochat.neoqlick.com']) {
      const response = await visitAs('/pepe_88', {}, host);
      expect(response.headers.get('location'), host).toMatch(/\/en\/pepe_88$/);
    }
  });

  it('rewrites a place tile on swipe.neoqlick.com to its folder, and asks a signed-out visitor to sign in', async () => {
    const tile = tileSrc('/en', 'osm', { x: 16046, y: 12355 }, 'a'.repeat(24));
    const response = await visit('swipe.neoqlick.com', tile);
    // The return address is the rewritten one: the proxy saw the tile, as a folder of Swipe.
    expect(response.status).toBe(307);
    expect(response.headers.get('location')).toContain(
      encodeURIComponent('/en/swipe/place-tile/osm/15/16046/12355'),
    );
  });

  it('does not loop, and the matcher lets names through', async () => {
    const target = new URL((await visitAs('/en/members/pepe_88')).headers.get('location')!);
    const served = await visitAs(target.pathname);
    expect(served.headers.get('location')).toBeNull();
    const { config } = await import('./proxy');
    const matcher = new RegExp(`^${config.matcher[0]}$`);
    for (const path of ['/pepe_88', '/apiary', '/nextdoor', '/en/members/ana', '/map']) {
      expect(matcher.test(path), path).toBe(true);
    }
    const out = [
      '/api/stats',
      '/api',
      '/_next/static/x',
      '/robots.txt',
      '/en/cruising/api/media',
      '/es/swipe/api/flash',
    ];
    for (const path of out) expect(matcher.test(path), path).toBe(false);
    // A place's tiles, as the page writes them: rewritten to their folder on an app's own host. A path
    // with a dot never reaches the proxy, so a `.png` there is a 404 on swipe.neoqlick.com.
    const tile = tileSrc('/en', 'osm', { x: 16046, y: 12355 }, 'a'.repeat(24)).split('?')[0]!;
    expect(matcher.test(tile), tile).toBe(true);
    expect(matcher.test(`${tile}.png`), `${tile}.png`).toBe(false);
    // Only that exact path: its neighbours still pass through the proxy.
    for (const path of [
      '/es/swipe/api/flash/x',
      '/es/swipe/api',
      '/es/api/flash',
      '/xx/swipe/api/flash',
    ]) {
      expect(matcher.test(path), path).toBe(true);
    }
  });
});

describe("proxy: a person's profile on Swipe is at swipe.neoqlick.com/<username>", () => {
  const swipe = 'swipe.neoqlick.com';
  const rewrite = (response: Response) => response.headers.get('x-middleware-rewrite');
  const token = `x.${Buffer.from(JSON.stringify({ exp: 4_000_000_000 })).toString('base64url')}.x`;

  function visitSwipe(path: string, { language = 'en', signedIn = true, dest = 'document' } = {}) {
    return proxy(
      new NextRequest(`http://${swipe}${path}`, {
        headers: {
          host: swipe,
          'accept-language': language,
          'sec-fetch-dest': dest,
          cookie: signedIn ? `cq_at=${token}` : '',
        },
      }),
    );
  }

  it('serves /username as the people route of Swipe, in the visitor’s language', async () => {
    expect(rewrite(await visitSwipe('/pepe_88'))).toContain('/en/swipe/people/pepe_88');
    const spanish = await visitSwipe('/pepe_88', { language: 'es-ES,es;q=0.9' });
    expect(rewrite(spanish)).toContain('/es/swipe/people/pepe_88');
    const french = await visitSwipe('/pepe_88', { language: 'fr-FR,fr;q=0.9' });
    expect(rewrite(french)).toContain('/fr/swipe/people/pepe_88');
  });

  it('keeps the profile out of search, and sends a signed-out visitor to sign in first', async () => {
    expect((await visitSwipe('/pepe_88')).headers.get('x-robots-tag')).toBe('noindex, nofollow');
    const response = await visitSwipe('/pepe_88', { signedIn: false });
    const location = new URL(response.headers.get('location')!);
    expect(location.pathname).toBe('/en/login');
    expect(location.searchParams.get('next')).toBe('/en/swipe/people/pepe_88');
  });

  it('sends the long address and upper case to the short one (HTTP 308)', async () => {
    for (const path of ['/en/people/Pepe_88', '/es/swipe/people/pepe_88/', '/Pepe_88']) {
      const response = await visitSwipe(path);
      expect(response.status, path).toBe(308);
      expect(response.headers.get('location'), path).toBe(`http://${swipe}/pepe_88`);
    }
  });

  it("keeps Swipe's own pages, which no profile can take", async () => {
    for (const page of [
      '/deck',
      '/matches',
      '/photos',
      '/me',
      '/img',
      '/people',
      '/rules',
      '/takedown',
    ]) {
      expect(rewrite(await visitSwipe(page)) ?? '', page).not.toContain('/people/');
    }
    expect(rewrite(await visitSwipe('/en/deck'))).toContain('/en/swipe/deck');
  });

  it('serves My profile and its sections as pages of Swipe, signed in only', async () => {
    for (const [path, page] of [
      ['/en/me', '/en/swipe/me'],
      ['/es/me/privacy', '/es/swipe/me/privacy'],
      ['/en/me/blocked', '/en/swipe/me/blocked'],
      ['/en/photos', '/en/swipe/photos'],
    ] as const) {
      expect(rewrite(await visitSwipe(path)), path).toContain(page);
      const signedOut = await visitSwipe(path, { signedIn: false });
      const location = new URL(signedOut.headers.get('location')!);
      expect(location.pathname, path).toBe(`/${path.slice(1, 3)}/login`);
      expect(location.searchParams.get('next'), path).toBe(page);
    }
  });
});

describe('Videochat: My profile', () => {
  const videochat = 'videochat.neoqlick.com';
  const visit = (path: string, signedIn: boolean) =>
    proxy(
      new NextRequest(`http://${videochat}${path}`, {
        headers: {
          host: videochat,
          'sec-fetch-dest': 'document',
          ...(signedIn ? { cookie: 'cq_at=token' } : {}),
        },
      }),
    );

  it('serves the home and its sections as pages of the app, signed in only', async () => {
    for (const [path, page] of [
      ['/en/me', '/en/videochat/me'],
      ['/es/me/privacy', '/es/videochat/me/privacy'],
      ['/en/me/blocked', '/en/videochat/me/blocked'],
    ] as const) {
      expect((await visit(path, true)).headers.get('x-middleware-rewrite'), path).toContain(page);
      const signedOut = await visit(path, false);
      const location = new URL(signedOut.headers.get('location')!);
      expect(location.pathname, path).toBe(`/${path.slice(1, 3)}/login`);
      expect(location.searchParams.get('next'), path).toBe(page);
    }
  });

  it('keeps the old address a page of the app, which sends to the new one', async () => {
    expect((await visit('/es/settings', true)).headers.get('x-middleware-rewrite')).toContain(
      '/es/videochat/settings',
    );
  });
});

describe('the notification centre on the apps’ hosts', () => {
  const visit = (host: string, path: string, signedIn = true, dest = 'document') =>
    proxy(
      new NextRequest(`http://${host}${path}`, {
        headers: {
          host,
          'sec-fetch-dest': dest,
          ...(signedIn ? { cookie: 'cq_at=token' } : {}),
        },
      }),
    );

  it.each(['cruising', 'swipe', 'videochat'])(
    'serves /notifications of %s as its own page, signed in only, and never indexed by a sign-in loop',
    async (app) => {
      const host = `${app}.neoqlick.com`;
      const page = `/en/${app}/notifications`;
      expect(
        (await visit(host, '/en/notifications')).headers.get('x-middleware-rewrite'),
      ).toContain(page);
      const signedOut = await visit(host, '/en/notifications', false);
      const location = new URL(signedOut.headers.get('location')!);
      expect(location.pathname).toBe('/en/login');
      expect(location.searchParams.get('next')).toBe(page);
    },
  );

  it.each(['cruising', 'swipe', 'videochat', 'account'])(
    'serves the bell’s route handler of %s from its own folder, and never a root /api path',
    async (app) => {
      const host = `${app}.neoqlick.com`;
      const handler = await visit(host, '/en/api/notifications', true, 'empty');
      expect(handler.headers.get('x-middleware-rewrite')).toContain(`/en/${app}/api/notifications`);
      // The proxy's matcher leaves a root /api path alone: no session refresh, no host routing.
      const root = await visit(host, '/api/notifications', true, 'empty');
      expect(root.headers.get('x-middleware-rewrite') ?? '').not.toContain('/api/notifications');
    },
  );
});

describe('proxy: permanent moves answer 308', () => {
  it.each([
    [
      'an old app-named address on the app’s host',
      'cruising.neoqlick.com',
      '/es/cruising/places',
      'http://cruising.neoqlick.com/es/places',
    ],
    [
      'an app’s page on the portal',
      'neoqlick.com',
      '/es/cruising',
      'http://cruising.neoqlick.com/es',
    ],
    [
      'an old folder address on the portal',
      'neoqlick.com',
      '/es/neoqlick/terms',
      'http://neoqlick.com/es/terms',
    ],
    [
      'another app’s page on an app host',
      'cruising.neoqlick.com',
      '/es/swipe',
      'http://neoqlick.com/es/swipe',
    ],
    [
      'an old folder address on the account host',
      'account.neoqlick.com',
      '/es/account/security',
      'http://account.neoqlick.com/es/security',
    ],
    [
      'an old folder address on the admin host',
      'admin.neoqlick.com',
      '/es/admin/users',
      'http://admin.neoqlick.com/es/users',
    ],
  ])('%s', async (_name, host, path, to) => {
    const response = await visit(host, path);
    expect(response.status).toBe(308);
    expect(response.headers.get('location')).toBe(to);
  });

  it('writes the language in capitals in lower case, with no cookie and the query kept', async () => {
    const response = await visit('cruising.neoqlick.com', '/ES/places?x=1');
    expect(response.status).toBe(308);
    expect(response.headers.get('location')).toBe('http://cruising.neoqlick.com/es/places?x=1');
    expect(response.headers.get('set-cookie')).toBeNull();
  });

  it('takes one move, not two, for a capital language the host does not speak', async () => {
    const response = await visit('admin.neoqlick.com', '/FR/users?x=1');
    expect(response.status).toBe(308);
    expect(response.headers.get('location')).toBe('http://admin.neoqlick.com/en/users?x=1');
  });

  it.each(['register', 'forgot-password', 'reset-password', 'confirm-email'])(
    'keeps 307 for the admin host’s %s, which goes to the account host only while it does single sign-on',
    async (page) => {
      const response = await visit('admin.neoqlick.com', `/es/${page}`);
      expect(response.status).toBe(307);
      expect(response.headers.get('location')).toBe(`http://account.neoqlick.com/es/${page}`);
    },
  );

  it('leaves a single capital segment to the profile route, which is not a permanent move', async () => {
    const response = await visit('cruising.neoqlick.com', '/ES');
    expect(response.status).toBe(307);
  });

  it('keeps 307 for what depends on the visitor: the language negotiation of the root', async () => {
    const response = await visit('cruising.neoqlick.com', '/', 'fr-FR,fr;q=0.9');
    expect(response.status).toBe(307);
  });
});

describe('proxy: a session to renew', () => {
  afterEach(() => vi.unstubAllGlobals());

  const renew = (status: number) => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(Response.json({}, { status }))),
    );
    return proxy(
      new NextRequest('http://swipe.neoqlick.com/en/deck', {
        headers: { host: 'swipe.neoqlick.com', cookie: 'cq_rt=old-token' },
      }),
    );
  };

  it('deletes the cookies when the API says that the session is over', async () => {
    const response = await renew(401);
    expect(response.headers.get('location')).toContain('/login');
    expect(response.headers.get('set-cookie')).toMatch(/cq_rt=;/);
  });

  it.each([429, 502, 503])('keeps the cookies when the API answers %i', async (status) => {
    const response = await renew(status);
    expect(response.headers.get('location')).toContain('/login');
    expect(response.headers.get('set-cookie') ?? '').not.toContain('cq_rt');
  });
});

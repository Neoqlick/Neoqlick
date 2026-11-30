import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import proxy from './proxy';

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
  it('redirects Cruising-only languages to English on the admin host and the other apps (308)', async () => {
    const admin = await visit('admin.neoqlick.com', '/de/users?x=1');
    expect(admin.status).toBe(308);
    expect(admin.headers.get('location')).toBe('http://admin.neoqlick.com/en/users?x=1');
    const response = await visit('swipe.neoqlick.com', '/it/rules');
    expect(response.status).toBe(308);
    expect(response.headers.get('location')).toBe('http://swipe.neoqlick.com/en/rules');
  });

  it("serves Cruising's pages in its six languages", async () => {
    const response = await visit('cruising.neoqlick.com', '/pt/rules');
    expect(response.headers.get('location')).toBeNull();
    expect(response.headers.get('x-middleware-rewrite')).toContain('/pt/cruising/rules');
  });

  it("sends the portal's Cruising links to Cruising's host in their language", async () => {
    const response = await visit('neoqlick.com', '/de/cruising/map');
    expect(response.headers.get('location')).toBe('http://cruising.neoqlick.com/de/map');
  });

  it('serves the portal in six languages', async () => {
    const response = await visit('neoqlick.com', '/pt/terms');
    expect(response.headers.get('location')).toBeNull();
    expect(response.headers.get('x-middleware-rewrite')).toContain('/pt/neoqlick/terms');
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
    // Swipe doesn't speak French: English.
    const swipe = await visit('swipe.neoqlick.com', '/', 'fr-FR,fr;q=0.9');
    expect(swipe.headers.get('location')).toMatch(/\/en$/);
    const spanish = await visit('swipe.neoqlick.com', '/', 'es-ES,es;q=0.9');
    expect(spanish.headers.get('location')).toMatch(/\/es$/);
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

describe('proxy: Content Security Policy (architecture 6.4)', () => {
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

  it('makes a new nonce for every response', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    const nonces = await Promise.all(
      [1, 2].map(async () => forwarded(await page('neoqlick.com', '/en'))['x-nonce']),
    );
    expect(nonces[0]).not.toBe(nonces[1]);
  });
});

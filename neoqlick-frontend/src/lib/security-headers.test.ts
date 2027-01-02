import { getScriptNonceFromHeaders } from 'next/dist/server/app-render/get-script-nonce-from-header';
import { describe, expect, it } from 'vitest';
import {
  cspHeaders,
  isCruisingCallPath,
  makeNonce,
  permissionsPolicy,
  previousCsp,
  securityHeaders,
  strictCsp,
  type CspContext,
} from './security-headers';
import { EXOCLICK_HOSTS } from './videochat-ads';
import { WEBAPPS } from './webapps';

const SITE = ['https://neoqlick.com', ...WEBAPPS.map((app) => `https://${app}.neoqlick.com`)];

function context(app: string | null, extra: Partial<CspContext> = {}): CspContext {
  return {
    app,
    origin: app ? `https://${app}.neoqlick.com` : 'https://neoqlick.com',
    siteOrigins: SITE,
    ...extra,
  };
}

/** `{ 'script-src': ['self', …] }` from a policy. */
function parse(policy: string): Record<string, string[]> {
  return Object.fromEntries(
    policy.split('; ').map((directive) => {
      const [name, ...values] = directive.split(' ');
      return [name!, values];
    }),
  );
}

describe('strictCsp', () => {
  const NONCE = 'bm9uY2Vub25jZW5vbmNlMQ==';

  it('allows scripts only with the nonce and what they load, on every host', () => {
    for (const app of [null, ...WEBAPPS, 'account']) {
      const policy = parse(strictCsp(context(app), NONCE));
      expect(policy['script-src']).toContain(`'nonce-${NONCE}'`);
      expect(policy['script-src']).toContain("'strict-dynamic'");
      expect(policy['script-src']).not.toContain("'unsafe-inline'");
      expect(policy['script-src']).not.toContain("'unsafe-eval'");
      expect(policy['object-src']).toEqual(["'none'"]);
      expect(policy['base-uri']).toEqual(["'self'"]);
      expect(policy['frame-ancestors']).toEqual(["'none'"]);
      expect(policy['worker-src']).toEqual(["'self'"]);
      expect(policy['upgrade-insecure-requests']).toEqual([]);
      expect(policy['report-uri']).toEqual(['/api/csp-report']);
      expect(policy['report-to']).toEqual(['csp']);
      expect(policy['form-action']).toEqual(["'self'", ...SITE]);
      expect(policy['connect-src']).toEqual(
        expect.arrayContaining(["'self'", 'https://challenges.cloudflare.com']),
      );
      expect(policy['frame-src']).toEqual(
        expect.arrayContaining(["'self'", 'https://challenges.cloudflare.com']),
      );
    }
  });

  it('lets only the hosts with ads frame ExoClick, and never run its code in the page', () => {
    const ads = /magsrv|exoclick|exosrv|exdynsrv|realsrv/;
    for (const app of ['videochat', 'swipe']) {
      const policy = parse(strictCsp(context(app), NONCE));
      expect(policy['frame-src']).toEqual(expect.arrayContaining(EXOCLICK_HOSTS));
      for (const directive of ['script-src', 'connect-src', 'img-src']) {
        expect(policy[directive]!.join(' ')).not.toMatch(ads);
      }
      expect(policy['img-src']).not.toContain('https:');
      expect(policy['script-src-attr']).toBeUndefined();
      const previous = parse(previousCsp(context(app), NONCE));
      expect(previous['script-src']!.join(' ')).not.toMatch(ads);
      expect(previous['connect-src']!.join(' ')).not.toMatch(ads);
    }
    for (const app of [null, 'cruising', 'account', 'portal', 'admin']) {
      expect(strictCsp(context(app), NONCE)).not.toContain('exoclick');
      expect(parse(strictCsp(context(app), NONCE))['script-src-attr']).toBeUndefined();
    }
  });

  it('keeps images minimal: remote ones only where ads show, the map tiles on Cruising', () => {
    expect(parse(strictCsp(context('cruising'), NONCE))['img-src']).toEqual([
      "'self'",
      'data:',
      'blob:',
      'https://tile.openstreetmap.org',
    ]);
    for (const app of [null, 'account', 'portal', 'admin']) {
      expect(parse(strictCsp(context(app), NONCE))['img-src']).toEqual([
        "'self'",
        'data:',
        'blob:',
      ]);
    }
  });

  it('lets the call apps, and nobody else, reach the media server', () => {
    const media = 'wss://rtc.neoqlick.com';
    const connect = (app: string) =>
      parse(strictCsp(context(app, { media }), NONCE))['connect-src'];
    for (const app of ['swipe', 'videochat']) {
      expect(connect(app)).toContain(media);
      expect(connect(app)).toContain('https://rtc.neoqlick.com');
    }
    for (const app of ['cruising', 'portal', 'account', 'admin']) {
      expect(connect(app)!.join(' ')).not.toContain('rtc.');
    }
  });

  it('lets Cruising reach the media server on its conversation call page alone', () => {
    const media = 'wss://rtc.neoqlick.com';
    const connect = (extra: Partial<CspContext>) =>
      parse(strictCsp(context('cruising', { media, ...extra }), NONCE))['connect-src']!.join(' ');
    expect(connect({ call: true })).toContain(media);
    expect(connect({ call: true })).toContain('https://rtc.neoqlick.com');
    expect(connect({})).not.toContain('rtc.');
    expect(connect({ call: false })).not.toContain('rtc.');
    // The flag is no way in for a host that has no calls.
    for (const app of ['portal', 'account', 'admin']) {
      const sources = parse(strictCsp(context(app, { media, call: true }), NONCE))['connect-src'];
      expect(sources!.join(' '), app).not.toContain('rtc.');
    }
  });

  it('adds sockets on another origin, and upgrades requests only over HTTPS', () => {
    const local = context('videochat', {
      origin: 'http://videochat.localhost:3000',
      sockets: ['ws://localhost:4000'],
    });
    const policy = parse(strictCsp(local, NONCE));
    expect(policy['connect-src']).toContain('ws://localhost:4000');
    expect(policy['upgrade-insecure-requests']).toBeUndefined();
  });
});

describe('previousCsp', () => {
  it('keeps inline scripts but everything else of the strict policy', () => {
    const policy = parse(previousCsp(context('cruising'), 'abc'));
    expect(policy['script-src']).toEqual([
      "'self'",
      "'unsafe-inline'",
      'https://challenges.cloudflare.com',
    ]);
    expect(policy['frame-ancestors']).toEqual(["'none'"]);
    expect(policy['report-uri']).toBeUndefined();
  });

  it('carries the nonce where Next.js looks first, outside `script-src`', () => {
    const nonce = makeNonce();
    // Next.js' own lookup, on the response headers it copies over the request's.
    for (const app of [null, ...WEBAPPS, 'account', 'admin']) {
      for (const enforce of [true, false]) {
        const sent = Object.fromEntries(
          Object.entries(cspHeaders(context(app), nonce, enforce)).map(([name, value]) => [
            name.toLowerCase(),
            value,
          ]),
        );
        expect(getScriptNonceFromHeaders(sent)).toBe(nonce);
      }
    }
    expect(parse(previousCsp(context(null), nonce))['script-src']).not.toContain(
      `'nonce-${nonce}'`,
    );
  });
});

describe('cspHeaders', () => {
  it('reports the strict policy while the previous one is enforced', () => {
    const headers = cspHeaders(context(null), 'abc', false);
    expect(headers['Content-Security-Policy']).toContain("'unsafe-inline'");
    expect(headers['Content-Security-Policy-Report-Only']).toContain("'nonce-abc'");
    expect(headers['Reporting-Endpoints']).toBe('csp="https://neoqlick.com/api/csp-report"');
  });

  it('enforces the strict policy alone when switched on', () => {
    const headers = cspHeaders(context('videochat'), 'abc', true);
    expect(headers['Content-Security-Policy']).toContain("'nonce-abc'");
    expect(headers['Content-Security-Policy']).not.toContain("'unsafe-inline' https://challenges");
    expect(headers['Content-Security-Policy-Report-Only']).toBeUndefined();
    expect(headers['Reporting-Endpoints']).toBe(
      'csp="https://videochat.neoqlick.com/api/csp-report"',
    );
  });
});

describe('makeNonce', () => {
  it('is 16 random bytes in base64, new every time', () => {
    const a = makeNonce();
    expect(a).toMatch(/^[A-Za-z0-9+/]{22}==$/);
    expect(makeNonce()).not.toBe(a);
  });
});

describe('isCruisingCallPath', () => {
  it('is the call page of a conversation, on its own host and on the app host', () => {
    for (const path of [
      '/en/messages/7b2f6f39/call',
      '/pt-br/messages/7b2f6f39/call/',
      '/es/cruising/messages/7b2f6f39/call',
    ]) {
      expect(isCruisingCallPath(path), path).toBe(true);
    }
  });

  it('is no other path of Cruising', () => {
    for (const path of [
      '/en/messages/7b2f6f39',
      '/en/messages',
      '/en/map',
      '/en/messages/7b2f6f39/call/extra',
      '/en/cruising/messages/7b2f6f39',
      '/en/matches/7b2f6f39/call',
      '/en/cruising/map/messages/7b2f6f39/call',
    ]) {
      expect(isCruisingCallPath(path), path).toBe(false);
    }
  });
});

describe('permissionsPolicy', () => {
  const policy = (app: string | null) =>
    Object.fromEntries(
      permissionsPolicy(app)
        .split(', ')
        .map((entry) => entry.split('=')),
    );

  it('turns screen sharing off on every host', () => {
    for (const app of [null, ...WEBAPPS, 'account', 'portal', 'admin']) {
      expect(policy(app)['display-capture']).toBe('()');
    }
  });

  it('lets only the calling and live apps use the camera and the microphone', () => {
    expect(policy('videochat')).toMatchObject({
      camera: '(self)',
      microphone: '(self)',
      geolocation: '()',
    });
    expect(policy('swipe')).toMatchObject({ camera: '(self)', microphone: '(self)' });
  });

  it('lets only Cruising and Swipe locate the device', () => {
    expect(policy('cruising')).toMatchObject({ geolocation: '(self)', camera: '()' });
    expect(policy('swipe').geolocation).toBe('(self)');
    for (const app of [null, 'videochat', 'account', 'portal', 'admin']) {
      expect(policy(app).geolocation, String(app)).toBe('()');
    }
  });

  it('gives Cruising the camera and the microphone on its call page only, and nothing else changes', () => {
    const asked = (app: string | null, callPage: boolean) =>
      Object.fromEntries(
        permissionsPolicy(app, callPage)
          .split(', ')
          .map((entry) => entry.split('=')),
      );
    const plain = policy('cruising');
    const call = asked('cruising', true);
    expect(call).toMatchObject({ camera: '(self)', microphone: '(self)' });
    expect({ ...call, camera: '()', microphone: '()' }).toEqual(plain);
    expect(call['display-capture']).toBe('()');
    // The flag means nothing where there are no calls.
    for (const app of [null, 'account', 'portal', 'admin']) {
      expect(asked(app, true)).toEqual(policy(app));
    }
    expect(asked('swipe', true)).toEqual(policy('swipe'));
  });

  it('gives Swipe no map origin for it: the position list is not the map list', () => {
    const context = {
      app: 'swipe',
      origin: 'https://swipe.neoqlick.com',
      siteOrigins: [],
    };
    expect(strictCsp(context, 'n')).not.toContain('openstreetmap');
    expect(previousCsp(context, 'n')).not.toContain('openstreetmap');
    expect(strictCsp({ ...context, app: 'cruising' }, 'n')).toContain('openstreetmap');
  });

  it('turns everything off elsewhere but passkeys', () => {
    for (const app of [null, 'account', 'portal', 'admin']) {
      const entries = policy(app);
      expect(entries['publickey-credentials-get']).toBe('(self)');
      expect(entries['publickey-credentials-create']).toBe('(self)');
      const others = Object.entries(entries).filter(([name]) => !name.startsWith('publickey'));
      expect(others.every(([, value]) => value === '()')).toBe(true);
    }
  });
});

describe('securityHeaders', () => {
  it('sends HSTS with subdomains (no preload) in production only', () => {
    const production = Object.fromEntries(
      securityHeaders(null, true).map(({ key, value }) => [key, value]),
    );
    expect(production).toMatchObject({
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
      'X-Frame-Options': 'DENY',
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
    });
    expect(production['Strict-Transport-Security']).not.toContain('preload');
    expect(securityHeaders(null, false).map(({ key }) => key)).not.toContain(
      'Strict-Transport-Security',
    );
  });

  it('gives the camera to the call page of a Cruising conversation, and to no other of its paths', async () => {
    const { default: nextConfig } = await import('../../next.config');
    const rules = (await nextConfig.headers?.()) ?? [];
    const policyOf = (rule: { headers: Array<{ key: string; value: string }> }) =>
      rule.headers.find(({ key }) => key === 'Permissions-Policy')?.value;
    const hostOf = (rule: { has?: Array<{ type: string; value?: string }> }) =>
      rule.has?.find(({ type }) => type === 'host')?.value;
    const call = rules.filter((rule) => rule.source.endsWith('/messages/:id/call'));
    expect(call.map((rule) => rule.source).sort()).toEqual([
      '/:locale/cruising/messages/:id/call',
      '/:locale/messages/:id/call',
    ]);
    for (const rule of call) {
      expect(policyOf(rule)).toBe(permissionsPolicy('cruising', true));
      expect(policyOf(rule)).toContain('camera=(self)');
      expect(policyOf(rule)).toContain('display-capture=()');
      // Every rule that sets the policy for Cruising before this one is overridden by it.
      const at = rules.indexOf(rule);
      const wider = rules.slice(0, at).filter((other) => policyOf(other) !== undefined);
      expect(wider.length).toBeGreaterThan(0);
    }
    expect(hostOf(call.find((rule) => rule.source === '/:locale/messages/:id/call')!)).toBe(
      'cruising\\..+',
    );
    // The rest of Cruising (own host and app host folder) still has both off.
    for (const rule of rules.filter((other) => !call.includes(other))) {
      const value = policyOf(rule);
      if (value && hostOf(rule)?.startsWith('cruising')) expect(value).toContain('camera=()');
      if (value && rule.source === '/:locale/cruising/:path*') expect(value).toContain('camera=()');
    }
  });

  it('never caches or indexes the inbox, on the account host or without single sign-on', async () => {
    const { default: nextConfig } = await import('../../next.config');
    const rules = (await nextConfig.headers?.()) ?? [];
    for (const source of ['/:locale/account/inbox', '/:locale/inbox']) {
      const rule = rules.find((candidate) => candidate.source === source);
      expect(rule, source).toBeDefined();
      const headers = Object.fromEntries(rule!.headers.map(({ key, value }) => [key, value]));
      expect(headers).toMatchObject({
        'Cache-Control': 'no-store, private',
        'X-Robots-Tag': 'noindex',
      });
    }
  });

  it('never caches or indexes the linked profiles page, on the account host or without single sign-on', async () => {
    const { default: nextConfig } = await import('../../next.config');
    const rules = (await nextConfig.headers?.()) ?? [];
    for (const source of ['/:locale/account/linked-profiles', '/:locale/linked-profiles']) {
      const rule = rules.find((candidate) => candidate.source === source);
      expect(rule, source).toBeDefined();
      const headers = Object.fromEntries(rule!.headers.map(({ key, value }) => [key, value]));
      expect(headers).toMatchObject({
        'Cache-Control': 'no-store, private',
        'X-Robots-Tag': 'noindex',
      });
    }
  });

  it('never caches or indexes the composer, My Flashes and the upload route, on either address', async () => {
    const { default: nextConfig } = await import('../../next.config');
    const rules = (await nextConfig.headers?.()) ?? [];
    for (const source of [
      '/:locale/swipe/create',
      '/:locale/create',
      '/:locale/swipe/my-flashes',
      '/:locale/my-flashes',
      '/:locale/swipe/api/flash',
    ]) {
      const rule = rules.find((one) => one.source === source);
      expect(rule, source).toBeDefined();
      const headers = Object.fromEntries(rule!.headers.map(({ key, value }) => [key, value]));
      expect(headers).toMatchObject({
        'Cache-Control': 'no-store, private',
        'X-Robots-Tag': 'noindex',
      });
    }
  });

  it('sets no-store + strict-origin on Flash viewer routes and no-referrer on Flash file routes', async () => {
    const { default: nextConfig } = await import('../../next.config');
    const rules = (await nextConfig.headers?.()) ?? [];
    const bySource = new Map(
      rules.map((rule) => [
        rule.source,
        Object.fromEntries(rule.headers.map(({ key, value }) => [key, value])),
      ]),
    );
    for (const source of [
      '/:locale/swipe/flash/:path*',
      '/:locale/flash/:path*',
      '/:locale/swipe/highlight/:path*',
      '/:locale/highlight/:path*',
      '/:locale/swipe/archive/:path*',
      '/:locale/archive/:path*',
      '/:locale/swipe/recordings/:path*',
      '/:locale/recordings/:path*',
    ]) {
      expect(bySource.get(source), source).toMatchObject({
        'Cache-Control': 'no-store, private',
        'Referrer-Policy': 'strict-origin',
        'X-Robots-Tag': 'noindex',
      });
    }
    for (const source of [
      '/:locale/swipe/flash-file/:path*',
      '/:locale/flash-file/:path*',
      '/:locale/swipe/archive-file/:path*',
      '/:locale/archive-file/:path*',
      '/:locale/swipe/highlight-file/:path*',
      '/:locale/highlight-file/:path*',
      '/:locale/swipe/highlight-cover/:path*',
      '/:locale/highlight-cover/:path*',
      '/:locale/swipe/recording/:path*',
      '/:locale/recording/:path*',
    ]) {
      expect(bySource.get(source), source).toMatchObject({
        'Cache-Control': 'no-store, private',
        'Referrer-Policy': 'no-referrer',
        'X-Robots-Tag': 'noindex',
      });
    }
  });
});

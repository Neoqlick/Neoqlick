import type { NextConfig } from 'next';
import createNextIntlPlugin from 'next-intl/plugin';
import { INDEXNOW_FILE_SOURCE } from './src/lib/indexnow-source';
import {
  CALL_APPS,
  LOCATING_APPS,
  permissionsPolicy,
  securityHeaders,
} from './src/lib/security-headers';
import { SHELL_LABEL } from './src/lib/hosts';

const withNextIntl = createNextIntlPlugin('./src/i18n/request.ts');

const production = process.env.NODE_ENV === 'production';

/**
 * Every path. The Content Security Policy is the proxy's (it needs a nonce per response); these are the rest, the same on every host but the Permissions-Policy of the
 * apps that make calls or locate the device. An app is told by its host, or by its folder on the
 * app host.
 */
const PAGES = '/:path*';
/** Apps whose host gets its own Permissions-Policy: videochat.neoqlick.com, cruising.localhost… */
const OWN_POLICY_APPS = [...CALL_APPS, ...LOCATING_APPS];
const appHost = (app: string) => `${app}\\..+`;

const nextConfig: NextConfig = {
  output: 'standalone',
  poweredByHeader: false,
  // The proxy sees the request's own address, so its rewrites to an app's route (src/proxy.ts) stay
  // on this server; otherwise Next.js names it localhost, takes the rewrite for another server's
  // and fetches it over HTTP, losing the visitor's host.
  skipProxyUrlNormalize: true,
  reactStrictMode: true,
  experimental: {
    // CSS is inlined in the HTML, so no stylesheet blocks the first paint: measured on a mobile
    // profile, an external stylesheet delays the first paint by 0.8 to 1.3 s (HTML, then CSS, then
    // fonts, one round trip each). The inlined bytes are repeated in the page's RSC payload, so they
    // must stay few: `graph` groups the CSS per route, so a page carries the CSS of its own app
    // (53 KB on the portal, not the 129 KB bundle that held every app's chart and room styles).
    inlineCss: true,
    cssChunking: 'graph',
    // Photo uploads (Swipe, verification papers) go through a Server Action (API limit: 5 MB).
    serverActions: { bodySizeLimit: '6mb' },
    // The proxy buffers request bodies up to this size and cuts the rest.
    proxyClientMaxBodySize: '26mb',
  },
  // The IndexNow key file is `/<key>.txt` at the root of the host, where no route can have a
  // dynamic name beside `[locale]`: a rewrite sends the key-shaped names to its route, which
  // answers 404 to anything but the configured key.
  async rewrites() {
    return [{ source: INDEXNOW_FILE_SOURCE, destination: '/indexnow-key/:file' }];
  },
  async headers() {
    return [
      {
        source: PAGES,
        missing: OWN_POLICY_APPS.map((app) => ({ type: 'host' as const, value: appHost(app) })),
        headers: securityHeaders(null, production),
      },
      // Every page of a calling app's host may use the camera (navigating inside the app keeps the
      // policy of the first page loaded), and only Cruising's may locate the device.
      ...OWN_POLICY_APPS.map((app) => ({
        source: PAGES,
        has: [{ type: 'host' as const, value: appHost(app) }],
        headers: securityHeaders(app, production),
      })),
      // The app host serves the three apps under their folders, so there the Permissions-Policy is
      // the folder's app's (the last rule that sets a header wins). Nothing of it is for search: the
      // proxy says so too, but files do not pass through it.
      ...OWN_POLICY_APPS.map((app) => ({
        source: `/:locale/${app}/:path*`,
        has: [{ type: 'host' as const, value: appHost(SHELL_LABEL) }],
        headers: [{ key: 'Permissions-Policy', value: permissionsPolicy(app) }],
      })),
      // The one page of Cruising that may use the camera and the microphone: the call of a
      // conversation. After the rules above, so its policy is the one that stays (the last rule
      // that sets a header wins); every other Cruising path keeps both off.
      {
        source: '/:locale/messages/:id/call',
        has: [{ type: 'host' as const, value: appHost('cruising') }],
        headers: [{ key: 'Permissions-Policy', value: permissionsPolicy('cruising', true) }],
      },
      {
        source: '/:locale/cruising/messages/:id/call',
        has: [{ type: 'host' as const, value: appHost(SHELL_LABEL) }],
        headers: [{ key: 'Permissions-Policy', value: permissionsPolicy('cruising', true) }],
      },
      {
        source: PAGES,
        has: [{ type: 'host' as const, value: appHost(SHELL_LABEL) }],
        headers: [{ key: 'X-Robots-Tag', value: 'noindex' }],
      },
      // Flash viewer pages: never cached, never indexed, `strict-origin` so
      // Server Action POSTs still carry a real Origin header.
      ...[
        '/:locale/swipe/flash/:path*',
        '/:locale/flash/:path*',
        // The Destacado's viewer and the archive's: the same private viewer.
        '/:locale/swipe/highlight/:path*',
        '/:locale/highlight/:path*',
        '/:locale/swipe/archive/:path*',
        '/:locale/swipe/recordings/:path*',
        '/:locale/recordings/:path*',
        '/:locale/archive/:path*',
      ].map((source) => ({
        source,
        headers: [
          { key: 'Cache-Control', value: 'no-store, private' },
          { key: 'Referrer-Policy', value: 'strict-origin' },
          { key: 'X-Robots-Tag', value: 'noindex' },
        ],
      })),
      // A place's page (Flash's Location sticker): private, never cached or indexed, `strict-origin`
      // like the Flash pages it is reached from, so the address (a place and a Flash) never leaves
      // the site whole; its map tiles are images of our own route and pass on no referrer at all.
      ...['/:locale/swipe/place/:path*', '/:locale/place/:path*'].map((source) => ({
        source,
        headers: [
          { key: 'Cache-Control', value: 'no-store, private' },
          { key: 'Referrer-Policy', value: 'strict-origin' },
          { key: 'X-Robots-Tag', value: 'noindex' },
        ],
      })),
      ...['/:locale/swipe/place-tile/:path*', '/:locale/place-tile/:path*'].map((source) => ({
        source,
        headers: [
          { key: 'Cache-Control', value: 'no-store, private' },
          { key: 'Referrer-Policy', value: 'no-referrer' },
          { key: 'X-Robots-Tag', value: 'noindex' },
        ],
      })),
      // The inbox lists a person's conversations from two apps: never cached, never indexed.
      ...['/:locale/account/inbox', '/:locale/inbox'].map((source) => ({
        source,
        headers: [
          { key: 'Cache-Control', value: 'no-store, private' },
          { key: 'X-Robots-Tag', value: 'noindex' },
        ],
      })),
      // The app host's Chats lists the same conversations, and its counts are the person's own.
      {
        source: '/:locale/chats/:path*',
        headers: [
          { key: 'Cache-Control', value: 'no-store, private' },
          { key: 'X-Robots-Tag', value: 'noindex' },
        ],
      },
      // The switches of linked profiles reveal which apps a person uses: never cached, never indexed.
      ...['/:locale/account/linked-profiles', '/:locale/linked-profiles'].map((source) => ({
        source,
        headers: [
          { key: 'Cache-Control', value: 'no-store, private' },
          { key: 'X-Robots-Tag', value: 'noindex' },
        ],
      })),
      // The composer, My Flashes and the upload route: behind the account, never cached or indexed.
      ...[
        '/:locale/swipe/create',
        '/:locale/create',
        '/:locale/swipe/my-flashes',
        '/:locale/my-flashes',
        '/:locale/swipe/api/flash',
      ].map((source) => ({
        source,
        headers: [
          { key: 'Cache-Control', value: 'no-store, private' },
          { key: 'X-Robots-Tag', value: 'noindex' },
        ],
      })),
      // Flash file routes: never cached, never indexed, strict no-referrer.
      ...[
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
      ].map((source) => ({
        source,
        headers: [
          { key: 'Cache-Control', value: 'no-store, private' },
          { key: 'Referrer-Policy', value: 'no-referrer' },
          { key: 'X-Robots-Tag', value: 'noindex' },
        ],
      })),
    ];
  },
};

export default withNextIntl(nextConfig);

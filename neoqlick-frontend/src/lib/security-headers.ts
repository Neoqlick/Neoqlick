/**
 * Security headers of every host the website serves: the strict
 * Content Security Policy with a nonce that `src/proxy.ts` sends, the previous policy kept while
 * the strict one is report-only, and the headers `next.config.ts` sends on every path. Pure
 * functions with relative imports only: `next.config.ts` imports this file too.
 *
 * An app is named by its subdomain's first label (`webappForHost`); the portal, account and admin
 * hosts get the defaults.
 */
import { EXOCLICK_HOSTS } from './videochat-ads';

/** Cloudflare Turnstile on sign-in and sign-up: its script, frame and checks. */
export const TURNSTILE = 'https://challenges.cloudflare.com';
/** OpenStreetMap's tile server: Cruising's map pictures. */
export const OSM_TILES = 'https://tile.openstreetmap.org';
/** Where Server Actions may send people off the site: nowhere (there are no payments). */
export const FORM_TARGETS: readonly string[] = [];
/** The route handler that forwards CSP reports to the API . */
export const CSP_REPORT_PATH = '/api/csp-report';
/** The group name of `report-to` and `Reporting-Endpoints`. */
export const CSP_REPORT_GROUP = 'csp';

/** Apps whose pages show ExoClick's ad zones. */
export const ADS_APPS: readonly string[] = ['videochat', 'swipe'];
/** Apps that make calls or live broadcasts: camera and microphone (never screen sharing). */
export const CALL_APPS: readonly string[] = ['videochat', 'swipe'];
/** The app whose map may locate the device (and so load OpenStreetMap's tiles in the browser). */
export const LOCATING_APPS: readonly string[] = ['cruising'];
/**
 * The apps whose pages may ask the device for its position: the policy's own list. Swipe is in it
 * for the Flash location sticker, which asks once, on a tap; it is not in `LOCATING_APPS`, because
 * that list also adds OpenStreetMap's tile origin to the image sources, and Swipe draws its maps
 * through its own route, so its CSP gains no origin.
 */
export const GEOLOCATING_APPS: readonly string[] = [...LOCATING_APPS, 'swipe'];

/**
 * The one page of a locating app that may use the camera and the microphone: the video call of a
 * Cruising conversation, on its own host (`/es/messages/<id>/call`) or on the app host
 * (`/es/cruising/messages/<id>/call`). The rest of Cruising keeps both off, so the page that
 * locates the device never shares a document with a call.
 */
const CRUISING_CALL_PATH = /^\/[^/]+(?:\/cruising)?\/messages\/[^/]+\/call\/?$/;

/** Whether a path is the call page of a Cruising conversation. */
export const isCruisingCallPath = (pathname: string): boolean => CRUISING_CALL_PATH.test(pathname);

export interface CspContext {
  /** The app whose host was asked (`videochat`), `account`, `portal` or `admin`. */
  app: string | null;
  /** The request's origin as the visitor sees it: `https://videochat.neoqlick.com`. */
  origin: string;
  /** Origins forms may post or redirect to besides this one: the main host and every app host. */
  siteOrigins: readonly string[];
  /** WebSockets on another origin (VIDEOCHAT_WS_URL). */
  sockets?: readonly string[];
  /** The media server as browsers reach it (LIVEKIT_PUBLIC_URL): only the pages of a call app. */
  media?: string;
  /** The page is the call page of a Cruising conversation: it reaches the media server too. */
  call?: boolean;
}

const unique = (values: readonly string[]) =>
  values.filter((value, index) => value && values.indexOf(value) === index);

const directives = (entries: Array<[string, readonly string[]]>) =>
  entries.map(([name, values]) => [name, ...unique(values)].join(' ')).join('; ');

/**
 * Third-party hosts an app's page may FRAME: ExoClick's, where ads show. Ads run in their own
 * cross-origin sandboxed iframe (`AdZone`), so they never reach `script-src`, `connect-src` or
 * `img-src`: the ad network's code has no way to run in a document that can use the camera.
 */
function frameHosts(app: string | null): string[] {
  return app && ADS_APPS.includes(app) ? EXOCLICK_HOSTS : [];
}

/** Images: only the page's own, plus the map's tiles on Cruising. */
function imageSources(app: string | null): string[] {
  const base = ["'self'", 'data:', 'blob:'];
  if (app === null) return base;
  if (LOCATING_APPS.includes(app)) return [...base, OSM_TILES];
  return base;
}

/** The media server: its WebSocket, and the HTTPS address its client asks when that one fails. */
function mediaServer(context: CspContext): string[] {
  if (!context.media || !context.app) return [];
  // A call app's every page, and Cruising's call page alone.
  if (!CALL_APPS.includes(context.app) && !(context.call && context.app === 'cruising')) return [];
  return [context.media, context.media.replace(/^ws/, 'http')];
}

/** Every directive but `script-src` and the reports, shared by both policies. */
function common(context: CspContext): Array<[string, readonly string[]]> {
  const framed = frameHosts(context.app);
  return [
    ['default-src', ["'self'"]],
    ['style-src', ["'self'", "'unsafe-inline'"]],
    ['img-src', imageSources(context.app)],
    ['font-src', ["'self'"]],
    ['media-src', ["'self'", 'blob:']],
    ['connect-src', ["'self'", ...(context.sockets ?? []), ...mediaServer(context), TURNSTILE]],
    ['frame-src', ["'self'", TURNSTILE, ...framed]],
    ['worker-src', ["'self'"]],
    ['manifest-src', ["'self'"]],
    ['object-src', ["'none'"]],
    ['base-uri', ["'self'"]],
    ['form-action', ["'self'", ...context.siteOrigins, ...FORM_TARGETS]],
    ['frame-ancestors', ["'none'"]],
  ];
}

/**
 * The strict policy: scripts only with this response's nonce, and what they load
 * (`'strict-dynamic'`). `'self'` and the hosts are for browsers without CSP 3.
 */
export function strictCsp(context: CspContext, nonce: string): string {
  const https = context.origin.startsWith('https:');
  const [first, ...rest] = common(context);
  return directives([
    first!,
    ['script-src', ["'self'", `'nonce-${nonce}'`, "'strict-dynamic'", TURNSTILE]],
    ...rest,
    ...(https ? ([['upgrade-insecure-requests', []]] as Array<[string, string[]]>) : []),
    ['report-uri', [CSP_REPORT_PATH]],
    ['report-to', [CSP_REPORT_GROUP]],
  ]);
}

/**
 * The previous policy (inline scripts allowed), enforced while the strict one is report-only.
 *
 * Next.js reads the nonce for its scripts from the first `script-src*` directive of the request's
 * `Content-Security-Policy`, which it overwrites with the response's: this policy. A nonce in its
 * `script-src` would turn `'unsafe-inline'` off, so it travels in a directive browsers don't know
 * and ignore. Without it every script of every page is reported by the strict policy.
 */
export function previousCsp(context: CspContext, nonce: string): string {
  const [first, ...rest] = common(context);
  return directives([
    first!,
    ['script-src-nonce', [`'nonce-${nonce}'`]],
    ['script-src', ["'self'", "'unsafe-inline'", TURNSTILE]],
    ...rest,
  ]);
}

/**
 * The response headers of a page: with `enforce`, the strict policy alone; without it, the
 * previous one enforced and the strict one report-only.
 */
export function cspHeaders(
  context: CspContext,
  nonce: string,
  enforce: boolean,
): Record<string, string> {
  const strict = strictCsp(context, nonce);
  return {
    ...(enforce
      ? { 'Content-Security-Policy': strict }
      : {
          'Content-Security-Policy': previousCsp(context, nonce),
          'Content-Security-Policy-Report-Only': strict,
        }),
    'Reporting-Endpoints': `${CSP_REPORT_GROUP}="${context.origin}${CSP_REPORT_PATH}"`,
  };
}

/** A fresh nonce: 16 random bytes in base64. */
export function makeNonce(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return btoa(String.fromCharCode(...bytes));
}

/** Everything a page doesn't use is off (no page shares the screen); passkeys work everywhere. */
export function permissionsPolicy(app: string | null, callPage = false): string {
  const calls = app !== null && (CALL_APPS.includes(app) || (callPage && app === 'cruising'));
  const locates = app !== null && GEOLOCATING_APPS.includes(app);
  return [
    'accelerometer=()',
    `camera=${calls ? '(self)' : '()'}`,
    'display-capture=()',
    `geolocation=${locates ? '(self)' : '()'}`,
    'gyroscope=()',
    'magnetometer=()',
    `microphone=${calls ? '(self)' : '()'}`,
    'payment=()',
    'usb=()',
    'publickey-credentials-create=(self)',
    'publickey-credentials-get=(self)',
  ].join(', ');
}

export const HSTS = 'max-age=31536000; includeSubDomains';

/** The headers of every path of a host (not `/site-draft/*`), CSP aside. */
export function securityHeaders(
  app: string | null,
  production: boolean,
): Array<{ key: string; value: string }> {
  return [
    { key: 'X-Content-Type-Options', value: 'nosniff' },
    { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
    { key: 'X-Frame-Options', value: 'DENY' },
    { key: 'Cross-Origin-Opener-Policy', value: 'same-origin' },
    { key: 'Permissions-Policy', value: permissionsPolicy(app) },
    // Browsers ignore it over plain HTTP, so local production builds are unaffected.
    ...(production ? [{ key: 'Strict-Transport-Security', value: HSTS }] : []),
  ];
}

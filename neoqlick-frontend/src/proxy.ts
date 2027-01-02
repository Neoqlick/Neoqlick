/**
 * Next.js 16 proxy (formerly middleware): the hosts of neoqlick.com (portal, account, admin, the
 * three apps and the app host: `src/lib/hosts.ts`, `webapps.ts`, `shell-host.ts`), next-intl locale routing, token refresh and
 * route protection (`PROTECTED_PATH` in `src/lib/auth/constants.ts`). The refresh/forwarding
 * mechanics are documented and implemented in `src/lib/auth/refresh.ts`.
 */
import createMiddleware from 'next-intl/middleware';
import { defineRouting } from 'next-intl/routing';
import { NextRequest, NextResponse } from 'next/server';
import { SITE_LOCALES, routing } from './i18n/routing';
import { ACCESS_COOKIE, REFRESH_COOKIE } from './lib/auth/constants';
import {
  apiBaseUrl,
  clearTokenCookies,
  clientHeaders,
  isOptionalSessionPath,
  isSecureCookieEnv,
  loginRedirectUrl,
  needsRefresh,
  protectedPathLocale,
  requestTokenRefresh,
  setTokenCookies,
  withForwardedRequestHeaders,
} from './lib/auth/refresh';
import {
  accountHostFor,
  isAccountHost,
  isIpHost,
  mainHostOf,
  routeAccount,
} from './lib/account-host';
import { routeAdmin } from './lib/admin-host';
import { SHELL_LABEL, classifyHost, isShellHost } from './lib/hosts';
import { negotiateLocale } from './lib/locale-negotiation';
import { hostApp, LOCALE_PATTERN, localeOf, localeRedirect, requestLocales } from './lib/locales';
import { routeProfile, type ProfileRoute } from './lib/profile-address';
import { cspHeaders, isCruisingCallPath, makeNonce, type CspContext } from './lib/security-headers';
import { isShellPage, routeShell, shellApp } from './lib/shell-host';
import { SSO_COOKIE_MAX_AGE, routeSignIn, ssoClientForHost, startSso } from './lib/sso';
import {
  WEBAPPS,
  routePortal,
  routeWebapp,
  webappForHost,
  webappHost,
  type WebappRoute,
} from './lib/webapps';

// The portal, the account host and the three apps speak seven languages, the admin host two: each has
// its own locale routing, so a visitor's browser language or cookie never sends the admin to /fr.
const cruisingI18nRouting = createMiddleware(routing);
const siteI18nRouting = createMiddleware(
  defineRouting({
    locales: SITE_LOCALES,
    defaultLocale: 'en',
    localePrefix: 'always',
    alternateLinks: false,
  }),
);

/**
 * next-intl's routing for a request, by the languages its host and path speak. The language of a
 * visitor with no cookie comes from `negotiateLocale`, not from next-intl's own matcher, which
 * sends `pt-PT` to the Brazilian pages: the request goes on with an `Accept-Language` that names
 * exactly the language chosen (or none, for the default).
 */
function handleI18nRouting(request: NextRequest): NextResponse {
  const host =
    request.headers.get('x-forwarded-host')?.split(',')[0]?.trim() || request.headers.get('host');
  const spoken = requestLocales(request.nextUrl.pathname, hostApp(host));
  const all = spoken.length > SITE_LOCALES.length;
  const handle = all ? cruisingI18nRouting : siteI18nRouting;
  // Only a page load has a language to pick; a request with a body (a Server Action's POST) goes
  // on as it came, since copying it would take the body out of the request the page still reads.
  if (request.method !== 'GET' && request.method !== 'HEAD') return handle(request);

  const chosen = negotiateLocale(request.headers.get('accept-language'), spoken);
  const headers = new Headers(request.headers);
  if (chosen) headers.set('accept-language', chosen);
  else headers.delete('accept-language');
  return handle(new NextRequest(request, { headers }));
}

/**
 * The language a request without one is served in: the host's own choice (the `NEXT_LOCALE`
 * cookie, then `Accept-Language`, then English), which is what next-intl redirects it to.
 */
function negotiatedLocale(request: NextRequest): string {
  const location = handleI18nRouting(request).headers.get('location');
  try {
    return (location && localeOf(new URL(location, request.url).pathname)?.locale) || 'en';
  } catch {
    return 'en';
  }
}

/** The visitor's host and protocol (behind Nginx the request URL says http://localhost). */
function visitorAddress(request: NextRequest): { host: string; protocol: string } {
  // When a Server Action redirects, Next.js fetches the new page from itself with the visitor's
  // host only in X-Forwarded-Host (Nginx sets it, so visitors can't choose it).
  const host =
    request.headers.get('x-forwarded-host')?.split(',')[0]?.trim() ||
    request.headers.get('host') ||
    request.nextUrl.host;
  const protocol =
    request.headers.get('x-forwarded-proto') === 'https' ? 'https:' : request.nextUrl.protocol;
  return { host, protocol };
}

/** The visitor's origin (`https://admin.neoqlick.com`), for redirects to a page of this host. */
function visitorBase(request: NextRequest): string {
  const { host, protocol } = visitorAddress(request);
  return `${protocol}//${host}`;
}

export default async function proxy(request: NextRequest) {
  const response = await answer(request);
  // Nothing of the app host is for search: pages, redirects and refusals alike (next.config.ts
  // says the same on what does not pass here, such as files).
  if (isShellHost(visitorAddress(request).host)) response.headers.set('X-Robots-Tag', 'noindex');
  return response;
}

async function answer(request: NextRequest): Promise<NextResponse> {
  // The Content Security Policy needs a fresh nonce per response; `next dev`
  // runs without one (it needs eval and its own socket).
  if (process.env.NODE_ENV !== 'production') return route(request);
  const nonce = makeNonce();
  const context = cspContext(request);
  const response = await route(request);
  return withCsp(response, request.headers, context, nonce);
}

/**
 * Where this request's page may send forms and open sockets, by its host; on the app host, by the
 * app whose folder the address is in, so a page gets what it has on its app's own host.
 */
function cspContext(request: NextRequest): CspContext {
  const { host, protocol } = visitorAddress(request);
  const { kind } = classifyHost(host);
  const app =
    kind === 'shell'
      ? shellApp(request.nextUrl.pathname)
      : kind === 'account' || kind === 'portal' || kind === 'admin'
        ? kind
        : webappForHost(host);
  const mainHost = mainHostOf(host);
  const originOf = (url: string | undefined) => {
    try {
      return url ? [new URL(url).origin] : [];
    } catch {
      return [];
    }
  };
  const sockets = originOf(process.env.VIDEOCHAT_WS_URL);
  const [media] = originOf(process.env.LIVEKIT_PUBLIC_URL);
  return {
    app,
    origin: `${protocol}//${host}`,
    // Single sign-on sends forms on between the account host and every client host.
    siteOrigins: [
      mainHost,
      accountHostFor(host),
      `${SHELL_LABEL}.${mainHost}`,
      ...WEBAPPS.map((name) => webappHost(name, mainHost)),
    ].map((name) => `${protocol}//${name}`),
    sockets,
    media,
    call: isCruisingCallPath(request.nextUrl.pathname),
  };
}

/**
 * Adds the policy to the response and hands the nonce to the render: Next.js reads it from the
 * request's `Content-Security-Policy` (its own scripts), which it overwrites with the response's
 * (see `previousCsp`; the forwarded one is for a version that stops doing so), and the layouts
 * from `x-nonce`. Request
 * headers reach the render only through the override list, so the nonce joins the list the
 * response already has (a refreshed session's cookie, a rewrite) or one made of every header.
 */
function withCsp(
  response: NextResponse,
  incoming: Headers,
  context: CspContext,
  nonce: string,
): NextResponse {
  const enforce = process.env.CSP_ENFORCE === 'true';
  const headers = cspHeaders(context, nonce, enforce);
  for (const [name, value] of Object.entries(headers)) response.headers.set(name, value);
  if (response.headers.has('location')) return response;

  const listed = response.headers.get(OVERRIDE_HEADERS);
  const names = listed ? listed.split(',').map((name) => name.trim().toLowerCase()) : [];
  if (!listed) {
    incoming.forEach((value, name) => {
      names.push(name);
      response.headers.set(`${REQUEST_HEADER_PREFIX}${name}`, value);
    });
  }
  const forwarded: Record<string, string> = {
    'content-security-policy':
      headers['Content-Security-Policy-Report-Only'] ?? headers['Content-Security-Policy']!,
    'x-nonce': nonce,
  };
  for (const [name, value] of Object.entries(forwarded)) {
    response.headers.set(`${REQUEST_HEADER_PREFIX}${name}`, value);
    if (!names.includes(name)) names.push(name);
  }
  response.headers.set(OVERRIDE_HEADERS, names.filter(Boolean).join(','));
  return response;
}

/** Whether a request is the router prefetching a page (`Link` in view), not someone opening it. */
function isPrefetch(headers: Headers): boolean {
  return (
    headers.has('next-router-prefetch') ||
    headers.get('sec-purpose')?.includes('prefetch') === true ||
    headers.get('purpose') === 'prefetch'
  );
}

const OVERRIDE_HEADERS = 'x-middleware-override-headers';
const REQUEST_HEADER_PREFIX = 'x-middleware-request-';

/**
 * A language code in any case at the start of an address with a page after it (`/ES/places`), or
 * `/pt-BR` alone: a hyphen cannot be in a member's name, so that one is never a profile.
 */
const LOCALE_IN_CAPITALS = new RegExp(`^/(${LOCALE_PATTERN})(?:(?=/.)|(?<=-br)(?=/?$))`, 'i');

/** Web apps' hosts, locale redirects, then locale routing and the session (`handle`). */
async function route(request: NextRequest): Promise<NextResponse> {
  const { pathname, search } = request.nextUrl;
  const { host, protocol } = visitorAddress(request);
  // Old addresses are redirected only on navigations; images and form posts are just served. So
  // is a request Next.js sends itself (Host is the server's own): when it can't tell its address
  // is this one's, Next.js serves a rewrite by fetching the route from itself.
  const dest = request.headers.get('sec-fetch-dest');
  const navigation =
    request.method === 'GET' && dest !== 'image' && request.headers.get('host') === host;
  // `www` goes to the apex, and a name that is none of our hosts (an unknown subdomain) is not
  // served at all.
  const { kind } = classifyHost(host);
  if (!isIpHost(host)) {
    if (host.toLowerCase().startsWith('www.')) {
      return NextResponse.redirect(
        new URL(`${pathname}${search}`, `${protocol}//${mainHostOf(host)}`),
        301,
      );
    }
    if (kind === 'site') return new NextResponse('Not found', { status: 404 });
  }
  // The language in capitals (/ES/places) is the one address in lower case: permanent, with no
  // cookie. A single segment (/ES) may be a member's name, so it is left to the profile route.
  // A language this host doesn't speak (/fr on an app) is the same page in English: both are
  // settled in one move, so /FR/places on an app is one hop to /en/places, not two.
  const cased = LOCALE_IN_CAPITALS.exec(pathname);
  const lowered =
    cased?.[1] && cased[1] !== cased[1].toLowerCase()
      ? `/${cased[1].toLowerCase()}${pathname.slice(cased[1].length + 1)}`
      : null;
  const moved = localeRedirect(lowered ?? pathname, hostApp(host)) ?? lowered;
  if (moved) {
    const target = new URL(moved, `${protocol}//${host}`);
    target.search = search;
    return NextResponse.redirect(target, 308);
  }

  // Single sign-on: signing in, up and recovering an account happen on the account host; the
  // apps start the flow or send the page there (the admin host has its own sign-in). Staging has
  // no account host and turns it off (ACCOUNT_SSO=false).
  const sso = process.env.ACCOUNT_SSO !== 'false' && !isIpHost(host);
  if (sso && request.method === 'GET') {
    const signIn = routeSignIn(pathname, request.nextUrl.searchParams, host, protocol);
    // A `Link`'s prefetch of a sign-in address: nothing to prefetch (the page lives on the
    // account host), and a cross-origin redirect would only make the router try again and again.
    // Clicking it is a real navigation, which starts the flow.
    if (signIn.action !== 'pass' && isPrefetch(request.headers)) {
      return new NextResponse(null, { status: 204, headers: { 'Cache-Control': 'no-store' } });
    }
    if (signIn.action === 'redirect') return NextResponse.redirect(signIn.to);
    const client = ssoClientForHost(host);
    if (signIn.action === 'start' && client) {
      const flow = await startSso({ client, host, protocol, ...signIn });
      const response = NextResponse.redirect(flow.url);
      response.cookies.set(flow.cookie.name, flow.cookie.value, {
        httpOnly: true,
        secure: isSecureCookieEnv(),
        sameSite: 'lax',
        path: '/',
        maxAge: SSO_COOKIE_MAX_AGE,
      });
      return response;
    }
  }

  // A member's profile is at `<app host>/<username>`.
  const profile: ProfileRoute =
    kind === 'app' ? routeProfile(webappForHost(host), pathname, navigation) : { action: 'pass' };
  if (profile.action === 'redirect' || profile.action === 'language') {
    const target = new URL(profile.to, `${protocol}//${host}`);
    target.search = search;
    // The old addresses and the other cases of one name are permanent; the language switch is
    // not (it depends on the language chosen).
    const response = NextResponse.redirect(target, profile.action === 'redirect' ? 308 : 307);
    // The language belongs to a person opening an address, not to the router's prefetches and
    // revalidations (`sec-fetch-dest: empty`), which would overwrite a language just left. A
    // session cookie, as next-intl's.
    const locale = profile.locale;
    if (locale && (!dest || dest === 'document')) {
      response.cookies.set('NEXT_LOCALE', locale, {
        path: '/',
        sameSite: 'lax',
        secure: protocol === 'https:',
      });
    }
    // A cached redirect would skip the cookie, and would outlive a page named like a member.
    response.headers.set('Cache-Control', 'no-store');
    response.headers.set('X-Robots-Tag', 'noindex, nofollow');
    return response;
  }

  const webapp: WebappRoute =
    profile.action === 'profile'
      ? {
          action: 'rewrite',
          to: `/${negotiatedLocale(request)}/${profile.app}/${profile.route}/${profile.name}`,
        }
      : sso && isAccountHost(host)
        ? routeAccount(pathname, host, protocol, navigation)
        : kind === 'admin'
          ? routeAdmin(pathname, host, protocol, navigation)
          : kind === 'portal'
            ? routePortal(pathname, host, protocol, navigation)
            : kind === 'shell'
              ? routeShell(pathname, host, protocol, navigation)
              : routeWebapp(pathname, host, protocol, navigation);
  if (webapp.action === 'notFound') return new NextResponse('Not found', { status: 404 });
  if (webapp.action === 'redirect') {
    const target = new URL(webapp.to, `${protocol}//${host}`);
    target.search = search;
    // These are permanent moves (an old folder address, a page that lives on another host): 308,
    // so search engines carry the old address over to the new one. The few that depend on the
    // stack's set-up (the admin host's account pages) say so and stay 307.
    return NextResponse.redirect(target, webapp.temporary ? 307 : 308);
  }
  if (webapp.action === 'rewrite') {
    // On an app's host, /es/room is the route /es/videochat/room (on the account host, /es/security
    // is /es/account/security, on the admin host /es/users is /es/admin/users): the rest runs on
    // the route.
    const url = request.nextUrl.clone();
    url.pathname = webapp.to;
    const routed = new NextRequest(url, request);
    const response = rewritten(await handle(routed), url, routed.headers);
    // Profiles are for members: robots.txt's `/*/members` no longer covers their addresses.
    if (profile.action === 'profile') response.headers.set('X-Robots-Tag', 'noindex, nofollow');
    return response;
  }
  return handle(request);
}

/**
 * Makes a response for a rewritten request serve its route: next-intl and the session code
 * answer "carry on", which would serve the browser's address; a redirect (to sign in) is kept.
 * Request headers they changed (a refreshed session's cookie) are carried over.
 */
function rewritten(response: NextResponse, url: URL, requestHeaders: Headers): NextResponse {
  if (response.headers.has('location') || response.headers.has('x-middleware-rewrite')) {
    return response;
  }
  const forwarded = new Headers(requestHeaders);
  const overridden = response.headers.get('x-middleware-override-headers');
  for (const name of overridden?.split(',') ?? []) {
    const key = name.trim().toLowerCase();
    const value = response.headers.get(`x-middleware-request-${key}`);
    if (!key) continue;
    if (value === null) forwarded.delete(key);
    else forwarded.set(key, value);
  }
  const result = NextResponse.rewrite(url, { request: { headers: forwarded } });
  response.headers.forEach((value, key) => {
    const lower = key.toLowerCase();
    if (
      lower === 'set-cookie' ||
      lower === 'x-middleware-next' ||
      lower === 'x-middleware-override-headers' ||
      lower.startsWith('x-middleware-request-')
    ) {
      return;
    }
    result.headers.set(key, value);
  });
  for (const cookie of response.cookies.getAll()) result.cookies.set(cookie);
  return result;
}

/** Locale routing, session refresh and protected pages for a request (its route's path). */
async function handle(request: NextRequest): Promise<NextResponse> {
  const { pathname, search } = request.nextUrl;
  // On the app host every page of an app asks to sign in, the public ones of its own host too.
  const shellPage = isShellHost(visitorAddress(request).host) && isShellPage(pathname);
  const locale =
    protectedPathLocale(pathname) ?? (shellPage ? (localeOf(pathname)?.locale ?? null) : null);
  const optional = !locale && isOptionalSessionPath(pathname);

  // Public pages: locale routing only.
  if (!locale && !optional) return handleI18nRouting(request);

  const accessToken = request.cookies.get(ACCESS_COOKIE)?.value;
  if (accessToken && !needsRefresh(accessToken)) return handleI18nRouting(request);

  // An access token that is close to expiry but not expired yet is still usable as a fallback.
  const stillValid = Boolean(accessToken) && !needsRefresh(accessToken, Date.now() / 1000, 0);

  const refreshToken = request.cookies.get(REFRESH_COOKIE)?.value;
  if (!refreshToken) {
    if (stillValid || !locale) return handleI18nRouting(request);
    return NextResponse.redirect(loginRedirectUrl(visitorBase(request), locale, pathname, search));
  }

  // Refresh FIRST, so the request seen by next-intl (and the render) already has the new token.
  // The visitor's IP and browser are recorded on the rotated session (the account's sessions list).
  const tokens = await requestTokenRefresh(
    apiBaseUrl(),
    refreshToken,
    clientHeaders(request.headers),
  );
  if (tokens === 'ended' || tokens === 'unavailable') {
    if (stillValid) return handleI18nRouting(request);
    const response = locale
      ? NextResponse.redirect(loginRedirectUrl(visitorBase(request), locale, pathname, search))
      : handleI18nRouting(request);
    // Only a session that is over: the cookies of one the API could not renew now work later.
    if (tokens === 'ended') clearTokenCookies(response);
    return response;
  }

  // RequestCookies writes through to request.headers ('cookie').
  request.cookies.set(ACCESS_COOKIE, tokens.accessToken);
  request.cookies.set(REFRESH_COOKIE, tokens.refreshToken);

  const intlResponse = handleI18nRouting(request);
  const response = withForwardedRequestHeaders(intlResponse, request.headers);
  setTokenCookies(response, tokens, isSecureCookieEnv());
  return response;
}

export const config = {
  // Everything except API routes, Next internals and files with an extension (favicon.ico, ...).
  // Also the video upload of Cruising (`/{locale}/cruising/api/media`): the proxy buffers a request
  // body up to `experimental.proxyClientMaxBodySize` and cuts the rest, so a 100 MB video must
  // reach its route handler without passing here (the handler streams it to the API). The route
  // is called by its own address, so it needs no rewrite; it checks the session itself. The Flash
  // upload (`/{locale}/swipe/api/flash`, 12 MB) is left out for the same reason: the body must not
  // be buffered here before the route can answer 401.
  // `api` and the others are matched as whole segments: a username may start with one (`apiary`).
  matcher: [
    '/((?!(?:api|site-draft|_next|_vercel)(?:/|$)|(?:en|es|fr|de|it|pt|pt-br)/(?:cruising/api/media|swipe/api/flash)$|.*\\..*).*)',
  ],
};

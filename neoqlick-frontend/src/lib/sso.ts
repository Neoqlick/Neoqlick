/**
 * Single sign-on between the account host and the apps' hosts:
 * an authorization-code flow with PKCE, internal to the platform. Pure functions over Web Crypto,
 * so the proxy (no `server-only`) and the route handlers share them and unit tests run them.
 *
 * 1. A client host (an app) that needs a session redirects to the
 *    account host's `/{locale}/authorize` with `client`, `state` and the S256 `code_challenge`,
 *    keeping `state`, the verifier and the path to return to in a host-only cookie.
 * 2. The account host signs the person in if needed, asks the API for a one-time code and sends
 *    the browser to the client's fixed callback, `/{locale}/auth/callback?code=&state=`.
 * 3. The callback checks `state` against its cookie and exchanges the code with the verifier for
 *    a session of its own.
 */
import { ACCOUNT, accountHostFor, isAccountHost, isAdminHost, mainHostOf } from './account-host';
import { SHELL_LABEL, classifyHost, isShellHost } from './hosts';
import { localeFor, localeOf } from './locales';
import { SHELL_HOME } from './shell-host';
import { WEBAPPS, publicPath, webappForHost, type Webapp } from './webapps';

/** The client the app host is (`app.neoqlick.com`): the three apps in one, so no app's name. */
export const SHELL_CLIENT = SHELL_LABEL;

/** The hosts that get sessions from the account host: the three apps' and the app host. */
export const SSO_CLIENTS = [...WEBAPPS, SHELL_CLIENT] as const;
export type SsoClient = Webapp | typeof SHELL_CLIENT;

/** Prefix of the cookie that keeps one flow's state on the client host. */
export const SSO_COOKIE_PREFIX = 'cq_sso_';
/** How long a sign-in may take between leaving the client host and coming back. */
export const SSO_COOKIE_MAX_AGE = 10 * 60;

/** Whether `value` is a client of the account host. */
export function isSsoClient(value: unknown): value is SsoClient {
  return typeof value === 'string' && (SSO_CLIENTS as readonly string[]).includes(value);
}

/** The client a host is: the app for an app's host, `app` for the app host, null for the others. */
export function ssoClientForHost(host: string): SsoClient | null {
  return isShellHost(host) ? SHELL_CLIENT : webappForHost(host);
}

/** A client's host next to the account host: never taken from a request's parameters. */
export function clientHost(client: SsoClient, anyHost: string): string {
  return `${client}.${mainHostOf(anyHost)}`;
}

/** The language a client's callback is in: every client speaks all seven, like the account host. */
export function callbackLocale(client: SsoClient, locale: string): string {
  return localeFor(client === SHELL_CLIENT ? 'shell' : client, locale);
}

/** The client's fixed callback, from the account host's own host and protocol. */
export function callbackUrl(
  client: SsoClient,
  accountHost: string,
  protocol: string,
  locale: string,
): string {
  return `${protocol}//${clientHost(client, accountHost)}/${callbackLocale(client, locale)}/auth/callback`;
}

function base64url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** 32 random bytes as base64url (43 characters): a state or a PKCE verifier. */
export function randomToken(): string {
  return base64url(crypto.getRandomValues(new Uint8Array(32)));
}

/** RFC 7636's S256: base64url(SHA-256(verifier)). */
export async function pkceChallenge(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return base64url(new Uint8Array(digest));
}

const STATE = /^[A-Za-z0-9_-]{16,128}$/;
const CHALLENGE = /^[A-Za-z0-9_-]{43}$/;
const CODE = /^[A-Za-z0-9_-]{43}$/;
const VERIFIER = /^[A-Za-z0-9\-._~]{43,128}$/;

export function isValidState(value: unknown): value is string {
  return typeof value === 'string' && STATE.test(value);
}

export function isValidCode(value: unknown): value is string {
  return typeof value === 'string' && CODE.test(value);
}

/** Constant-time comparison of two strings (state): no early exit on the first difference. */
export function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let index = 0; index < a.length; index++) diff |= a.charCodeAt(index) ^ b.charCodeAt(index);
  return diff === 0;
}

/**
 * The path to come back to after signing in, when it is a path of this host in this locale:
 * `/{locale}` or `/{locale}/…`, no protocol-relative `//`, no backslash, nothing that resolves to
 * another origin, not single sign-on's own pages. Anything else is null (the host's home).
 */
export function safeReturnPath(value: unknown, locale: string): string | null {
  if (typeof value !== 'string' || value.length > 2048) return null;
  if (
    value !== `/${locale}` &&
    !value.startsWith(`/${locale}/`) &&
    !value.startsWith(`/${locale}?`)
  )
    return null;
  if (value.includes('//') || value.includes('\\')) return null;
  // Control characters (a newline would let a header be split).
  if ([...value].some((char) => char.charCodeAt(0) < 0x20)) return null;
  try {
    const url = new URL(value, 'http://localhost');
    if (url.origin !== 'http://localhost') return null;
  } catch {
    return null;
  }
  const section = localeOf(value.split(/[?#]/)[0] ?? value)?.section;
  if (section === 'auth' || section === 'login') return null;
  return value;
}

/** What the client host keeps between leaving and coming back. */
export type SsoCookie = { state: string; verifier: string; returnTo: string };

/** The cookie of one flow, named after its state so two tabs don't overwrite each other. */
export function ssoCookieName(state: string): string {
  return `${SSO_COOKIE_PREFIX}${state.slice(0, 16)}`;
}

export function encodeSsoCookie(value: SsoCookie): string {
  return base64url(new TextEncoder().encode(JSON.stringify(value)));
}

export function decodeSsoCookie(raw: string | undefined): SsoCookie | null {
  if (!raw || raw.length > 4096) return null;
  try {
    const padded = raw.replace(/-/g, '+').replace(/_/g, '/');
    const bytes = Uint8Array.from(atob(padded), (char) => char.charCodeAt(0));
    const data: unknown = JSON.parse(new TextDecoder().decode(bytes));
    if (!data || typeof data !== 'object') return null;
    const { state, verifier, returnTo } = data as Record<string, unknown>;
    if (!isValidState(state) || typeof verifier !== 'string' || !VERIFIER.test(verifier)) {
      return null;
    }
    return { state, verifier, returnTo: typeof returnTo === 'string' ? returnTo : '' };
  } catch {
    return null;
  }
}

/** A validated authorize request (the account host's `/{locale}/authorize`). */
export type AuthorizeRequest = {
  client: SsoClient;
  state: string;
  codeChallenge: string;
  register: boolean;
};

/** Reads an authorize request's query; null when anything is missing or malformed. */
export function parseAuthorizeQuery(query: URLSearchParams): AuthorizeRequest | null {
  const client = query.get('client');
  const state = query.get('state');
  const codeChallenge = query.get('code_challenge');
  if (!isSsoClient(client) || !isValidState(state)) return null;
  if (!codeChallenge || !CHALLENGE.test(codeChallenge)) return null;
  if (query.get('code_challenge_method') !== 'S256') return null;
  return { client, state, codeChallenge, register: query.get('screen') === 'register' };
}

/**
 * Starts a flow on a client host: the account host's authorize URL, and the cookie to set on this
 * host. `next` is where to come back (checked here: anything that isn't a path of this host in
 * this locale is dropped, and the callback then picks the home).
 */
export async function startSso(input: {
  client: SsoClient;
  host: string;
  protocol: string;
  locale: string;
  next: string | null;
  register?: boolean;
}): Promise<{ url: string; cookie: { name: string; value: string } }> {
  const state = randomToken();
  const verifier = randomToken();
  const challenge = await pkceChallenge(verifier);
  const returnTo = safeReturnPath(input.next, input.locale) ?? '';
  const query = new URLSearchParams({
    client: input.client,
    state,
    code_challenge: challenge,
    code_challenge_method: 'S256',
  });
  if (input.register) query.set('screen', 'register');
  return {
    url: `${input.protocol}//${accountHostFor(input.host)}/${input.locale}/authorize?${query}`,
    cookie: { name: ssoCookieName(state), value: encodeSsoCookie({ state, verifier, returnTo }) },
  };
}

/**
 * Where the callback sends the person once signed in: the path they came from (as the short
 * address on the app's host, whole on the app host, which keeps the app's folder), else the home.
 */
export function landingPath(client: SsoClient, locale: string, returnTo: string): string {
  const path = safeReturnPath(returnTo, locale);
  if (client === SHELL_CLIENT) return path ?? `/${locale}${SHELL_HOME}`;
  if (!path) return `/${locale}`;
  const rest = path.slice(locale.length + 1);
  return `/${locale}${publicPath(client, rest)}`;
}

/** What the proxy does with a sign-in address on a client host (`routeSignIn`). */
export type SignInRoute =
  | { action: 'pass' }
  /** Same address on the account host (a full URL), query kept. */
  | { action: 'redirect'; to: string }
  /** Start single sign-on, coming back to `next`. */
  | { action: 'start'; locale: string; next: string | null; register: boolean };

/**
 * The sign-in addresses on a client host (an app, the portal or the admin) while single sign-on is on: `/login` and `/register`
 * start it; the pages reached from emails (`forgot-password`, `reset-password`, `confirm-email`,
 * `register/confirm`) and `login/verify` move to the
 * account host with their query (`register/confirm` from an app's host adds `app=`); the account
 * pages too, without the folder's name.
 */
export function routeSignIn(
  pathname: string,
  query: URLSearchParams,
  host: string,
  protocol: string,
): SignInRoute {
  const prefix = localeOf(pathname);
  // The admin host has its own sign-in page (`lib/admin-host.ts`).
  if (!prefix || isAccountHost(host) || isAdminHost(host)) return { action: 'pass' };
  const { locale, section } = prefix;
  // The portal has no session: its sign-in addresses are the account host's.
  const portal = classifyHost(host).kind === 'portal';
  const rest = pathname.slice(locale.length + 1 + section.length + 1).replace(/\/$/, '');
  const account = (path: string, extra?: Record<string, string>) => {
    const params = new URLSearchParams(query);
    for (const [key, value] of Object.entries(extra ?? {})) params.set(key, value);
    const search = params.toString();
    return {
      action: 'redirect' as const,
      to: `${protocol}//${accountHostFor(host)}/${locale}${path}${search ? `?${search}` : ''}`,
    };
  };

  if (section === 'login') {
    if (rest === '' && portal) return account('/login');
    if (rest === '') return { action: 'start', locale, next: query.get('next'), register: false };
    return account('/login');
  }
  if (section === 'register') {
    if (rest === '/confirm') {
      const app = webappForHost(host);
      return account('/register/confirm', app && !query.get('app') ? { app } : undefined);
    }
    if (rest === '' && portal) return account('/register');
    if (rest === '') return { action: 'start', locale, next: query.get('next'), register: true };
    return { action: 'pass' };
  }
  if (
    section === 'forgot-password' ||
    section === 'reset-password' ||
    section === 'confirm-email'
  ) {
    return account(pathname.slice(locale.length + 1));
  }
  if (section === ACCOUNT) return account(pathname.slice(locale.length + 1 + ACCOUNT.length + 1));
  return { action: 'pass' };
}

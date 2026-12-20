import { createHmac } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  expect,
  request as pwRequest,
  test,
  type APIRequestContext,
  type BrowserContext,
  type Page,
} from '@playwright/test';

export const API_URL = process.env.E2E_API_URL ?? 'http://localhost:4000/v1';
export const ADMIN = {
  email: process.env.E2E_ADMIN_EMAIL ?? 'admin@neoqlick.com',
  password: process.env.E2E_ADMIN_PASSWORD ?? 'change-me-please-123',
};

/** The portal's address under test; `*.localhost` resolves to the machine in browsers. */
export const BASE_URL = process.env.E2E_BASE_URL ?? 'http://neoqlick.localhost:3001';

/**
 * A host of Neoqlick next to the portal under test: `neoqlickUrl('cruising')` →
 * http://cruising.neoqlick.localhost:3001. Without `name`, the portal.
 */
export function neoqlickUrl(name = '', base: string | undefined = BASE_URL) {
  const url = new URL(base);
  if (name) url.hostname = `${name}.${url.hostname}`;
  return url.origin;
}

/** The account host. */
export function accountUrl(path = '', base?: string) {
  return `${neoqlickUrl('account', base)}${path}`;
}

/** The admin host (the moderation panel). */
export function adminUrl(path = '', base?: string) {
  return `${neoqlickUrl('admin', base)}${path}`;
}

/** A tag that keeps each run's data apart (emails, names). */
export const runTag = () => Math.random().toString(36).slice(2, 8);

/**
 * The admin's access token lives 15 minutes (`JWT_ACCESS_TTL`) and a full run is longer: the one
 * global-setup signed in with is used while it is young, then the admin signs in again, from a
 * made-up client address so the API's login limit is not shared with the other specs. A worker
 * keeps the newer token for its own tests.
 */
const ADMIN_TOKEN_MAX_AGE_MS = 10 * 60 * 1000;
let adminSession: { token: string; at: number } | undefined;

/** The admin's access token, signed in again when the one in hand is older than ten minutes. */
async function adminToken(): Promise<string> {
  adminSession ??= {
    token: process.env.E2E_ADMIN_TOKEN ?? '',
    at: Number(process.env.E2E_ADMIN_TOKEN_AT ?? 0),
  };
  if (!adminSession.token) {
    throw new Error('E2E_ADMIN_TOKEN is missing: global-setup signs the admin in');
  }
  if (Date.now() - adminSession.at > ADMIN_TOKEN_MAX_AGE_MS) {
    adminSession = { token: await signInAdmin(), at: Date.now() };
  }
  return adminSession.token;
}

/**
 * Signs the admin in through the API and returns the access token. With two-step verification on
 * (the `@admin-2fa` run: global-setup keeps the secret it set up in `E2E_ADMIN_TOTP_SECRET`) the
 * second step follows with a current code.
 */
export async function signInAdmin(): Promise<string> {
  const api = await pwRequest.newContext();
  try {
    const headers = anonymousIp();
    const login = await api.post(`${API_URL}/auth/login`, { data: ADMIN, headers });
    if (!login.ok()) throw new Error(`Admin login failed: ${login.status()}`);
    let body = (await login.json()) as {
      accessToken?: string;
      twoFactorRequired?: boolean;
      challengeToken?: string;
    };
    if (body.twoFactorRequired) {
      const secret = process.env.E2E_ADMIN_TOTP_SECRET;
      if (!secret) throw new Error('The admin needs a code and E2E_ADMIN_TOTP_SECRET is missing');
      const verified = await api.post(`${API_URL}/auth/2fa/verify`, {
        data: { challengeToken: body.challengeToken, code: totp(secret) },
        headers,
      });
      if (!verified.ok()) throw new Error(`Admin two-step sign-in failed: ${verified.status()}`);
      body = (await verified.json()) as typeof body;
    }
    if (!body.accessToken) throw new Error('Admin login gave no access token');
    return body.accessToken;
  } finally {
    await api.dispose();
  }
}

/** Authorization header of the admin, for test set-up. */
export async function adminHeaders() {
  return { Authorization: `Bearer ${await adminToken()}` };
}

/** Puts the admin's session in a browser context for the admin host, as if they had signed in. */
export async function asAdmin(context: BrowserContext) {
  await context.addCookies([
    { name: 'cq_at', value: await adminToken(), url: adminUrl(), httpOnly: true },
  ]);
}

/**
 * Chooses a file in the page's file input once React has taken the input over. A file set while
 * the page is still hydrating fires its change event before anything listens, and the screen
 * that waits for it never comes (a slow CI machine does this, a fast one does not).
 */
export async function chooseFile(
  page: Page,
  file: { name: string; mimeType: string; buffer: Buffer },
  selector = 'input[type=file]',
) {
  await page.waitForFunction((css) => {
    const input = document.querySelector(css);
    return input !== null && Object.keys(input).some((key) => key.startsWith('__reactProps$'));
  }, selector);
  await page.locator(selector).setInputFiles(file);
}

const ownAddress = new WeakSet<BrowserContext>();

/**
 * Gives a browser context a client address of its own. The API limits sign-in to 5 a minute and
 * the refresh of a session to 5 a minute, per IP, and every spec runs from this machine: a run
 * that signs in and refreshes sessions all through (a token that ran out, a lost cookie) used up
 * the shared minute and a refresh was refused, which ends the session. The web server passes the
 * `X-Forwarded-For` of the page request on to the API (sign-in, and the refresh its proxy does),
 * so a made-up one keeps this context out of the shared limits and no spec waits a minute for them.
 */
export async function fromOwnAddress(context: BrowserContext) {
  if (ownAddress.has(context)) return;
  ownAddress.add(context);
  await context.setExtraHTTPHeaders({ 'X-Forwarded-For': anonymousIp()['X-Forwarded-For'] });
}

/** Signs in through the login page, like a person, from an address of its own. */
export async function signIn(
  page: Page,
  user: { email: string; password: string },
  next = '',
  base = '',
) {
  await fromOwnAddress(page.context());
  await page.goto(`${base}/es/login${next ? `?next=${encodeURIComponent(next)}` : ''}`);
  await page.getByLabel('Correo electrónico').fill(user.email);
  await page.getByLabel('Contraseña', { exact: true }).fill(user.password);
  await page.getByRole('button', { name: 'Entrar', exact: true }).click();
  // Single sign-on goes on through `authorize` and the callback: wait for the
  // page it lands on, so the next navigation doesn't cut that chain short.
  await page.waitForURL((url) => !/\/(login|authorize|auth\/callback)$/.test(url.pathname), {
    waitUntil: 'load',
  });
}

/**
 * Signs a person in through the API and returns their access token. Like `signIn`, it waits out
 * the API's 5 logins a minute per IP (shared by every flow) when it is told to.
 */
export async function apiLogin(
  request: APIRequestContext,
  user: { email: string; password: string },
): Promise<string> {
  const headers = anonymousIp();
  let login = await request.post(`${API_URL}/auth/login`, { data: user, headers });
  if (login.status() === 429) {
    test.info().setTimeout(test.info().timeout + 65_000);
    await new Promise((resolve) => setTimeout(resolve, 61_000));
    login = await request.post(`${API_URL}/auth/login`, { data: user, headers });
  }
  expect(login.ok()).toBeTruthy();
  return ((await login.json()) as { accessToken: string }).accessToken;
}

/**
 * A made-up client address for a request to the API (it trusts one proxy hop): the sign-up and
 * sign-in limits are per IP, and these set-up calls would otherwise share one bucket.
 */
export function anonymousIp() {
  const octet = () => 1 + Math.floor(Math.random() * 253);
  return { 'X-Forwarded-For': `10.${octet()}.${octet()}.${octet()}` };
}

export type NeoqlickUser = {
  email: string;
  password: string;
  name: string;
  /** The account's username; by default made from `name`. */
  username?: string;
  /** YYYY-MM-DD, asked once at sign-up; by default an adult. */
  birthDate?: string;
};

/** A username Cruising accepts from a display name: `Tour abc123` becomes `tour_abc123`. */
export function usernameFor(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return slug.slice(0, 20).padEnd(3, '_');
}

/**
 * A new account: it signs up through the API like the account
 * host's form does (terms accepted) and confirms the emailed link. Returns its access token.
 */
export async function createNeoqlickUser(
  request: APIRequestContext,
  user: NeoqlickUser,
): Promise<string> {
  const headers = anonymousIp();
  const registered = await request.post(`${API_URL}/auth/register`, {
    headers,
    data: {
      username: user.username ?? usernameFor(user.name),
      birthDate: user.birthDate ?? '1990-01-01',
      email: user.email,
      password: user.password,
      locale: 'es',
      acceptPrivacy: true,
      acceptTerms: true,
    },
  });
  expect(registered.ok()).toBeTruthy();
  const mail = await mailTo(user.email, /Confirma/);
  const token = new URL(linkIn(mail, 'http')).searchParams.get('token');
  const confirmed = await request.post(`${API_URL}/auth/register/confirm`, {
    headers,
    data: { token },
  });
  expect(confirmed.ok()).toBeTruthy();
  return ((await confirmed.json()) as { accessToken: string }).accessToken;
}

/** The id of the account an access token belongs to. */
export async function accountId(request: APIRequestContext, token: string): Promise<string> {
  const me = await request.get(`${API_URL}/auth/me`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  expect(me.ok()).toBeTruthy();
  return ((await me.json()) as { id: string }).id;
}

/** Deletes an account through its own deletion. */
export async function deleteNeoqlickUser(request: APIRequestContext, user: NeoqlickUser) {
  const headers = anonymousIp();
  // Only the credentials: the login refuses a body with other fields (a spec's user may carry a
  // nickname or a username), and a refused login left the account behind with its photos.
  const login = await request.post(`${API_URL}/auth/login`, {
    headers,
    data: { email: user.email, password: user.password },
  });
  // Already gone (a spec that deleted the account itself): nothing to do.
  if (login.status() === 401) return;
  expect(login.ok(), `login of ${user.email} to delete it: ${login.status()}`).toBeTruthy();
  const { accessToken } = (await login.json()) as { accessToken: string };
  const removed = await request.delete(`${API_URL}/auth/me`, {
    headers: { ...headers, Authorization: `Bearer ${accessToken}` },
    data: { password: user.password },
  });
  expect(removed.status(), `deletion of ${user.email}`).toBe(204);
}

/** Where the API writes the emails it sends (MAIL_OUTBOX_DIR, tests only). */
const OUTBOX = process.env.E2E_MAIL_OUTBOX;

export type SentMail = { to: string; subject: string; text: string };

/** The newest email to `to` whose subject matches, waiting up to 30 s for it to be sent. */
export async function mailTo(to: string, subject: RegExp): Promise<SentMail> {
  if (!OUTBOX) throw new Error('E2E_MAIL_OUTBOX is missing: the API must write emails there');
  const deadline = Date.now() + 30_000;
  let lastError: unknown = null;
  for (;;) {
    const names = existsSync(OUTBOX) ? readdirSync(OUTBOX).sort().reverse() : [];
    for (const name of names) {
      // Only finished emails: a `.tmp` file is still being written and is renamed when whole.
      if (!name.endsWith('.json')) continue;
      let mail: SentMail;
      try {
        mail = JSON.parse(readFileSync(join(OUTBOX, name), 'utf8')) as SentMail;
      } catch (error) {
        // Unreadable or not JSON: the next round reads it again, and the last error is reported.
        lastError = error;
        continue;
      }
      if (mail.to === to && subject.test(mail.subject)) return mail;
    }
    if (Date.now() > deadline) {
      const why = lastError ? ` (last file error: ${String(lastError)})` : '';
      throw new Error(`No email to ${to} matching ${subject}${why}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

/** The first link in an email's text that starts with `prefix`. */
export function linkIn(mail: SentMail, prefix: string): string {
  const found = mail.text.match(/https?:\/\/\S+/g)?.find((url) => url.startsWith(prefix));
  if (!found) throw new Error(`No ${prefix} link in "${mail.subject}"`);
  return found;
}

/** The authenticator app's 6-digit code (RFC 6238: SHA-1, 30 s) for a base32 secret. */
export function totp(secret: string, at = Date.now()): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const char of secret.replace(/[\s=]/g, '').toUpperCase())
    bits += alphabet.indexOf(char).toString(2).padStart(5, '0');
  const key = Buffer.from(bits.match(/.{8}/g)!.map((byte) => Number.parseInt(byte, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 30_000)));
  const hash = createHmac('sha1', key).update(counter).digest();
  const offset = hash[hash.length - 1]! & 0xf;
  return ((hash.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).toString().padStart(6, '0');
}

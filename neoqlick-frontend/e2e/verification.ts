import {
  expect,
  type APIRequestContext,
  type Browser,
  type BrowserContext,
  type Page,
} from '@playwright/test';
import { API_URL, chooseFile, fromOwnAddress, neoqlickUrl } from './helpers';
import { testPng } from './images';
import { VIDEOCHAT_TERMS_VERSION } from '../src/lib/videochat-terms';

/** The three 18+ apps, each with the path of its verification page. */
export const APPS = ['swipe', 'videochat', 'cruising'] as const;
export type VerificationApp = (typeof APPS)[number];

/** Puts a person in the apps: the rules and the consent, as the entry screen does through the API. */
export async function enterApps(
  request: APIRequestContext,
  token: string,
  apps: readonly VerificationApp[] = APPS,
) {
  const auth = { Authorization: `Bearer ${token}` };
  for (const app of apps) {
    // The video chat does not tell its rules' version: only its rules page knows it.
    const status = await request.get(`${API_URL}/${app}/me`, { headers: auth });
    expect(status.ok(), `${app} status`).toBeTruthy();
    const told = ((await status.json()) as { termsVersion: string }).termsVersion;
    const termsVersion = told || VIDEOCHAT_TERMS_VERSION;
    const entered = await request.put(`${API_URL}/${app}/me`, {
      headers: auth,
      data: { acceptTerms: true, consentSpecialData: true, termsVersion },
    });
    expect(entered.ok(), `${app} entry: ${entered.status()}`).toBeTruthy();
  }
}

/** A browser context of a person on one app's host, signed in with their access token. */
export async function onApp(
  browser: Browser,
  app: VerificationApp,
  token: string,
  baseURL: string | undefined,
  viewport?: { width: number; height: number },
): Promise<{ context: BrowserContext; page: Page }> {
  const base = neoqlickUrl(app, baseURL);
  const context = await browser.newContext({ baseURL: base, ...(viewport ? { viewport } : {}) });
  await fromOwnAddress(context);
  await context.addCookies([{ name: 'cq_at', value: token, url: base, httpOnly: true }]);
  return { context, page: await context.newPage() };
}

export const PHOTO_PICKER = 'Tu foto de verificación';
export const CONSENT = /Tengo 18 años o más, la persona de la foto soy yo/;
export const PENDING_TEXT = 'El equipo está revisando tu foto.';

/** Chooses a photo on the verification page, ticks the consent and sends it. */
export async function sendVerificationPhoto(
  page: Page,
  seed: number,
  until: string | RegExp = PENDING_TEXT,
) {
  const picker = page.getByLabel(PHOTO_PICKER, { exact: true });
  // The picker waits for the page to be ready: a file set before would be lost.
  await expect(picker).toBeEnabled();
  await chooseFile(page, { name: `me-${seed}.png`, mimeType: 'image/png', buffer: testPng(seed) });
  const send = page.getByRole('button', { name: 'Enviar para revisión', exact: true });
  await expect(send).toBeDisabled();
  await page.getByLabel(CONSENT).check();
  await expect(send).toBeEnabled();
  await send.click();
  await expect(page.getByText(until).first()).toBeVisible({ timeout: 30_000 });
}

/**
 * A GET from the page itself, so the browser resolves the host (the test runner's own requests
 * cannot resolve `*.localhost` everywhere) and sends the page's cookies.
 */
export async function probe(page: Page, path: string) {
  return page.evaluate(async (url) => {
    const response = await fetch(url, { redirect: 'manual' });
    return {
      status: response.status,
      cache: response.headers.get('cache-control'),
      type: response.headers.get('content-type') ?? '',
    };
  }, path);
}

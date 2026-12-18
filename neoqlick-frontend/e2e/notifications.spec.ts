import { expect, test } from '@playwright/test';
import {
  accountId,
  accountUrl,
  API_URL,
  createNeoqlickUser,
  deleteNeoqlickUser,
  neoqlickUrl,
  runTag,
  signIn,
} from './helpers';

/*
 * The notification centre: the bell in the app header (each host asks its own route handler),
 * the page on the app's own host (never indexed, "Mark all as read" works with JavaScript off)
 * and the settings on the account host. Ana enters Cruising and Cleo writes to her: one unread
 * entry in Cruising.
 */
test.use({
  launchOptions: { executablePath: process.env.E2E_CHROMIUM_PATH || undefined },
});

test('the bell, the centre page and the account settings', async ({ browser, request }) => {
  test.setTimeout(180_000);
  const tag = runTag();
  const people = ['ana', 'cleo'].map((name) => ({
    name,
    username: `${name}_${tag}`,
    email: `e2e-notif-${name}-${tag}@neoqlick.test`,
    password: `notif-pass-${tag}-0`,
  }));
  const [ana, cleo] = people as [(typeof people)[0], (typeof people)[0]];
  const [anaToken, cleoToken] = await Promise.all(
    people.map((person) => createNeoqlickUser(request, person)),
  );
  await accountId(request, anaToken!);

  const enter = async (token: string) => {
    const auth = { Authorization: `Bearer ${token}` };
    const status = await request.get(`${API_URL}/cruising/me`, { headers: auth });
    const { termsVersion } = (await status.json()) as { termsVersion: string };
    expect(
      (
        await request.put(`${API_URL}/cruising/me`, {
          headers: auth,
          data: { acceptTerms: true, consentSpecialData: true, termsVersion },
        })
      ).ok(),
    ).toBeTruthy();
    expect(
      (await request.patch(`${API_URL}/cruising/profile`, { headers: auth, data: {} })).ok(),
    ).toBeTruthy();
    return auth;
  };

  const context = await browser.newContext({ baseURL: neoqlickUrl('cruising') });
  try {
    const anaAuth = await enter(anaToken!);
    const cleoAuth = await enter(cleoToken!);
    const opened = await request.post(`${API_URL}/cruising/conversations`, {
      headers: anaAuth,
      data: { nickname: cleo.username },
    });
    const { id } = (await opened.json()) as { id: string };
    expect(
      (
        await request.post(`${API_URL}/cruising/conversations/${id}/messages`, {
          headers: cleoAuth,
          data: { text: 'Hola Ana' },
        })
      ).ok(),
    ).toBeTruthy();

    const page = await context.newPage();
    await signIn(page, ana, '/en/map');

    // The bell: named in words, with the count the server rendered.
    const bell = page.getByRole('link', { name: 'Notifications, 1 unread' });
    await expect(bell).toBeVisible();
    await expect(bell).toHaveAttribute('href', /\/notifications$/);

    // Its own route handler answers, never to a browser-chosen app, and no root path exists.
    const own = await page.request.get('/en/api/notifications?app=VIDEOCHAT');
    expect(own.status()).toBe(200);
    expect(own.headers()['cache-control']).toContain('no-store');
    const body = (await own.json()) as { app: number; total: number };
    expect(body.app).toBe(1);
    const root = await page.request.get('/api/notifications');
    expect(root.status()).toBe(404);

    // The centre: never indexed, the entry is there, and "Mark all as read" works without
    // JavaScript.
    const response = await page.goto('/en/notifications');
    expect(response?.headers()['x-robots-tag']).toContain('noindex');
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', /noindex/);
    await expect(page.getByText(ana.username)).toHaveCount(0);
    const quiet = await browser.newContext({
      baseURL: neoqlickUrl('cruising'),
      javaScriptEnabled: false,
      storageState: await context.storageState(),
    });
    const plain = await quiet.newPage();
    await plain.goto('/en/notifications');
    await plain.getByRole('button', { name: 'Mark all as read' }).click();
    await expect(plain.getByRole('button', { name: 'Mark all as read' })).toHaveCount(0);
    await quiet.close();
    await page.goto('/en/map');
    await expect(page.getByRole('link', { name: 'Notifications', exact: true })).toBeVisible();

    // The account host: per-app switches, quiet hours and the daily limit save.
    await page.goto(accountUrl('/en/notifications'));
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', /noindex/);
    await page.getByLabel('Turn on quiet hours').check();
    await page.getByLabel('From').fill('22:00');
    await page.getByLabel('To').fill('07:00');
    await page.getByLabel('Daily push limit').fill('20');
    await page.getByRole('button', { name: 'Save' }).last().click();
    await expect(page.getByText('Saved.')).toBeVisible();
    await page.reload();
    await expect(page.getByLabel('Daily push limit')).toHaveValue('20');
    await expect(page.getByRole('heading', { name: 'Devices' })).toBeVisible();
  } finally {
    await context.close();
    for (const person of people) await deleteNeoqlickUser(request, person);
  }
});

test('the Swipe and Videochat workers check a payload url against their own origin', async ({
  request,
}) => {
  for (const [host, worker] of [
    ['swipe', '/swipe-sw.js'],
    ['videochat', '/videochat-sw.js'],
  ] as const) {
    const response = await request.get(`${neoqlickUrl(host)}${worker}`);
    expect(response.ok(), worker).toBeTruthy();
    const source = await response.text();
    expect(source, worker).toContain('self.location.origin');
  }
});

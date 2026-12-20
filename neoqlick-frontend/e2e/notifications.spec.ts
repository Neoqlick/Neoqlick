import { expect, test, type APIRequestContext } from '@playwright/test';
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
import { VIDEOCHAT_TERMS_VERSION } from '../src/lib/videochat-terms';

/*
 * The notification centre: the bell in each app's header (each host asks its own route handler),
 * the page on the app's own host (never indexed, "Mark all as read" works with JavaScript off,
 * opening an entry marks it read and lands on the right host without a sign-in) and the settings
 * on the account host. Ana enters the three apps; Cleo writes to her in Cruising: two unread
 * entries there (a message and a wink) and none in Swipe or Videochat.
 */
test.use({
  launchOptions: { executablePath: process.env.E2E_CHROMIUM_PATH || undefined },
});

/** Enters an app through the API, as the other specs do, and returns the auth header. */
async function enter(
  request: APIRequestContext,
  token: string,
  app: 'cruising' | 'swipe' | 'videochat',
) {
  const auth = { Authorization: `Bearer ${token}` };
  const status = await request.get(`${API_URL}/${app}/me`, { headers: auth });
  // Videochat does not tell its rules' version: only its page knows it.
  const told = ((await status.json()) as { termsVersion: string }).termsVersion;
  const termsVersion = told || VIDEOCHAT_TERMS_VERSION;
  const entered = await request.put(`${API_URL}/${app}/me`, {
    headers: auth,
    data: { acceptTerms: true, consentSpecialData: true, termsVersion },
  });
  expect(entered.ok()).toBeTruthy();
  if (app === 'cruising') {
    const saved = await request.patch(`${API_URL}/cruising/profile`, { headers: auth, data: {} });
    expect(saved.ok()).toBeTruthy();
  }
  return auth;
}

test('the bell, the centre page and the account settings', async ({ browser, request }) => {
  test.setTimeout(360_000);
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

  const context = await browser.newContext({ baseURL: neoqlickUrl('cruising') });
  try {
    const anaAuth = await enter(request, anaToken!, 'cruising');
    await enter(request, anaToken!, 'swipe');
    await enter(request, anaToken!, 'videochat');
    const cleoAuth = await enter(request, cleoToken!, 'cruising');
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

    // A wink too: its entry's target marks nothing by itself.
    expect(
      (await request.put(`${API_URL}/cruising/winks/${ana.username}`, { headers: cleoAuth })).ok(),
    ).toBeTruthy();

    const page = await context.newPage();
    await signIn(page, ana, '/en/map');
    // Signing in lands on the Spanish home: go to the English page the checks are written for.
    await page.goto('/en/map');

    // The bell: named in words, with the count the server rendered.
    const bell = page.getByRole('link', { name: 'Notifications, 2 unread' });
    await expect(bell).toBeVisible();
    await expect(bell).toHaveAttribute('href', /\/notifications$/);

    // Its own route handler answers, never to a browser-chosen app, and no root path exists.
    const own = await page.request.get('/en/api/notifications?app=VIDEOCHAT');
    expect(own.status()).toBe(200);
    expect(own.headers()['cache-control']).toContain('no-store');
    const body = (await own.json()) as { app: number; total: number };
    expect(body.app).toBe(2);
    expect((await page.request.get('/api/notifications')).status()).toBe(404);

    // The Swipe and Videochat hosts each have their own bell and answer for their own app: none
    // unread there, whatever the query says.
    for (const host of ['swipe', 'videochat'] as const) {
      const other = await context.newPage();
      // The page is protected: the account's session signs Ana in here without a form.
      await other.goto(`${neoqlickUrl(host)}/en/notifications`);
      await expect(
        other.getByRole('banner').getByRole('link', { name: 'Notifications', exact: true }),
      ).toBeVisible();
      const answer = await other.request.get(
        `${neoqlickUrl(host)}/en/api/notifications?app=CRUISING`,
      );
      expect(answer.status()).toBe(200);
      expect(((await answer.json()) as { app: number }).app).toBe(0);
      await other.close();
    }

    // The centre: never indexed, the entry is there.
    await page.goto('/en/notifications');
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', /noindex/);

    // Opening the wink entry marks only it read (its target, the winks tab, marks nothing by
    // itself) and stays on Cruising's own host, still signed in; the message is still unread.
    await page
      .getByRole('link', { name: /winked at you/ })
      .first()
      .click();
    await page.waitForURL(/\/en\/notifications\?view=winks/);
    await expect(page).not.toHaveURL(/\/login/);
    await expect(
      page.getByRole('banner').getByRole('link', { name: 'Notifications, 1 unread' }),
    ).toBeVisible();

    // "Mark all as read" works without JavaScript: a second entry, then the plain form.
    expect(
      (
        await request.post(`${API_URL}/cruising/conversations/${id}/messages`, {
          headers: cleoAuth,
          data: { text: 'Otra vez' },
        })
      ).ok(),
    ).toBeTruthy();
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

    // The account host: one form, one save. Quiet hours, the daily limit and a kind's two switches
    // go in the same save. Ana's push is off, so the push switches are locked with their reason and
    // a save keeps what they held.
    const before = await request.get(`${API_URL}/notifications/preferences`, { headers: anaAuth });
    const held = (
      (await before.json()) as { kinds: { app: string; kind: string; push: boolean }[] }
    ).kinds.find((k) => k.app === 'CRUISING' && k.kind === 'FAVORITE_ACTIVITY')!.push;
    await page.goto(accountUrl('/en/notifications'));
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', /noindex/);
    await page.getByLabel('Turn on quiet hours').check();
    await page.getByLabel('From', { exact: true }).fill('22:00');
    await page.getByLabel('To', { exact: true }).fill('07:00');
    await page.getByLabel('Daily push limit').fill('20');
    const favourites = page.getByRole('row', { name: /Activity at your favourite spots/ });
    await expect(favourites.getByLabel('Activity at your favourite spots: Push')).toBeDisabled();
    await expect(favourites.getByText('Push is off')).toBeVisible();
    await favourites.getByLabel('Activity at your favourite spots: Centre').uncheck();
    await page.getByRole('button', { name: 'Save changes', exact: true }).click();
    await expect(page.getByText('Saved.').first()).toBeVisible();
    await page.reload();
    await expect(page.getByLabel('Daily push limit')).toHaveValue('20');
    await expect(page.getByRole('heading', { name: 'Devices' })).toBeVisible();
    await expect(
      page
        .getByRole('row', { name: /Activity at your favourite spots/ })
        .getByLabel('Activity at your favourite spots: Centre'),
    ).not.toBeChecked();
    const preferences = await request.get(`${API_URL}/notifications/preferences`, {
      headers: anaAuth,
    });
    const { kinds } = (await preferences.json()) as {
      kinds: { app: string; kind: string; centre: boolean; push: boolean }[];
    };
    const favourite = kinds.find((k) => k.app === 'CRUISING' && k.kind === 'FAVORITE_ACTIVITY');
    expect(favourite).toMatchObject({ centre: false, push: held });
    // Another kind of the same form was not touched by the save.
    expect(kinds.find((k) => k.app === 'CRUISING' && k.kind === 'MESSAGE')?.centre).toBe(true);
    const status = await request.get(`${API_URL}/cruising/me`, { headers: anaAuth });
    expect(((await status.json()) as { favoriteAlerts: boolean }).favoriteAlerts).toBe(held);
  } finally {
    await context.close();
    for (const person of people) await deleteNeoqlickUser(request, person);
  }
});

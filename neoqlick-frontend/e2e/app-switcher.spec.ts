import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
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
 * The app switcher: a button "Neoqlick apps" in every header (from 64rem; the drawer has the same
 * list below). Signed in, the apps the person has entered come first with their unread counts and
 * the others are under "Explore"; anonymous, the plain list of the three. Ana enters Cruising and
 * Swipe (not Videochat); Cleo writes to her in Cruising, so her only unread entry is there.
 */
test.use({
  launchOptions: { executablePath: process.env.E2E_CHROMIUM_PATH || undefined },
  viewport: { width: 1280, height: 800 },
});

/** Enters an app through the API, as the other specs do. */
async function enter(request: APIRequestContext, token: string, app: 'cruising' | 'swipe') {
  const auth = { Authorization: `Bearer ${token}` };
  const status = await request.get(`${API_URL}/${app}/me`, { headers: auth });
  const told = ((await status.json()) as { termsVersion: string }).termsVersion;
  const entered = await request.put(`${API_URL}/${app}/me`, {
    headers: auth,
    data: {
      acceptTerms: true,
      consentSpecialData: true,
      termsVersion: told || VIDEOCHAT_TERMS_VERSION,
    },
  });
  expect(entered.ok()).toBeTruthy();
  if (app === 'cruising') {
    const saved = await request.patch(`${API_URL}/cruising/profile`, { headers: auth, data: {} });
    expect(saved.ok()).toBeTruthy();
  }
  return auth;
}

const switcher = (page: Page) => page.getByRole('button', { name: 'Neoqlick apps' });
const panel = (page: Page) => page.getByRole('navigation', { name: 'Neoqlick apps' }).first();

test('a signed-in person sees the split and the counts, and lands signed in', async ({
  browser,
  request,
}) => {
  test.setTimeout(240_000);
  const tag = runTag();
  const people = ['ana', 'cleo'].map((name) => ({
    name,
    username: `${name}_${tag}`,
    email: `e2e-switch-${name}-${tag}@neoqlick.test`,
    password: `switch-pass-${tag}-0`,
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
    const cleoAuth = await enter(request, cleoToken!, 'cruising');
    const opened = await request.post(`${API_URL}/cruising/conversations`, {
      headers: anaAuth,
      data: { nickname: cleo.username },
    });
    const { id } = (await opened.json()) as { id: string };
    const write = async (text: string) =>
      expect(
        (
          await request.post(`${API_URL}/cruising/conversations/${id}/messages`, {
            headers: cleoAuth,
            data: { text },
          })
        ).ok(),
      ).toBeTruthy();
    await write('Hola Ana');

    const page = await context.newPage();
    // The browser never reaches the API: every request is the page's own host (or another app's).
    const toApi: string[] = [];
    const counts: string[] = [];
    page.on('request', (req) => {
      if (req.url().startsWith(new URL(API_URL).origin)) toApi.push(req.url());
      if (/\/api\/notifications/.test(req.url())) counts.push(req.url());
    });
    await signIn(page, ana, '/en/map');
    await page.goto('/en/map');

    // The split: the entered apps first (the current one marked, not a link), then "Explore".
    await expect(switcher(page)).toBeVisible();
    await expect(switcher(page)).toHaveAttribute('aria-expanded', 'false');
    await switcher(page).focus();
    await page.keyboard.press('Enter');
    await expect(switcher(page)).toHaveAttribute('aria-expanded', 'true');
    const nav = panel(page);
    await expect(nav.getByRole('heading', { name: 'Your apps' })).toBeVisible();
    await expect(nav.getByRole('heading', { name: 'Explore' })).toBeVisible();
    const current = nav.locator('[aria-current="true"]');
    await expect(current).toContainText('Cruising');
    await expect(current).toContainText('1');
    await expect(current.locator('a')).toHaveCount(0);
    // Swipe is entered with nothing unread; Videochat is to explore, and shows no count.
    const swipe = nav.getByRole('link', { name: 'Swipe', exact: true });
    const videochat = nav.getByRole('link', { name: /^Videochat/ });
    await expect(swipe).toBeFocused();
    await expect(videochat).not.toContainText(/\d/);
    // The links are the apps' own addresses, with no query.
    await expect(swipe).toHaveAttribute('href', /^https?:\/\/swipe\.[^?#]+$/);
    await expect(videochat).toHaveAttribute('href', /^https?:\/\/videochat\.[^?#]+$/);

    // Tab walks the links in order; Escape closes it and gives the focus back to the button.
    await page.keyboard.press('Tab');
    await expect(videochat).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(switcher(page)).toHaveAttribute('aria-expanded', 'false');
    await expect(switcher(page)).toBeFocused();
    // Space opens it too; a click outside closes it.
    await page.keyboard.press('Space');
    await expect(switcher(page)).toHaveAttribute('aria-expanded', 'true');
    await page.mouse.click(5, 400);
    await expect(switcher(page)).toHaveAttribute('aria-expanded', 'false');

    // The count follows the centre: a new entry (a message in the same conversation folds into
    // the first, so Cleo winks) and the panel opening asks again.
    expect(
      (await request.put(`${API_URL}/cruising/winks/${ana.username}`, { headers: cleoAuth })).ok(),
    ).toBeTruthy();
    const before = counts.length;
    await switcher(page).click();
    await expect(current).toContainText('2');
    expect(counts.length).toBe(before + 1);
    await switcher(page).click();
    expect(toApi).toEqual([]);
    // (the first one is the Spanish home the sign-in lands on)
    expect(
      counts.every((url) => /^\/(en|es)\/api\/notifications$/.test(new URL(url).pathname)),
    ).toBe(true);
    // The bell and the switcher share one request: opening the panel asked once (checked above).

    // The account host: the entered apps are links, none is current.
    await page.goto(accountUrl('/en'));
    await switcher(page).click();
    const account = panel(page);
    await expect(account.locator('[aria-current]')).toHaveCount(0);
    await expect(account.getByRole('link', { name: /^Cruising, 2 unread$/ })).toBeVisible();
    await expect(account.getByRole('link', { name: /^Videochat/ })).toBeVisible();

    // Following a link lands on the other app signed in, with no sign-in page in between.
    await account.getByRole('link', { name: 'Swipe', exact: true }).click();
    await page.waitForURL(/\/\/swipe\./);
    await expect(page).not.toHaveURL(/\/login/);
    await expect(switcher(page)).toBeVisible();
    await switcher(page).click();
    await expect(panel(page).locator('[aria-current="true"]')).toContainText('Swipe');
  } finally {
    await context.close();
    for (const person of people) await deleteNeoqlickUser(request, person);
  }
});

test('anonymous people get the plain list on every host, with no counts and no split', async ({
  browser,
}) => {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    for (const host of ['', 'cruising', 'swipe', 'videochat']) {
      await page.goto(`${neoqlickUrl(host)}/en`);
      await expect(switcher(page)).toBeVisible();
      await switcher(page).click();
      const nav = panel(page);
      for (const app of ['Cruising', 'Swipe', 'Videochat']) {
        await expect(nav.getByText(app, { exact: true }).first()).toBeVisible();
      }
      await expect(nav.getByRole('heading', { name: 'Your apps' })).toHaveCount(0);
      await expect(nav.getByRole('heading', { name: 'Explore' })).toHaveCount(0);
      await expect(nav).not.toContainText(/unread|\d/);
      // Nothing about a person is in the page's HTML: no rendered count (the messages' templates
      // are the same for everyone) and no split (its headings are rendered only for a session).
      const html = await (await page.request.get(page.url())).text();
      expect(html).not.toMatch(/, \d+ unread/);
      expect(html).not.toMatch(/<h[1-6][^>]*>\s*Your apps/);
      expect(html).toContain('Neoqlick apps');
    }
    // The route handler needs a session: an anonymous request is refused, never cached.
    const answer = await page.request.get(`${neoqlickUrl('cruising')}/en/api/notifications`);
    expect(answer.status()).toBe(401);
    expect(answer.headers()['cache-control']).toContain('no-store');
  } finally {
    await context.close();
  }
});

test('under 64rem the drawer lists the same apps, with or without JavaScript', async ({
  browser,
}) => {
  for (const javaScriptEnabled of [true, false]) {
    const context = await browser.newContext({
      javaScriptEnabled,
      viewport: { width: 600, height: 800 },
    });
    try {
      const page = await context.newPage();
      await page.goto(`${neoqlickUrl('swipe')}/en`);
      // The header's button is for wide screens; the list is in the drawer.
      await expect(switcher(page)).toBeHidden();
      const drawer = page.locator('dialog');
      // Swipe is the current app: marked, and not a link to itself.
      await expect(drawer.locator('span[aria-current="true"]')).toContainText('Swipe');
      for (const host of ['cruising', 'videochat', '']) {
        const origin = neoqlickUrl(host);
        await expect(
          drawer.locator(`a[href^="${origin}"]`).first(),
          host || 'portal',
        ).toBeAttached();
      }
      await expect(drawer.locator(`a[href^="${neoqlickUrl('swipe')}"]`)).toHaveCount(0);
      // Without JavaScript only the links in the HTML can be shown: the drawer cannot open.
      if (javaScriptEnabled) {
        await page.getByRole('button', { name: 'Menu' }).click();
        await expect(drawer.getByRole('link', { name: /^Cruising/ })).toBeVisible();
      }
    } finally {
      await context.close();
    }
  }
});

test('in a call the drawer asks before leaving: declined it stays open, accepted it goes', async ({
  browser,
}) => {
  const context = await browser.newContext({ viewport: { width: 600, height: 800 } });
  try {
    const page = await context.newPage();
    const start = `${neoqlickUrl('videochat')}/en`;
    await page.goto(start);
    // What a call's screen sets while it is on (the unit tests cover the screens that set it).
    await page.evaluate(() => document.documentElement.setAttribute('data-nq-realtime', '1'));
    const asked: string[] = [];
    let accept = false;
    page.on('dialog', (dialog) => {
      asked.push(dialog.message());
      return accept ? dialog.accept() : dialog.dismiss();
    });
    await page.getByRole('button', { name: 'Menu' }).click();
    const drawer = page.locator('dialog');
    await expect(drawer).toBeVisible();
    const cruising = drawer.getByRole('link', { name: /^Cruising/ });
    await cruising.click();
    await expect.poll(() => asked.length).toBe(1);
    // Declined: still on the page, drawer still open (give a wrong close the time to happen).
    await page.waitForTimeout(300);
    expect(page.url()).toBe(start);
    await expect(drawer).toBeVisible();
    accept = true;
    await Promise.all([page.waitForURL(/\/\/cruising\./), cruising.click()]);
    expect(asked).toHaveLength(2);
  } finally {
    await context.close();
  }
});

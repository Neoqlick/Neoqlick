import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import {
  API_URL,
  createNeoqlickUser,
  deleteNeoqlickUser,
  fromOwnAddress,
  neoqlickUrl,
  runTag,
} from './helpers';

/*
 * The app host, app.neoqlick.localhost: the three apps under their folders with one session. A
 * person signs in once, from the page they asked for, and opens the map, the deck, the video
 * chat's home and its room without signing in again; an app they have not entered shows its entry.
 */
test.use({
  launchOptions: { executablePath: process.env.E2E_CHROMIUM_PATH || undefined },
});

const app = neoqlickUrl('app');
const open: BrowserContext[] = [];

/** Opens a page of the app host: it is served there, asks nobody to sign in and is `noindex`. */
async function visit(page: Page, path: string) {
  const response = await page.goto(`${app}${path}`);
  expect(response?.status(), path).toBe(200);
  expect(response?.headers()['x-robots-tag'], path).toBe('noindex');
  expect(page.url(), path).toBe(`${app}${path}`);
}

/** Whether a page may open a WebSocket of the API (its `Origin` is the page's). */
function opensSocket(page: Page, name: 'videochat' | 'swipe') {
  const url = `${API_URL.replace(/^http/, 'ws')}/${name}/ws`;
  return page.evaluate(
    (address) =>
      new Promise<boolean>((resolve) => {
        const socket = new WebSocket(address);
        socket.onopen = () => {
          socket.close();
          resolve(true);
        };
        socket.onerror = () => resolve(false);
      }),
    url,
  );
}

test('one sign-in opens the three apps on the app host, each with its own entry', async ({
  browser,
  request,
}) => {
  test.setTimeout(120_000);
  const tag = runTag();
  const user = {
    name: 'shell',
    username: `shell_${tag}`,
    email: `e2e-shell-${tag}@neoqlick.test`,
    password: `shell-pass-${tag}-0`,
  };
  await createNeoqlickUser(request, user);
  try {
    const context = await browser.newContext({ locale: 'es-ES' });
    open.push(context);
    await fromOwnAddress(context);
    const page = await context.newPage();

    // Each page works under the policy of its app's folder (a production build sends one).
    const blocked: string[] = [];
    page.on('console', (message) => {
      if (/Content Security Policy/i.test(message.text())) blocked.push(message.text());
    });

    // Signed out, a page asks to sign in on the account host, and comes back to that page.
    await page.goto(`${app}/es/cruising/map?x=1`);
    await expect(page).toHaveURL(/account\.[^/]+\/es\/login/);
    await page.getByLabel('Correo electrónico').fill(user.email);
    await page.getByLabel('Contraseña', { exact: true }).fill(user.password);
    await page.getByRole('button', { name: 'Entrar', exact: true }).click();
    await expect(page).toHaveURL(`${app}/es/cruising/map?x=1`);
    const cookies = await context.cookies(app);
    const session = cookies.find((cookie) => cookie.name === 'cq_rt');
    expect(session?.domain).toBe(new URL(app).hostname);
    expect(session?.httpOnly).toBe(true);
    expect(cookies.some((cookie) => cookie.name.startsWith('cq_sso_'))).toBe(false);

    // From here on nothing may lead to the account host: one sign-in is enough.
    const asked: string[] = [];
    page.on('framenavigated', (frame) => {
      if (frame === page.mainFrame() && !frame.url().startsWith(app)) asked.push(frame.url());
    });
    await visit(page, '/es/cruising/map');
    await expect(page.locator('.leaflet-container')).toBeVisible();
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
      'href',
      `${neoqlickUrl('cruising')}/es/map`,
    );

    // The home is Discover, and Swipe, which this person has not entered, shows its entry.
    await page.goto(`${app}/`);
    await expect(page).toHaveURL(`${app}/es/swipe/deck`);
    await visit(page, '/es/swipe/deck');
    await expect(page.getByLabel(/Tengo 18 años o más/)).toBeVisible();
    await page.getByLabel(/Tengo 18 años o más/).check();
    await page.getByLabel(/Consiento que Neoqlick trate datos/).check();
    await page.getByRole('button', { name: 'Entrar' }).click();
    await expect(page.getByLabel(/Tengo 18 años o más/)).toBeHidden();
    await expect(page).toHaveURL(`${app}/es/swipe/deck`);

    // Links keep the app's folder, and following one stays on this host.
    await page.getByRole('button', { name: /^Menú — / }).click();
    await page.getByRole('dialog').getByRole('link', { name: 'Ahora', exact: true }).click();
    await expect(page).toHaveURL(`${app}/es/swipe/now`);

    // A person's page has no address at the root here: it is the app's route.
    await visit(page, '/es/swipe/me');
    const seeIt = page.locator(`a[href="/es/swipe/people/${user.username}"]`).first();
    await expect(seeIt).toBeVisible();
    await seeIt.click();
    await expect(page).toHaveURL(`${app}/es/swipe/people/${user.username}`);
    await expect(page.locator('h1')).toBeVisible();
    expect(await opensSocket(page, 'swipe')).toBe(true);

    // Entering Swipe entered nothing else.
    await visit(page, '/es/videochat');
    await expect(page.locator('h1')).toBeVisible();
    await visit(page, '/es/videochat/room');
    await expect(page.locator('input[type="checkbox"]').first()).toBeVisible();
    expect(await opensSocket(page, 'videochat')).toBe(true);
    await visit(page, '/es/cruising/me');
    await expect(page.locator('input[type="checkbox"]').first()).toBeVisible();
    expect(asked).toEqual([]);
    expect(blocked).toEqual([]);

    // Signing out ends this host's session: the next page asks to sign in again, with no silent way in.
    await page.goto(`${app}/es/swipe/deck`);
    await page.getByRole('button', { name: /^Menú — / }).click();
    await page.getByRole('button', { name: 'Salir', exact: true }).click();
    await expect(page).toHaveURL(/account\.[^/]+\/es\/login/);
    expect((await context.cookies(app)).some((cookie) => cookie.name === 'cq_rt')).toBe(false);
    await page.goto(`${app}/es/cruising/map`);
    await expect(page).toHaveURL(/account\.[^/]+\/es\/login/);
  } finally {
    await Promise.all(open.splice(0).map((context) => context.close()));
    await deleteNeoqlickUser(request, user);
  }
});

test('the app host has no sitemap, panel or app’s worker, and blocks no crawler', async ({
  request,
}) => {
  const robots = await request.get(`${app}/robots.txt`);
  expect(await robots.text()).not.toMatch(/Disallow|Sitemap/i);
  expect(robots.headers()['x-robots-tag']).toBe('noindex');
  for (const path of [
    '/sitemap.xml',
    '/swipe-sw.js',
    '/es/admin',
    '/es/notifications',
    '/es/shell_nobody',
    '/swipe/ws',
  ]) {
    const response = await request.get(`${app}${path}`);
    expect(response.status(), path).toBe(404);
    expect(response.headers()['x-robots-tag'], path).toBe('noindex');
  }
  for (const path of ['/manifest.webmanifest', '/app-sw.js', '/app-offline.html']) {
    const response = await request.get(`${app}${path}`);
    expect(response.status(), path).toBe(200);
    expect(response.headers()['x-robots-tag'], path).toBe('noindex');
  }
  expect((await request.get(`${neoqlickUrl('swipe')}/app-sw.js`)).status()).toBe(404);
  // A name that is none of ours, though it starts the same, is still nothing.
  expect((await request.get(`${neoqlickUrl('apps')}/es`)).status()).toBe(404);
});

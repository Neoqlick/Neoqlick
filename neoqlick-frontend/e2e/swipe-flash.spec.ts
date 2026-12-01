import { expect, test, type BrowserContext } from '@playwright/test';
import { createNeoqlickUser, deleteNeoqlickUser, neoqlickUrl, runTag, signIn } from './helpers';

/*
 * Flash is off until its last pull request (design flash-v3, R16): for a person it is closed to,
 * Create and My Flashes do not exist. The page answers 404 like any page of Swipe that is off, the
 * bottom bar and the menu have no entry for it, and the browser never asks for anything of Flash.
 * The whole journey (publish, list, block, delete) joins this spec when the switch can be turned
 * on, with the last pull request.
 */
test.use({
  launchOptions: { executablePath: process.env.E2E_CHROMIUM_PATH || undefined },
});

const open: BrowserContext[] = [];

test('with Flash closed to a member, Create is a 404 and has no entry anywhere', async ({
  browser,
  request,
  baseURL,
}) => {
  test.setTimeout(90_000);
  const tag = runTag();
  const base = neoqlickUrl('swipe', baseURL);
  const user = {
    name: 'flash',
    username: `flash_${tag}`,
    nickname: `flash_${tag}`,
    email: `e2e-swipe-flash-${tag}@neoqlick.test`,
    password: `swipe-pass-${tag}-0`,
  };
  await createNeoqlickUser(request, user);

  try {
    const context = await browser.newContext({ baseURL: base });
    open.push(context);
    const page = await context.newPage();
    const asked: string[] = [];
    page.on('request', (one) => asked.push(new URL(one.url()).pathname));

    await signIn(page, user, '/es/swipe/deck');
    await expect(page).toHaveURL(`${base}/es/deck`);

    const response = await page.goto('/es/create');
    expect(response?.status()).toBe(404);
    expect(response?.headers()['cache-control'] ?? '').not.toContain('public');
    await expect(page.getByRole('heading', { name: 'Flash' })).toHaveCount(0);

    // No tab and no menu entry leads to it, on the deck, at a phone's width as well.
    await page.setViewportSize({ width: 360, height: 780 });
    await page.goto('/es/deck');
    await expect(page.getByRole('link', { name: 'Crear', exact: true })).toHaveCount(0);
    await expect(page.locator('a[href$="/create"]')).toHaveCount(0);

    // And the browser asked for nothing of Flash, here or anywhere else.
    expect(asked.filter((path) => /flash/i.test(path))).toEqual([]);
  } finally {
    await Promise.all(open.splice(0).map((context) => context.close()));
    await deleteNeoqlickUser(request, user);
  }
});

import { expect, test, type BrowserContext } from '@playwright/test';
import { createNeoqlickUser, deleteNeoqlickUser, neoqlickUrl, runTag, signIn } from './helpers';

/*
 * Flash, Now and Live are always on (there is no feature switch): a member who has not entered
 * Swipe gets the entry step on Create, like on any page of the app, and one who has entered gets
 * the Flash form and the bottom bar's entry. The browser asks for no Flash media before there is
 * a Flash to show.
 */
test.use({
  launchOptions: { executablePath: process.env.E2E_CHROMIUM_PATH || undefined },
});

const open: BrowserContext[] = [];

test('Flash is open to a member who entered: the entry step first, then the form and the bar', async ({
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

    // Not entered yet: Create is the entry step, with no Flash form.
    const closed = await page.goto('/es/create');
    expect(closed?.status()).toBe(200);
    await expect(page.getByLabel(/Tengo 18 años o más/)).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Publicar un Flash' })).toHaveCount(0);

    await page.getByLabel(/Tengo 18 años o más/).check();
    await page.getByLabel(/Consiento que Neoqlick trate datos/).check();
    await page.getByRole('button', { name: 'Entrar' }).click();
    await expect(page.getByLabel(/Tengo 18 años o más/)).toBeHidden();

    // Entered: the form and My Flashes, and the bottom bar has the entry, at a phone's width too.
    const entered = await page.goto('/es/create');
    expect(entered?.status()).toBe(200);
    expect(entered?.headers()['cache-control'] ?? '').not.toContain('public');
    await expect(page.getByRole('heading', { level: 1, name: 'Flash' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Publicar un Flash' })).toBeVisible();
    await page.setViewportSize({ width: 360, height: 780 });
    await page.goto('/es/deck');
    await expect(page.getByRole('link', { name: 'Crear', exact: true })).toBeVisible();

    // Nothing of the Flash media is requested until there is a Flash to show.
    expect(asked.filter((path) => /flash-file/i.test(path))).toEqual([]);
  } finally {
    await Promise.all(open.splice(0).map((context) => context.close()));
    await deleteNeoqlickUser(request, user);
  }
});

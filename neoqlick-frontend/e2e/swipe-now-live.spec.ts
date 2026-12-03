import { expect, test, type BrowserContext } from '@playwright/test';
import { createNeoqlickUser, deleteNeoqlickUser, neoqlickUrl, runTag, signIn } from './helpers';

test.use({
  launchOptions: { executablePath: process.env.E2E_CHROMIUM_PATH || undefined },
});

const open: BrowserContext[] = [];

test('Swipe Now and Live routes load for an entered member without requesting geolocation', async ({
  browser,
  request,
  baseURL,
}) => {
  test.setTimeout(90_000);
  const tag = runTag();
  const base = neoqlickUrl('swipe', baseURL);
  const user = {
    name: 'social',
    username: `social_${tag}`,
    nickname: `social_${tag}`,
    email: `e2e-swipe-social-${tag}@neoqlick.test`,
    password: `swipe-pass-${tag}-0`,
  };
  await createNeoqlickUser(request, user);

  try {
    const context = await browser.newContext({ baseURL: base });
    open.push(context);
    const page = await context.newPage();

    // Verify neither Now nor Live ever invokes browser geolocation.
    await page.addInitScript(() => {
      const calls: string[] = [];
      (window as unknown as { __geoCalls: string[] }).__geoCalls = calls;
      Object.defineProperty(navigator, 'geolocation', {
        value: {
          getCurrentPosition: () => {
            calls.push('getCurrentPosition');
          },
          watchPosition: () => {
            calls.push('watchPosition');
            return 0;
          },
          clearWatch: () => {},
        },
        configurable: true,
      });
    });

    // Each navigation runs the init script again, so every page is checked right after it loads.
    const geoCalls = () =>
      page.evaluate(() => (window as unknown as { __geoCalls: string[] }).__geoCalls);

    await signIn(page, user, '/es/swipe/deck');
    await expect(page).toHaveURL(`${base}/es/deck`);

    // Now, Live and Go Live are always on, but only past the entry step (the rules and consent).
    await page.getByLabel(/Tengo 18 años o más/).check();
    await page.getByLabel(/Consiento que Neoqlick trate datos/).check();
    await page.getByRole('button', { name: 'Entrar' }).click();
    await expect(page.getByLabel(/Tengo 18 años o más/)).toBeHidden();

    const nowResponse = await page.goto('/es/now');
    expect(nowResponse?.status()).toBe(200);
    await expect(page.locator('h1')).toBeVisible();
    expect(await geoCalls()).toEqual([]);

    // Live directory + Go Live studio.
    const liveResponse = await page.goto('/es/live');
    expect(liveResponse?.status()).toBe(200);
    await expect(page.locator('h1')).toBeVisible();
    await expect(page.locator('a[href$="/live/go"]').first()).toBeVisible();
    expect(await geoCalls()).toEqual([]);

    const goResponse = await page.goto('/es/live/go');
    expect(goResponse?.status()).toBe(200);
    await expect(page.locator('h1')).toBeVisible();
    expect(await geoCalls()).toEqual([]);
  } finally {
    await Promise.all(open.splice(0).map((context) => context.close()));
    await deleteNeoqlickUser(request, user);
  }
});

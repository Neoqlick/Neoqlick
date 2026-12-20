import { expect, test, type Page } from '@playwright/test';
import { createNeoqlickUser, deleteNeoqlickUser, neoqlickUrl, runTag, signIn } from './helpers';

/*
 * The offline page and what the service workers keep, in a real browser. The workers are
 * registered by hand (the apps register them only in a production build).
 */
test.use({
  launchOptions: { executablePath: process.env.E2E_CHROMIUM_PATH || undefined },
});

const APPS = [
  { app: 'cruising', script: '/cruising-sw.js', old: 'neoqlick-cruising-shell-' },
  { app: 'swipe', script: '/swipe-sw.js', old: 'neoqlick-swipe-shell-' },
  { app: 'videochat', script: '/videochat-sw.js', old: 'neoqlick-videochat-shell-' },
] as const;

const SEVEN = ['en', 'es', 'fr', 'de', 'it', 'pt', 'pt-BR'];

async function install(page: Page, script: string) {
  await page.evaluate(async (path) => {
    await navigator.serviceWorker.register(path, { scope: '/' });
    await navigator.serviceWorker.ready;
  }, script);
  // A page that began loading before the worker was active may never be claimed (a navigation
  // that commits just after `claim()`): the next load is controlled.
  if (!(await page.evaluate(() => navigator.serviceWorker.controller !== null))) {
    await page.reload();
  }
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
}

const cacheKeys = (page: Page) =>
  page.evaluate(async () => {
    const entries: { cache: string; url: string }[] = [];
    for (const name of await caches.keys()) {
      for (const request of await (await caches.open(name)).keys()) {
        entries.push({ cache: name, url: new URL(request.url).pathname });
      }
    }
    return entries;
  });

for (const { app, script, old } of APPS) {
  test.describe(app, () => {
    test('the offline page is served when the network fails and lists seven languages', async ({
      page,
      context,
      baseURL,
    }) => {
      const home = `${neoqlickUrl(app, baseURL)}/en`;
      await page.goto(home);
      await install(page, script);
      await context.setOffline(true);
      await page.goto(home).catch(() => undefined);
      await expect(page.getByRole('heading', { level: 1, name: "You're offline" })).toBeVisible();
      const sections = page.locator('main section[lang]');
      await expect(sections).toHaveCount(7);
      expect(
        await sections.evaluateAll((nodes) => nodes.map((n) => n.getAttribute('lang'))),
      ).toEqual(SEVEN);
      await expect(page.getByRole('link', { name: 'Réessayer' })).toBeVisible();
      await context.setOffline(false);
    });

    test('no page of the app is kept or served offline', async ({
      page,
      context,
      request,
      baseURL,
    }) => {
      const origin = neoqlickUrl(app, baseURL);
      const home = `${origin}/en`;
      // A page that stays on the app's own host (the terms live on the portal).
      const rules = `${home}/rules`;
      // A signed-in page, the kind a shared phone must keep nothing of.
      const mine = `${origin}/en/me`;
      const tag = runTag();
      const person = {
        email: `e2e-offline-${app}-${tag}@neoqlick.test`,
        password: `offline-${tag}-0-pw`,
        name: `Offline ${tag}`,
      };
      await createNeoqlickUser(request, person);
      try {
        await signIn(page, person, '/en/me', origin);
        await page.goto(home);
        await install(page, script);
        // Pages visited online while the worker controls them, signed in or not.
        await page.goto(home);
        await page.goto(rules, { waitUntil: 'networkidle' });
        await page.goto(mine);
        // The worker stores after it answers: give a page it wrongly kept the time to land.
        await page.waitForTimeout(500);
        expect(new URL(page.url()).origin).toBe(origin);
        const kept = await cacheKeys(page);
        // The shell is there (the check below is not about an empty cache) and nothing else is.
        expect(kept.map((entry) => entry.url)).toContain(`/${app}-offline.html`);
        for (const { url } of kept) {
          expect(url).toMatch(
            new RegExp(`^(/${app}-offline\\.html|/neoqlick/(png|svg)/[\\w.-]+|/_next/static/.+)$`),
          );
        }
        // No page of any language, signed in or not.
        expect(kept.some(({ url }) => /^\/(en|es|fr|de|it|pt)(\/|$)/.test(url))).toBe(false);
        await context.setOffline(true);
        for (const path of [rules, mine]) {
          await page.goto(path).catch(() => undefined);
          await expect(
            page.getByRole('heading', { level: 1, name: "You're offline" }),
          ).toBeVisible();
        }
        await context.setOffline(false);
      } finally {
        await deleteNeoqlickUser(request, person);
      }
    });

    test('a worker of the previous build is replaced and its cache deleted', async ({
      page,
      baseURL,
    }) => {
      const origin = neoqlickUrl(app, baseURL);
      const real = await (await page.request.get(`${origin}${script}`)).text();
      const previous = real.replace(new RegExp(`'${old}[^']+'`), `'${old}previous'`);
      expect(previous).not.toBe(real);
      // The browser sees an older release of the worker first: a production build registers the
      // worker as the app opens, so the page's own registration gets the older file.
      await page.context().route(`**${script}`, (route) =>
        route.fulfill({
          contentType: 'text/javascript',
          headers: { 'Cache-Control': 'no-cache' },
          body: previous,
        }),
      );
      await page.goto(`${origin}/en`);
      await install(page, script);
      await expect
        .poll(async () => (await page.evaluate(() => caches.keys())).sort())
        .toEqual([`${old}previous`]);
      // The next visit finds the current build's worker.
      await page.context().unroute(`**${script}`);
      await page.evaluate(async (path) => {
        const registration = (await navigator.serviceWorker.getRegistration(path))!;
        await registration.update();
      }, script);
      await expect
        .poll(async () => page.evaluate(() => caches.keys()), { timeout: 15_000 })
        .toEqual([expect.stringMatching(new RegExp(`^${old}(?!previous$).+`))]);
    });
  });
}

import { expect, test, type Locator, type Page } from '@playwright/test';
import { accountUrl, createNeoqlickUser, neoqlickUrl, runTag } from './helpers';

/*
 * The headers on a phone (360 and 390 px wide): every menu a header opens lies inside the screen,
 * and the header is one row, with no label broken over two lines. It started from the portal's
 * "Neoqlick apps" panel, anchored to a button in the middle of the header, running off the left
 * edge. Checked on the portal in its six languages (German is the longest), on the account host
 * and on each app's host.
 */
test.use({
  isMobile: true,
  hasTouch: true,
  launchOptions: { executablePath: process.env.E2E_CHROMIUM_PATH || undefined },
});

const SIZES = [
  { width: 360, height: 780 },
  { width: 390, height: 844 },
];

/**
 * The box of a menu lies fully inside the width of the screen. A drawer slides in, so the box is
 * read until it settles (a menu that never gets inside fails after the timeout).
 */
async function expectInside(page: Page, menu: Locator, width: number) {
  await expect(menu).toBeVisible();
  await expect
    .poll(
      async () => {
        const box = await menu.boundingBox();
        return box !== null && box.x >= 0 && box.x + box.width <= width;
      },
      { message: 'the open menu lies inside the screen' },
    )
    .toBe(true);
  // Nothing of the page scrolls sideways either.
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
    width,
  );
}

/** How many lines of text an element's content takes: 1 when nothing wraps. */
function lines(target: Locator) {
  return target.evaluate((element) => {
    const tops = new Set<number>();
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!node.textContent?.trim()) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      for (const rect of range.getClientRects()) {
        if (rect.width > 0) tops.add(Math.round(rect.top));
      }
    }
    return tops.size;
  });
}

/** The header is one row: its labels do not wrap and its height is a button and its padding. */
async function expectOneRow(header: Locator, labels: Locator[], maxHeight?: number) {
  for (const label of labels) expect(await lines(label), 'a label wraps').toBe(1);
  const box = await header.boundingBox();
  if (maxHeight !== undefined) expect(box!.height).toBeLessThanOrEqual(maxHeight);
}

const PORTAL = [
  { locale: 'es', switcher: 'Apps de Neoqlick' },
  { locale: 'en', switcher: 'Neoqlick apps' },
  { locale: 'de', switcher: 'Neoqlick-Apps' },
  { locale: 'fr', switcher: 'Applis Neoqlick' },
  { locale: 'it', switcher: 'App di Neoqlick' },
  { locale: 'pt', switcher: 'Apps da Neoqlick' },
];

for (const size of SIZES) {
  test.describe(`${size.width} px`, () => {
    test.use({ viewport: size });

    for (const { locale, switcher } of PORTAL) {
      test(`portal in ${locale}: one row, the apps panel and the language menu fit`, async ({
        page,
        baseURL,
      }) => {
        await page.goto(`${neoqlickUrl('', baseURL)}/${locale}`);
        const header = page.getByRole('banner');
        const button = header.getByRole('button', { name: switcher });
        await expectOneRow(
          header,
          [button, header.locator('a[href*="account"]'), header.locator('summary')],
          76,
        );

        await button.click();
        const panel = button.locator('xpath=following-sibling::div');
        await expectInside(page, panel, size.width);
        // Escape still closes it and gives the focus back to the button.
        await page.keyboard.press('Escape');
        await expect(panel).toBeHidden();
        await expect(button).toBeFocused();

        await header.locator('summary').click();
        await expectInside(page, header.locator('details ul'), size.width);
      });
    }

    test('the account host: the apps panel, the language menu and one row', async ({
      page,
      context,
      request,
    }) => {
      const tag = runTag();
      const token = await createNeoqlickUser(request, {
        name: `Mobile ${tag}`,
        email: `e2e-mobile-${tag}@neoqlick.test`,
        password: `mobile-pass-${tag}-0`,
      });
      await context.addCookies([
        { name: 'cq_at', value: token, url: accountUrl(), httpOnly: true },
      ]);
      await page.goto(accountUrl('/es'));
      const bar = page.locator('aside');
      const button = bar.getByRole('button', { name: 'Apps de Neoqlick' });
      await expectOneRow(bar, [
        button,
        bar.locator('summary'),
        bar.getByRole('button', { name: 'Cerrar sesión' }),
      ]);

      await button.click();
      await expectInside(page, button.locator('xpath=following-sibling::div'), size.width);
      await page.keyboard.press('Escape');
      await bar.locator('summary').click();
      await expectInside(page, bar.locator('details ul'), size.width);
    });

    for (const app of ['cruising', 'swipe', 'videochat']) {
      test(`${app}: a one-row header and a menu drawer inside the screen`, async ({
        page,
        baseURL,
      }) => {
        await page.goto(`${neoqlickUrl(app, baseURL)}/es`);
        const header = page.getByRole('banner');
        const trigger = header.getByRole('button', { name: 'Menú' });
        await expectOneRow(header, [], 76);
        // Below 64rem the drawer has the apps' list: the header keeps no switcher button.
        await expect(header.getByRole('button', { name: 'Apps de Neoqlick' })).toBeHidden();
        await trigger.click();
        await expectInside(page, page.getByRole('dialog', { name: 'Menú' }), size.width);
      });
    }
  });
}

import { expect, test, type Page } from '@playwright/test';
import { neoqlickUrl } from './helpers';

/*
 * The three 18+ landings: the header's main links from 64rem (and none under it), the compact
 * 18+ notice before the first action, one h1, and the illustration hidden from assistive tech.
 */
test.use({
  launchOptions: { executablePath: process.env.E2E_CHROMIUM_PATH || undefined },
});

const LANDINGS = [
  { app: 'cruising', first: 'Abrir el mapa', header: ['Mapa', 'Lugares'], notice: 'Solo adultos' },
  { app: 'swipe', first: 'Crear una cuenta', header: [], notice: 'Contenido para adultos' },
  { app: 'videochat', first: 'Crear cuenta', header: [], notice: 'Contenido para adultos' },
] as const;

async function top(page: Page, locator: ReturnType<Page['locator']>) {
  const box = await locator.boundingBox();
  expect(box).not.toBeNull();
  return box!.y;
}

for (const { app, first, header, notice: wording } of LANDINGS) {
  test(`${app}: notice before the first action, one h1, decorative art`, async ({
    page,
    baseURL,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${neoqlickUrl(app, baseURL)}/es`);
    await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
    const notice = page.getByRole('note').first();
    await expect(notice).toBeVisible();
    await expect(notice).toContainText(wording);
    const action = page.getByRole('link', { name: first, exact: true }).first();
    expect(await top(page, notice)).toBeLessThan(await top(page, action));
    // The first action is on the first screen of a phone.
    expect(await top(page, action)).toBeLessThan(844);
    await expect(page.locator('main svg[aria-hidden="true"]').first()).toBeAttached();
  });

  test(`${app}: the header shows its links from 64rem only`, async ({ page, baseURL }) => {
    const banner = page.getByRole('banner');
    await page.setViewportSize({ width: 1024, height: 768 });
    await page.goto(`${neoqlickUrl(app, baseURL)}/es`);
    for (const name of header) {
      await expect(banner.getByRole('link', { name, exact: true })).toBeVisible();
    }
    // Signing in and up is the landing's and the drawer's, not the header's.
    await expect(banner.getByRole('link', { name: 'Iniciar sesión' })).toHaveCount(0);
    await expect(banner.getByRole('link', { name: 'Crear cuenta' })).toHaveCount(0);
    // No horizontal overflow.
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);

    await page.setViewportSize({ width: 1023, height: 768 });
    for (const name of header) {
      await expect(banner.getByRole('link', { name, exact: true })).toBeHidden();
    }
    await expect(banner.getByRole('button', { name: 'Menú' })).toBeVisible();
  });
}

test('the current page is marked in the header', async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`${neoqlickUrl('cruising', baseURL)}/es/places`);
  const banner = page.getByRole('banner');
  await expect(banner.getByRole('link', { name: 'Lugares', exact: true })).toHaveAttribute(
    'aria-current',
    'page',
  );
  await expect(banner.getByRole('link', { name: 'Mapa', exact: true })).not.toHaveAttribute(
    'aria-current',
    'page',
  );
});

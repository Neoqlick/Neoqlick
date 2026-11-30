import { expect, test, type Page } from '@playwright/test';
import { neoqlickUrl } from './helpers';

/*
 * Cruising's map on its own host: the markers are grouped (a group is one button with a count, at
 * least 44 px), a group opens by zooming in and keeps the keyboard focus, the last view survives a
 * reload in the same tab, and the city page filters by type with plain links.
 */
test.use({ launchOptions: { executablePath: process.env.E2E_CHROMIUM_PATH || undefined } });

async function openMap(page: Page, base: string) {
  await page.goto(`${base}/en/map`);
  await expect(page.getByRole('region', { name: 'Map of cruising spots' })).toBeVisible();
}

test('a group is one 44 px button that zooms in from the keyboard and keeps the focus', async ({
  page,
  baseURL,
}) => {
  const base = neoqlickUrl('cruising', baseURL);
  await openMap(page, base);
  const group = page.getByRole('button', { name: /\d+ places, zoom in/ }).first();
  // Needs a database with several spots close together; without one there is nothing to group.
  test.skip((await group.count()) === 0, 'no grouped spots in this database');
  const box = await group.boundingBox();
  expect(box!.width).toBeGreaterThanOrEqual(44);
  expect(box!.height).toBeGreaterThanOrEqual(44);
  await group.focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('.leaflet-container button:focus')).toBeVisible();
});

test('the last view of the tab is kept over a reload', async ({ page, baseURL }) => {
  const base = neoqlickUrl('cruising', baseURL);
  await openMap(page, base);
  await page.getByRole('button', { name: 'Zoom in' }).click();
  await expect
    .poll(() => page.evaluate(() => sessionStorage.getItem('neoqlick.cruising.map-view')))
    .not.toBeNull();
  const kept = await page.evaluate(() => sessionStorage.getItem('neoqlick.cruising.map-view'));
  await page.reload();
  await expect(page.getByRole('region', { name: 'Map of cruising spots' })).toBeVisible();
  await page.waitForTimeout(500);
  expect(await page.evaluate(() => sessionStorage.getItem('neoqlick.cruising.map-view'))).toBe(
    kept,
  );
});

test('a filtered city page is not indexed and keeps the city canonical', async ({
  page,
  baseURL,
}) => {
  const base = neoqlickUrl('cruising', baseURL);
  await page.goto(`${base}/en/places`);
  const city = page.locator('main ul li a').first();
  test.skip((await city.count()) === 0, 'no places in this database');
  await city.click();
  const canonical = await page.locator('link[rel="canonical"]').getAttribute('href');
  await page.goto(`${page.url().split('?')[0]}?type=PARK`);
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', /noindex/);
  expect(await page.locator('link[rel="canonical"]').getAttribute('href')).toBe(canonical);
});

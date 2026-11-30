import { expect, test, type Page } from '@playwright/test';
import { neoqlickUrl } from './helpers';

/*
 * Cruising's map on its own host: the markers are grouped (a group is one button with a count, at
 * least 44 px), a group opens by zooming in and keeps the keyboard focus, the last view survives a
 * reload in the same tab, and the city page filters by type with plain links. The grouping tests
 * need a database with several LIVE spots close together and skip, after the map has asked for
 * them, when there are none.
 */
test.use({ launchOptions: { executablePath: process.env.E2E_CHROMIUM_PATH || undefined } });

const TILE = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);
const VIEW_KEY = 'neoqlick.cruising.map-view';

/** Opens the map and waits until it has asked for, and drawn, the spots of its first view. */
async function openMap(page: Page, base: string, path = '/en/map') {
  // The tiles come from OpenStreetMap: not needed to see markers.
  await page.route('**/tile.openstreetmap.org/**', (route) =>
    route.fulfill({ status: 200, contentType: 'image/png', body: TILE }),
  );
  const spots = page.waitForResponse((response) => response.url().includes('/api/spots'));
  await page.goto(`${base}${path}`);
  await expect(page.getByRole('region', { name: 'Map of cruising spots' })).toBeVisible();
  await spots;
  // The markers are drawn when the spots arrive.
  await page.waitForTimeout(300);
}

/** The zoom the tiles on screen were asked at (the map's own zoom isn't exposed). */
async function tileZoom(page: Page): Promise<number> {
  return page.evaluate(() => {
    const zooms = [...document.querySelectorAll<HTMLImageElement>('.leaflet-tile-loaded')]
      .map((tile) => Number(/\/(\d+)\/\d+\/\d+\.png/.exec(tile.src)?.[1]))
      .filter(Number.isFinite);
    return Math.max(...zooms);
  });
}

test('a group is one 44 px button that zooms in from the keyboard and keeps the focus', async ({
  page,
  baseURL,
}) => {
  await openMap(page, neoqlickUrl('cruising', baseURL));
  const group = page.getByRole('button', {
    name: /\d+ (places|spots)(, zoom in| \(.*\), zoom in)/,
  });
  test.skip((await group.count()) === 0, 'no grouped spots in this database');
  const first = group.first();
  const box = (await first.boundingBox())!;
  expect(box.width).toBeGreaterThanOrEqual(44);
  expect(box.height).toBeGreaterThanOrEqual(44);
  const before = await tileZoom(page);
  await first.focus();
  await page.keyboard.press('Enter');
  await expect.poll(() => tileZoom(page)).toBeGreaterThan(before);
  // The group is gone; the focus is on a marker of the new view, not lost on the page.
  await expect(page.locator('.leaflet-container button:focus')).toHaveCount(1);
});

test('the last view of the tab is kept over a reload', async ({ page, baseURL }) => {
  const base = neoqlickUrl('cruising', baseURL);
  await openMap(page, base);
  const first = await tileZoom(page);
  // One step at a time: a click during the zoom animation is ignored.
  await page.getByRole('button', { name: 'Zoom in', exact: true }).click();
  await expect.poll(() => tileZoom(page)).toBe(first + 1);
  await expect(page.locator('.leaflet-zoom-anim.leaflet-zoom-animated')).toHaveCount(0);
  await page.waitForTimeout(500);
  await page.getByRole('button', { name: 'Zoom in', exact: true }).click();
  await expect.poll(() => tileZoom(page)).toBe(first + 2);
  // The view is kept when the map settles, which can be after its tiles are drawn.
  await expect
    .poll(async () => {
      const kept = await page.evaluate((key) => sessionStorage.getItem(key), VIEW_KEY);
      return kept ? (JSON.parse(kept) as { zoom: number }).zoom : null;
    })
    .toBe(first + 2);
  const kept = await page.evaluate((key) => sessionStorage.getItem(key), VIEW_KEY);
  await openMap(page, base);
  await expect.poll(() => tileZoom(page)).toBe(first + 2);
  expect(await page.evaluate((key) => sessionStorage.getItem(key), VIEW_KEY)).toBe(kept);
});

test('"Locate me" is never kept', async ({ page, baseURL, context }) => {
  const base = neoqlickUrl('cruising', baseURL);
  await context.grantPermissions(['geolocation'], { origin: base });
  await context.setGeolocation({ latitude: 40.4168, longitude: -3.7038 });
  await openMap(page, base);
  await page.getByRole('button', { name: 'Zoom in', exact: true }).click();
  await expect
    .poll(() => page.evaluate((key) => sessionStorage.getItem(key), VIEW_KEY))
    .not.toBeNull();
  await page.getByRole('button', { name: 'Locate me', exact: true }).click();
  await expect.poll(() => tileZoom(page)).toBe(13);
  // The kept view is erased, and what follows isn't written.
  expect(await page.evaluate((key) => sessionStorage.getItem(key), VIEW_KEY)).toBeNull();
  await page.getByRole('button', { name: 'Zoom in', exact: true }).click();
  await expect.poll(() => tileZoom(page)).toBe(14);
  expect(await page.evaluate((key) => sessionStorage.getItem(key), VIEW_KEY)).toBeNull();
});

test('a filtered city page is not indexed and keeps the city canonical', async ({
  page,
  baseURL,
}) => {
  const base = neoqlickUrl('cruising', baseURL);
  await page.goto(`${base}/en/places`);
  const hrefs = await page
    .locator('main a')
    .evaluateAll((links) => links.map((link) => link.getAttribute('href') ?? ''));
  const city = hrefs.find((href) => /\/places\/[a-z]{2}\/[a-z0-9-]+$/.test(href));
  test.skip(!city, 'no places in this database');
  await page.locator(`main a[href="${city}"]`).first().click();
  await page.waitForURL(`**${city}`);
  const canonical = await page.locator('link[rel="canonical"]').getAttribute('href');
  expect(canonical).toContain(city!.replace(/^\/en\/cruising/, '/en'));
  // A type filter is a plain link, when the city has more than one type.
  const filter = page.getByRole('navigation', { name: 'Filter by type' }).getByRole('link').nth(1);
  if (await filter.count()) {
    await filter.click();
    await page.waitForURL(/\?type=[A-Z_]+$/);
  } else {
    await page.goto(`${page.url().split('?')[0]}?type=PARK`);
  }
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', /noindex/);
  expect(await page.locator('link[rel="canonical"]').getAttribute('href')).toBe(canonical);
});

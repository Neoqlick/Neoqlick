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

/** Waits for the map to stand still: a zoom button pressed during an animation is ignored. */
async function settled(page: Page) {
  await expect(page.locator('.leaflet-container.leaflet-zoom-anim')).toHaveCount(0);
  await expect(page.locator('.leaflet-container.leaflet-pan-anim')).toHaveCount(0);
  await page.waitForTimeout(400);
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
  await settled(page);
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
  await settled(page);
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

test('a mouse click on a marker near the edge opens it and does not propose a spot', async ({
  page,
  baseURL,
}) => {
  await openMap(page, neoqlickUrl('cruising', baseURL), '/en/map?lat=40.4168&lng=-3.7038&zoom=13');
  const markers = page.locator('.leaflet-marker-icon button');
  test.skip((await markers.count()) === 0, 'no spots in this database');
  const map = (await page.locator('.leaflet-container').boundingBox())!;
  // Bring the first marker to 120 px from the left and 56 px from the top: inside the room the
  // keyboard's focus keeps clear, beside the zoom buttons.
  const at = (await markers.first().boundingBox())!;
  const dx = map.x + 120 - (at.x + at.width / 2);
  const dy = map.y + 56 - (at.y + at.height / 2);
  const from = { x: map.x + map.width / 2, y: map.y + map.height / 2 };
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + dx, from.y + dy, { steps: 8 });
  // Still before letting go: a fling would carry the map on (Leaflet's inertia).
  await page.waitForTimeout(400);
  await page.mouse.up();
  await settled(page);
  // Whatever marker is now nearest that point.
  const boxes = await markers.evaluateAll((nodes) =>
    nodes.map((node) => {
      const rect = node.getBoundingClientRect();
      return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    }),
  );
  const target = { x: map.x + 120, y: map.y + 56 };
  const nearest = boxes.sort(
    (a, b) =>
      Math.hypot(a.x - target.x, a.y - target.y) - Math.hypot(b.x - target.x, b.y - target.y),
  )[0]!;
  const before = await tileZoom(page);
  // A press that is held a moment, as a hand does: a map that moves under it loses the click.
  await page.mouse.move(nearest.x, nearest.y);
  await page.mouse.down();
  await page.waitForTimeout(350);
  await page.mouse.up();
  // It opened (a spot's popup, or a group zooming in), and no "Propose a spot here" popup came.
  await expect
    .poll(
      async () =>
        (await page.locator('.leaflet-popup a', { hasText: 'See the spot' }).count()) +
        ((await tileZoom(page)) > before ? 1 : 0),
    )
    .toBeGreaterThan(0);
  await expect(page.getByRole('link', { name: 'Propose a spot here' })).toHaveCount(0);
});

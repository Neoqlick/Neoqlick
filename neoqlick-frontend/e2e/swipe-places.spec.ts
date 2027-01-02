import { expect, test } from '@playwright/test';
import { neoqlickUrl } from './helpers';

/*
 * Flash's Location sticker, from outside: what a visitor with no session gets, and the headers of the
 * host. The lookups, the picker and the map need an entered member and the API's search service, which
 * the real service never serves in tests; those are covered by the unit and component tests.
 */

test('a place page and its tiles are private: no session gets nothing of them', async ({
  request,
  baseURL,
}) => {
  const base = neoqlickUrl('swipe', baseURL);
  const tile = await request.get(`${base}/en/place-tile/osm/15/16046/12355?t=${'a'.repeat(24)}`, {
    maxRedirects: 0,
  });
  // Signed out: the sign-in (the proxy saw the tile, so it is a folder of Swipe), never an image.
  expect([307, 308]).toContain(tile.status());
  expect(tile.headers()['location'] ?? '').toMatch(/login/);
  expect(tile.headers()['content-type'] ?? '').not.toMatch(/^image\//);

  const page = await request.get(`${base}/en/place/N123?flash=x`, { maxRedirects: 0 });
  // Signed out: the sign-in (a redirect), never the place.
  expect([302, 303, 307, 308]).toContain(page.status());
  expect(page.headers()['location'] ?? '').toMatch(/login|\/en\/?$/);
  expect(page.headers()['x-robots-tag']).toContain('noindex');
  expect(page.headers()['cache-control']).toContain('no-store');
});

test('Swipe may ask for the position, its policy adds no origin, and other hosts may not', async ({
  request,
  baseURL,
}) => {
  const swipe = await request.get(`${neoqlickUrl('swipe', baseURL)}/en/rules`);
  expect(swipe.headers()['permissions-policy']).toContain('geolocation=(self)');
  const csp = swipe.headers()['content-security-policy'] ?? '';
  expect(csp).not.toMatch(/openstreetmap|arcgis|esri/i);
  const portal = await request.get(`${neoqlickUrl('', baseURL)}/en`);
  expect(portal.headers()['permissions-policy']).toContain('geolocation=()');
});

test('a page of Swipe asks for no position on load', async ({ page, baseURL }) => {
  await page.addInitScript(() => {
    const calls: string[] = [];
    (window as unknown as { __geo: string[] }).__geo = calls;
    Object.defineProperty(navigator, 'geolocation', {
      value: {
        getCurrentPosition: () => calls.push('get'),
        watchPosition: () => calls.push('watch'),
        clearWatch: () => {},
      },
      configurable: true,
    });
  });
  await page.goto(`${neoqlickUrl('swipe', baseURL)}/en`);
  expect(await page.evaluate(() => (window as unknown as { __geo: string[] }).__geo)).toEqual([]);
});

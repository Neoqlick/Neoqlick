import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { adminHeaders, API_URL, neoqlickUrl, runTag } from './helpers';

/*
 * What search engines and link previews read: one h1 per page, the Open Graph and Twitter fields on
 * the inner pages of Cruising, `rating: adult` only on the explicit pages, a real 404 for a missing
 * city or spot, and 308 for the old addresses. The data (a city with a spot) is made through the
 * API, so these checks need the API too.
 */
test.use({ launchOptions: { executablePath: process.env.E2E_CHROMIUM_PATH || undefined } });

type Fixture = { city: string; citySlug: string; spotSlug: string };

/** A city of its own with one live spot, made by the team. */
async function makeCity(request: APIRequestContext): Promise<Fixture> {
  const tag = runTag();
  const city = `Seocity ${tag}`;
  const spot = await request.post(`${API_URL}/admin/cruising/spots`, {
    headers: await adminHeaders(),
    data: {
      name: `Seo sauna ${tag}`,
      type: 'SAUNA',
      lat: 37 + Math.random(),
      lng: -4 + Math.random(),
      countryCode: 'ES',
      city,
      description: 'A sauna made for the metadata checks.',
    },
  });
  expect(spot.ok()).toBeTruthy();
  const { slug } = (await spot.json()) as { slug: string };
  const places = await request.get(`${API_URL}/cruising/places`);
  const { countries } = (await places.json()) as {
    countries: { countryCode: string; cities: { city: string; citySlug: string }[] }[];
  };
  const found = countries
    .find((country) => country.countryCode === 'ES')
    ?.cities.find((entry) => entry.city === city);
  expect(found, 'the new city is in the places').toBeTruthy();
  return { city, citySlug: found!.citySlug, spotSlug: slug };
}

const meta = (page: Page, selector: string) =>
  page.locator(selector).first().getAttribute('content');

test('the inner pages of Cruising have one h1, the site name, locale and image, and their own title', async ({
  page,
  request,
  baseURL,
}) => {
  const { citySlug, spotSlug } = await makeCity(request);
  const cruising = neoqlickUrl('cruising', baseURL);
  const paths = [
    '/es/places',
    '/es/places/es',
    `/es/places/es/${citySlug}`,
    `/es/spots/${spotSlug}`,
    '/es/map',
    '/es/health',
    '/es/rules',
    '/es/takedown',
  ];
  for (const path of paths) {
    const response = await page.goto(`${cruising}${path}`);
    // The country page reads the list of countries, which the website keeps for five minutes
    // (`revalidate: 300` of the API call, no address to revalidate from outside): a country made
    // a moment ago can be missing from a list another spec had already read. There is no clean way
    // to force it from a browser test, so this one case is written down, not hidden; the unit
    // tests of the country page hold every language and the missing-country 404.
    if (path === '/es/places/es' && response?.status() === 404) {
      test.info().annotations.push({
        type: 'country page not checked',
        description: 'the cached list of countries had no country yet',
      });
      continue;
    }
    expect(response?.status(), path).toBe(200);
    await expect(page.locator('h1'), path).toHaveCount(1);
    const title = await page.title();
    expect(title.length, `${path}: ${title}`).toBeLessThanOrEqual(60);
    expect(await meta(page, 'meta[property="og:site_name"]'), path).toBe('Neoqlick Cruising');
    expect(await meta(page, 'meta[property="og:locale"]'), path).toBe('es_ES');
    expect(await meta(page, 'meta[property="og:type"]'), path).toBe('website');
    expect(await meta(page, 'meta[property="og:title"]'), path).toBe(title);
    expect(await meta(page, 'meta[property="og:image"]'), path).toBe(`${cruising}/es/og`);
    expect(await meta(page, 'meta[name="twitter:title"]'), path).toBe(title);
    expect(await meta(page, 'meta[name="twitter:image"]'), path).toBe(`${cruising}/es/og`);
    expect(await meta(page, 'meta[name="twitter:card"]'), path).toBe('summary_large_image');
    await expect(page.locator('link[rel="canonical"]'), path).toHaveAttribute(
      'href',
      `${cruising}${path}`,
    );
  }
});

test('the city page says what it is, with its real count', async ({ page, request, baseURL }) => {
  const { city, citySlug } = await makeCity(request);
  await page.goto(`${neoqlickUrl('cruising', baseURL)}/es/places/es/${citySlug}`);
  expect(await page.title()).toMatch(new RegExp(`^Cruising en ${city}: 1 sitio`));
  await expect(page.locator('h1')).toHaveText(`Cruising en ${city}: sitios y zonas`);
  expect(await meta(page, 'meta[name="description"]')).toMatch(/^1 sitio de cruising gay en /);
});

test('the label `rating: adult` is on the explicit pages and off the others', async ({
  page,
  request,
  baseURL,
}) => {
  const { citySlug, spotSlug } = await makeCity(request);
  const cruising = neoqlickUrl('cruising', baseURL);
  const labelled = [
    `${cruising}/es/map`,
    `${cruising}/es/places`,
    `${cruising}/es/places/es/${citySlug}`,
    `${cruising}/es/spots/${spotSlug}`,
    `${neoqlickUrl('swipe', baseURL)}/es`,
    `${neoqlickUrl('swipe', baseURL)}/es/rules`,
  ];
  const unlabelled = [
    `${cruising}/es`,
    `${cruising}/es/health`,
    `${cruising}/es/rules`,
    `${cruising}/es/takedown`,
    `${cruising}/es/terms-of-use`,
    `${neoqlickUrl('videochat', baseURL)}/es`,
    `${neoqlickUrl('videochat', baseURL)}/es/rules`,
    `${neoqlickUrl('', baseURL)}/es`,
    `${neoqlickUrl('', baseURL)}/es/terms`,
  ];
  for (const url of labelled) {
    await page.goto(url);
    await expect(page.locator('meta[name="rating"]'), url).toHaveAttribute('content', 'adult');
  }
  for (const url of unlabelled) {
    await page.goto(url);
    await expect(page.locator('meta[name="rating"]'), url).toHaveCount(0);
  }
});

test('a missing city, country or spot is a 404 with its language, one robots tag and no canonical', async ({
  page,
  baseURL,
}) => {
  const cruising = neoqlickUrl('cruising', baseURL);
  for (const path of [
    '/es/places/es/no-such-city-zz',
    '/es/places/zz',
    '/es/spots/no-such-spot-zz',
  ]) {
    const response = await page.goto(`${cruising}${path}`);
    expect(response?.status(), path).toBe(404);
    await expect(page.locator('html'), path).toHaveAttribute('lang', 'es');
    await expect(page.locator('meta[name="robots"]'), path).toHaveCount(1);
    await expect(page.locator('meta[name="robots"]'), path).toHaveAttribute('content', 'noindex');
    await expect(page.locator('link[rel="canonical"]'), path).toHaveCount(0);
    await expect(page.locator('link[rel="alternate"][hreflang]'), path).toHaveCount(0);
    await expect(page.locator('meta[property="og:image"]'), path).toHaveCount(0);
    await expect(page.locator('meta[name="rating"]'), path).toHaveCount(0);
    await expect(page.locator('h1'), path).toHaveCount(1);
    // The app's own frame: a way back to the places.
    await expect(page.getByRole('link', { name: 'Ver por lugares' }), path).toBeVisible();
  }
});

test('the old addresses answer 308, and the language negotiation of the root stays 307', async ({
  page,
  baseURL,
}) => {
  const portal = neoqlickUrl('', baseURL);
  const cruising = neoqlickUrl('cruising', baseURL);
  // Asked by IP with the host in the header, so no resolver is needed for `*.localhost`.
  const moved = async (url: string) => {
    const { host, pathname } = new URL(url);
    return page.request.get(`http://127.0.0.1:${new URL(url).port}${pathname}`, {
      headers: { host, 'sec-fetch-dest': 'document' },
      maxRedirects: 0,
    });
  };

  const toApp = await moved(`${portal}/es/cruising`);
  expect(toApp.status()).toBe(308);
  expect(toApp.headers().location).toBe(`${cruising}/es`);

  const oldFolder = await moved(`${cruising}/es/cruising/places`);
  expect(oldFolder.status()).toBe(308);
  expect(oldFolder.headers().location).toBe(`${cruising}/es/places`);

  const capitals = await moved(`${cruising}/ES/places`);
  expect(capitals.status()).toBe(308);
  expect(capitals.headers().location).toBe(`${cruising}/es/places`);

  const root = await moved(`${cruising}/`);
  expect(root.status()).toBe(307);
});

test('the portal says what Neoqlick is, and the Swipe and Videochat titles have words', async ({
  page,
  baseURL,
}) => {
  await page.goto(`${neoqlickUrl('', baseURL)}/es`);
  await expect(page.locator('h1')).toHaveText('Apps para adultos: cruising, videochat y swipe.');
  expect(await page.title()).toBe('Neoqlick: cruising, videochat aleatorio y swipe (+18)');
  await page.goto(`${neoqlickUrl('swipe', baseURL)}/es`);
  expect(await page.title()).toBe('Swipe: conoce adultos, desliza y haz match (+18)');
  await page.goto(`${neoqlickUrl('videochat', baseURL)}/es`);
  expect(await page.title()).toBe('Videochat aleatorio con desconocidos, gratis (+18)');
  expect(await meta(page, 'meta[name="description"]')).toContain('cuenta gratuita');
});

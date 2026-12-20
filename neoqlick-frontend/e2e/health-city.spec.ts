import { expect, test, type Page } from '@playwright/test';
import { neoqlickUrl } from './helpers';
import { overflow, smallTargets } from './touch-targets';

/*
 * The health page of a city (`/health/{cc}/{city}`): the centres, the guide, the links, the
 * breadcrumb and its markup, the sitemap, and the threshold of two centres that decides whether it
 * is indexed. The data is what the browser workflow seeds before the website starts: Madrid with
 * two testing centres (and three spots, so its Cruising page is indexed), and Vera with one.
 */
test.use({ launchOptions: { executablePath: process.env.E2E_CHROMIUM_PATH || undefined } });

const LOCALES = ['en', 'es', 'fr', 'de', 'it', 'pt', 'pt-br'];
const robots = (page: Page) => page.locator('meta[name="robots"]').first().getAttribute('content');

test('a city with two centres is an indexed page with its centres, guide, breadcrumb and markup', async ({
  page,
  baseURL,
}) => {
  const cruising = neoqlickUrl('cruising', baseURL);
  const url = `${cruising}/es/health/es/madrid`;
  const response = await page.goto(url);
  expect(response?.status()).toBe(200);
  expect(await robots(page)).not.toContain('noindex');
  await expect(page.locator('h1')).toHaveCount(1);
  await expect(page.locator('h1')).toHaveText('Dónde hacerte la prueba en Madrid');
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', url);
  await expect(page.locator('link[rel="alternate"][hreflang]')).toHaveCount(8);
  // Not explicit: no label.
  await expect(page.locator('meta[name="rating"]')).toHaveCount(0);

  // The seeded centres, with their tags and address; none of Vera's.
  const centres = page.locator('section[aria-labelledby="health-city-centers"]');
  await expect(centres).toContainText('Seed testing centre');
  await expect(centres).toContainText('Seed second testing centre');
  await expect(centres).toContainText('Calle de la Prueba 1');
  await expect(centres).toContainText('Gratuito');
  await expect(centres).not.toContainText('Seed lone testing centre');

  // The guide is there and says it is not medical advice.
  const guide = page.locator('section[aria-labelledby="health-city-guide"]');
  await expect(guide).toContainText('PrEP');
  await expect(guide).toContainText('72 horas');
  await expect(guide).toContainText('no es un consejo médico');

  // The city's Cruising page is indexed (Madrid has three spots): linked, with one primary button.
  await expect(page.locator('a[href$="/places/es/madrid"]')).toHaveCount(1);

  // The breadcrumb the page shows is the one in its markup.
  const trail = await page.locator('nav ol li').allTextContents();
  expect(trail).toEqual(['Centros de pruebas', 'Madrid']);
  const blocks = await page.locator('script[type="application/ld+json"]').allTextContents();
  const nodes = blocks.flatMap((text) => {
    const data = JSON.parse(text) as { '@graph'?: Record<string, unknown>[] };
    return data['@graph'] ?? [data];
  });
  expect(nodes.map((node) => node['@type'])).toEqual(['WebPage', 'BreadcrumbList', 'Organization']);
  const crumbs = (nodes[1] as { itemListElement: { name: string; item: string }[] })
    .itemListElement;
  expect(crumbs.map((crumb) => crumb.name)).toEqual(trail);
  expect(crumbs[1]!.item).toBe(url);
  expect(JSON.stringify(nodes)).not.toMatch(/Medical/);
});

test('a city with one centre stays open but is noindex, without markup', async ({
  page,
  baseURL,
}) => {
  const response = await page.goto(`${neoqlickUrl('cruising', baseURL)}/es/health/es/vera`);
  expect(response?.status()).toBe(200);
  expect(await robots(page)).toContain('noindex');
  await expect(page.locator('section[aria-labelledby="health-city-centers"]')).toContainText(
    'Seed lone testing centre',
  );
  await expect(page.locator('script[type="application/ld+json"]')).toHaveCount(0);
  await expect(page.locator('meta[name="rating"]')).toHaveCount(0);
});

test('a city without centres, or an address that is not one, is a 404 with no canonical', async ({
  page,
  baseURL,
}) => {
  for (const path of [
    '/es/health/es/no-such-city-zz',
    '/es/health/zz/madrid',
    '/es/health/es/Bad_Slug',
  ]) {
    const response = await page.goto(`${neoqlickUrl('cruising', baseURL)}${path}`);
    expect(response?.status(), path).toBe(404);
    await expect(page.locator('link[rel="canonical"]'), path).toHaveCount(0);
    await expect(page.locator('meta[name="robots"]'), path).toHaveAttribute('content', 'noindex');
  }
});

test('the sitemap lists the indexed health page in every language, and not the one-centre city', async ({
  request,
  baseURL,
}) => {
  const cruising = neoqlickUrl('cruising', baseURL);
  const index = await (await request.get(`${cruising}/sitemap.xml`)).text();
  const files = [...index.matchAll(/<loc>([^<]*\/sitemap-files\/pages-\d+\.xml)<\/loc>/g)].map(
    (match) => match[1]!,
  );
  expect(files.length).toBeGreaterThan(0);
  const xml = (await Promise.all(files.map(async (file) => (await request.get(file)).text()))).join(
    '',
  );
  for (const locale of LOCALES) {
    expect(xml, locale).toContain(`<loc>${cruising}/${locale}/health/es/madrid</loc>`);
  }
  expect(xml).not.toContain('/health/es/vera');
});

test('the health list and the city page link to the health city page, the one-centre city is not linked', async ({
  page,
  baseURL,
}) => {
  const cruising = neoqlickUrl('cruising', baseURL);
  await page.goto(`${cruising}/es/health`);
  await expect(page.locator('a[href$="/health/es/madrid"]')).toHaveCount(1);
  await expect(page.locator('a[href$="/health/es/vera"]')).toHaveCount(0);
  // Vera is still on the list, at its own place.
  await expect(page.locator('section[id="es-vera"]')).toHaveCount(1);

  await page.goto(`${cruising}/es/places/es/madrid`);
  const centres = page.locator('section[aria-labelledby="city-centers"]');
  await expect(centres.locator('a[href$="/health/es/madrid"]')).toHaveCount(1);
  await expect(centres.locator('a[href*="/health#"]')).toHaveCount(0);
});

test('the page is whole on a phone: nothing scrolls sideways and every control is 44 px', async ({
  browser,
  baseURL,
}) => {
  const context = await browser.newContext({
    viewport: { width: 360, height: 780 },
    isMobile: true,
    hasTouch: true,
  });
  const page = await context.newPage();
  await page.goto(`${neoqlickUrl('cruising', baseURL)}/es/health/es/madrid`);
  await page.waitForLoadState('networkidle');
  expect(await overflow(page)).toEqual([]);
  expect((await smallTargets(page)).map((f) => `${f.target} ${f.width}x${f.height}`)).toEqual([]);
  await context.close();
});

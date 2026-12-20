import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { adminHeaders, API_URL, neoqlickUrl, runTag } from './helpers';
import { cruisingSitemapPaths, type SitemapSpot } from '../src/lib/cruising-indexing';

/*
 * Structured data (JSON-LD): every block of the portal, a country, a city, a spot and the video chat
 * parses and has the expected types (the country page, whose list the website keeps for five
 * minutes, is checked by its unit test instead); the breadcrumb names are the visible ones; a page that sends
 * `noindex` (a thin spot, a thin city, a filtered city list) carries no block at all. The data is
 * made through the API, so these checks need the API too.
 */
test.use({ launchOptions: { executablePath: process.env.E2E_CHROMIUM_PATH || undefined } });

type Node = Record<string, unknown> & { '@type'?: string };

/** Every node of every JSON-LD block of the page; fails when a block is not valid JSON. */
async function nodes(page: Page): Promise<Node[]> {
  const texts = await page.locator('script[type="application/ld+json"]').allTextContents();
  return texts.flatMap((text) => {
    const data = JSON.parse(text) as Node & { '@graph'?: Node[] };
    expect(data['@context']).toBe('https://schema.org');
    return data['@graph'] ?? [data];
  });
}

/** The `itemListElement` of a node, as a list (empty when the node is missing). */
function elements<T>(node: Node | undefined): T[] {
  return (node?.itemListElement as T[] | undefined) ?? [];
}

const blocks = (page: Page) => page.locator('script[type="application/ld+json"]');
const ofType = (all: Node[], type: string) => all.find((node) => node['@type'] === type);
const robots = (page: Page) => page.locator('meta[name="robots"]').first().getAttribute('content');

type Fixture = {
  city: string;
  citySlug: string;
  spots: string[];
  thin: { city: string; citySlug: string; slug: string };
};

async function createSpot(
  request: APIRequestContext,
  data: Record<string, unknown>,
): Promise<string> {
  const response = await request.post(`${API_URL}/admin/cruising/spots`, {
    headers: await adminHeaders(),
    data: { lat: 37 + Math.random(), lng: -4 + Math.random(), countryCode: 'ES', ...data },
  });
  expect(response.ok(), await response.text()).toBeTruthy();
  return ((await response.json()) as { slug: string }).slug;
}

async function citySlugOf(request: APIRequestContext, city: string): Promise<string> {
  const places = await request.get(`${API_URL}/cruising/places`);
  const { countries } = (await places.json()) as {
    countries: { countryCode: string; cities: { city: string; citySlug: string }[] }[];
  };
  const found = countries
    .find((country) => country.countryCode === 'ES')
    ?.cities.find((entry) => entry.city === city);
  expect(found, 'the new city is in the places').toBeTruthy();
  return found!.citySlug;
}

const LONG = 'A quiet place with a description that is long enough to be indexed by search.';

/** A city of three spots with descriptions (indexed), and a city of one short spot (thin). */
async function makeFixture(request: APIRequestContext): Promise<Fixture> {
  const tag = runTag();
  const city = `Ldcity ${tag}`;
  const spots: string[] = [];
  for (const [index, type] of (['SAUNA', 'PARK', 'BAR_CLUB'] as const).entries()) {
    spots.push(
      await createSpot(request, {
        name: `Ld ${type.toLowerCase()} ${tag}`,
        type,
        city,
        description: LONG,
        // The first one has amenities, to be named in the page's language.
        ...(index === 0 ? { tags: ['INDOOR', 'ACCESSIBLE'] } : {}),
      }),
    );
  }
  const thinCity = `Ldthin ${tag}`;
  const slug = await createSpot(request, {
    name: `Ld thin ${tag}`,
    type: 'PARK',
    city: thinCity,
    description: 'Short.',
  });
  return {
    city,
    citySlug: await citySlugOf(request, city),
    spots,
    thin: { city: thinCity, citySlug: await citySlugOf(request, thinCity), slug },
  };
}

/** The visible breadcrumb's names, from the navigation that ends in the current page. */
async function visibleCrumbs(page: Page): Promise<string[]> {
  // The one breadcrumb of the page, by its name ("Dónde estás" / "Dónde está" in Spanish).
  const nav = page.getByRole('navigation', { name: /^Dónde está/ });
  await expect(nav).toHaveCount(1);
  return (await nav.locator('li').allInnerTexts()).map((text) => text.trim());
}

let fixture: Fixture;

test.beforeAll(async ({ request }) => {
  fixture = await makeFixture(request);
});

test('the portal home has a WebSite and an Organization, and no search box or social profile', async ({
  page,
  baseURL,
}) => {
  await page.goto(`${neoqlickUrl('', baseURL)}/es`);
  const all = await nodes(page);
  const site = ofType(all, 'WebSite');
  const org = ofType(all, 'Organization');
  expect(site).toMatchObject({ name: 'Neoqlick', inLanguage: 'es' });
  expect(org).toMatchObject({ name: 'Neoqlick' });
  expect(org?.logo).toMatchObject({ url: expect.stringContaining('/neoqlick/') });
  expect(JSON.stringify(all)).not.toMatch(/SearchAction|sameAs/);
  expect(site?.publisher).toEqual({ '@id': org?.['@id'] });
  expect(String(org?.['@id'])).not.toContain('//#');
});

test('an indexed city has a breadcrumb that is the visible one and a list of its spots in order', async ({
  page,
  baseURL,
}) => {
  const cruising = neoqlickUrl('cruising', baseURL);
  await page.goto(`${cruising}/es/places/es/${fixture.citySlug}`);
  expect(await robots(page)).not.toContain('noindex');
  const all = await nodes(page);

  const names = elements<{ name: string }>(ofType(all, 'BreadcrumbList')).map((item) => item.name);
  expect(names).toEqual(await visibleCrumbs(page));
  expect(names).toHaveLength(3);
  expect(names.at(-1)).toBe(fixture.city);

  const list = ofType(all, 'ItemList');
  const items = list?.itemListElement as { position: number; url: string; name: string }[];
  const shown = await page.locator('main h3 a[href*="/spots/"]').evaluateAll((links) =>
    links.map((link) => ({
      name: link.textContent?.trim(),
      path: new URL((link as HTMLAnchorElement).href).pathname,
    })),
  );
  expect(items).toHaveLength(3);
  expect(items.map((item) => item.name)).toEqual(shown.map((spot) => spot.name));
  expect(items.map((item) => new URL(item.url).pathname)).toEqual(shown.map((spot) => spot.path));
  expect(items.map((item) => item.position)).toEqual([1, 2, 3]);
});

test('an indexed spot is a place of its kind, in its city, with amenities in the page language', async ({
  page,
  baseURL,
}) => {
  await page.goto(`${neoqlickUrl('cruising', baseURL)}/es/spots/${fixture.spots[0]}`);
  expect(await robots(page)).not.toContain('noindex');
  const all = await nodes(page);
  const place = ofType(all, 'DaySpa');
  expect(place, 'a sauna is a business subtype').toBeTruthy();
  expect(place).toMatchObject({
    address: { addressCountry: 'ES', addressLocality: fixture.city },
    containedInPlace: { '@type': 'City', name: fixture.city },
    geo: { '@type': 'GeoCoordinates' },
  });
  const amenities = ((place?.amenityFeature as { name: string }[] | undefined) ?? []).map(
    (item) => item.name,
  );
  // The names the page itself shows as tags, in Spanish: never the English catalogue.
  const shown = await page.locator('main ul li').allInnerTexts();
  for (const name of amenities) expect(shown).toContain(name);
  expect(amenities).not.toContain('Indoors');
  expect(JSON.stringify(all)).not.toMatch(/aggregateRating|openingHours/);

  const crumbs = elements<{ name: string }>(ofType(all, 'BreadcrumbList')).map((item) => item.name);
  expect(crumbs).toEqual(await visibleCrumbs(page));
  expect(crumbs).toHaveLength(4);
});

test('the video chat landing is a free web communication app of the same organization', async ({
  page,
  baseURL,
}) => {
  await page.goto(`${neoqlickUrl('', baseURL)}/es`);
  const portalOrg = ofType(await nodes(page), 'Organization');
  await page.goto(`${neoqlickUrl('videochat', baseURL)}/es`);
  const all = await nodes(page);
  const org = ofType(all, 'Organization');
  expect(org?.['@id']).toBe(portalOrg?.['@id']);
  expect(ofType(all, 'WebApplication')?.publisher).toEqual({ '@id': portalOrg?.['@id'] });
  expect(ofType(all, 'WebApplication')).toMatchObject({
    applicationCategory: 'CommunicationApplication',
    operatingSystem: 'Web',
    offers: { price: '0' },
  });
  expect(ofType(all, 'FAQPage')).toBeTruthy();
});

test('a page that is not indexed carries no structured data', async ({ page, baseURL }) => {
  const cruising = neoqlickUrl('cruising', baseURL);
  const pages = [
    // A thin spot: no description of 40 characters and no review.
    `/es/spots/${fixture.thin.slug}`,
    // A thin city: fewer than 3 spots.
    `/es/places/es/${fixture.thin.citySlug}`,
    // A filtered list of an indexed city.
    `/es/places/es/${fixture.citySlug}?type=SAUNA`,
  ];
  for (const path of pages) {
    await page.goto(`${cruising}${path}`);
    // Not vacuous: the page really is noindex, and really has content.
    expect(await robots(page), path).toContain('noindex');
    await expect(page.locator('h1')).toHaveCount(1);
    await expect(blocks(page), path).toHaveCount(0);
  }
  // The same pages when indexed do carry blocks (the tests above), so the count is the gate.
  await page.goto(`${cruising}/es/places/es/${fixture.citySlug}`);
  await expect(blocks(page).first()).toBeAttached();
});

test('a city of 3 LIVE spots with only 2 indexable is noindex, has no structured data and is not in the sitemap', async ({
  page,
  request,
  baseURL,
}) => {
  const tag = runTag();
  const city = `Ldtwo ${tag}`;
  const indexable = [
    await createSpot(request, { name: `Ld a ${tag}`, type: 'SAUNA', city, description: LONG }),
    await createSpot(request, { name: `Ld b ${tag}`, type: 'PARK', city, description: LONG }),
  ];
  const thin = await createSpot(request, {
    name: `Ld c ${tag}`,
    type: 'BAR_CLUB',
    city,
    description: 'Short.',
  });
  const citySlug = await citySlugOf(request, city);

  // The API says what the page reads: 3 spots listed, 2 indexable.
  const api = await request.get(`${API_URL}/cruising/places/es/${citySlug}`);
  expect(await api.json()).toMatchObject({ indexableCount: 2 });

  const cruising = neoqlickUrl('cruising', baseURL);
  await page.goto(`${cruising}/es/places/es/${citySlug}`);
  await expect(page.locator('h1')).toHaveCount(1);
  expect(await robots(page)).toBe('noindex, follow');
  await expect(blocks(page)).toHaveCount(0);

  // The sitemap: the data the website builds it from, through the same rule, leaves the city out
  // and keeps the two indexable spots (so the absence is not an empty list).
  const data = (await (await request.get(`${API_URL}/cruising/sitemap`)).json()) as {
    items: SitemapSpot[];
  };
  const paths = cruisingSitemapPaths(data.items).map((entry) => entry.path);
  expect(paths).not.toContain(`/places/es/${citySlug}`);
  expect(paths).not.toContain(`/spots/${thin}`);
  for (const slug of indexable) expect(paths).toContain(`/spots/${slug}`);
  // And the served files, which may hold a copy kept for a few minutes, do not list the city: the
  // address is a sitemap index now, so follow it to every file it names.
  const index = await (await request.get(`${cruising}/sitemap.xml`)).text();
  const files = [...index.matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => match[1]);
  expect(files.length, 'the index names files').toBeGreaterThan(0);
  for (const file of files) {
    const served = await (await request.get(file.replace(/^https?:\/\/[^/]+/, cruising))).text();
    expect(served).toContain('<urlset');
    expect(served).not.toContain(`/places/es/${citySlug}<`);
  }
});

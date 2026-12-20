import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { adminHeaders, API_URL, neoqlickUrl, runTag } from './helpers';

/*
 * City pages from data: an indexed city shows its numbers, its testing centres and a FAQ built
 * from them (the JSON-LD is the visible FAQ), a noindex city and a filtered view show none of it,
 * and the Cruising home and the map link only indexed cities. The data is made through the API.
 */
test.use({ launchOptions: { executablePath: process.env.E2E_CHROMIUM_PATH || undefined } });

const LONG = 'A quiet place with a description that is long enough to be indexed by search.';
const robots = (page: Page) => page.locator('meta[name="robots"]').first().getAttribute('content');

type Fixture = {
  city: string;
  citySlug: string;
  centre: string;
  other: string;
  thin: { city: string; citySlug: string };
};

async function createSpot(request: APIRequestContext, data: Record<string, unknown>) {
  const response = await request.post(`${API_URL}/admin/cruising/spots`, {
    headers: await adminHeaders(),
    data: { lat: 37 + Math.random(), lng: -4 + Math.random(), countryCode: 'ES', ...data },
  });
  expect(response.ok(), await response.text()).toBeTruthy();
}

async function createCentre(request: APIRequestContext, name: string, city: string) {
  const response = await request.post(`${API_URL}/admin/cruising/health-centers`, {
    headers: await adminHeaders(),
    data: {
      name,
      address: 'Calle de la Prueba 1',
      lat: 37 + Math.random(),
      lng: -4 + Math.random(),
      countryCode: 'ES',
      city,
      free: true,
      anonymous: false,
      rapid: true,
    },
  });
  expect(response.ok(), await response.text()).toBeTruthy();
}

type Places = {
  countries: {
    countryCode: string;
    cities: { city: string; citySlug: string; count: number; indexableCount: number }[];
  }[];
};

async function places(request: APIRequestContext): Promise<Places> {
  return (await (await request.get(`${API_URL}/cruising/places`)).json()) as Places;
}

async function slugOf(request: APIRequestContext, city: string) {
  const found = (await places(request)).countries
    .find((country) => country.countryCode === 'ES')
    ?.cities.find((entry) => entry.city === city);
  expect(found, 'the new city is in the places').toBeTruthy();
  return found!.citySlug;
}

let fixture: Fixture;

test.beforeAll(async ({ request }) => {
  const tag = runTag();
  const city = `Cdcity ${tag}`;
  const types = ['SAUNA', 'SAUNA', 'PARK', 'BAR_CLUB', 'BEACH', 'CINEMA'];
  for (const [index, type] of types.entries()) {
    await createSpot(request, { name: `Cd ${index} ${tag}`, type, city, description: LONG });
  }
  const thinCity = `Cdthin ${tag}`;
  await createSpot(request, {
    name: `Cd thin ${tag}`,
    type: 'PARK',
    city: thinCity,
    description: 'Short.',
  });
  const centre = `Cd centre ${tag}`;
  const other = `Cd elsewhere ${tag}`;
  await createCentre(request, centre, city);
  await createCentre(request, other, `Cdother ${tag}`);
  fixture = {
    city,
    citySlug: await slugOf(request, city),
    centre,
    other,
    thin: { city: thinCity, citySlug: await slugOf(request, thinCity) },
  };
});

test('an indexed city shows its numbers, its testing centres and a FAQ made of them, with no markup', async ({
  page,
  baseURL,
}) => {
  const url = `${neoqlickUrl('cruising', baseURL)}/es/places/es/${fixture.citySlug}`;
  await page.goto(url);
  expect(await robots(page)).not.toContain('noindex');

  // The numbers: 6 spots, and a link to the page's own filter for each type it has.
  const summary = page.locator('#city-summary').locator('xpath=..');
  await expect(summary.getByRole('heading', { name: `${fixture.city} en cifras` })).toBeVisible();
  await expect(summary.getByText('6', { exact: true }).first()).toBeVisible();
  for (const type of ['SAUNA', 'PARK', 'BAR_CLUB', 'BEACH', 'CINEMA']) {
    await expect(summary.locator(`a[href$="?type=${type}"]`)).toHaveCount(1);
  }

  // The testing centres of this city, and none of another one, with the link to the health page.
  const centres = page.locator('section[aria-labelledby="city-centers"]');
  await expect(centres).toContainText(fixture.centre);
  await expect(centres).not.toContainText(fixture.other);
  await expect(centres.locator(`a[href$="/health#es-${fixture.citySlug}"]`)).toHaveCount(1);

  // The FAQ: generated (this city has no text of its own), and the JSON-LD is what is visible.
  const faq = page.locator('section[aria-labelledby="city-faq"] details');
  await expect(faq).toHaveCount(3);
  const answers = await faq.locator('p').allTextContents();
  expect(answers[0]).toContain('6');
  // A generated FAQ is visible text and no markup: only a hand-written one is FAQPage JSON-LD.
  const blocks = await page.locator('script[type="application/ld+json"]').allTextContents();
  expect(blocks.join('')).not.toContain('FAQPage');

  // Public data only: nothing about who is where.
  await expect(page.locator('main')).not.toContainText(/aquí ahora|activos ahora/i);
});

test('a noindex city and a filtered view show none of it', async ({ page, baseURL }) => {
  const cruising = neoqlickUrl('cruising', baseURL);
  for (const path of [
    `/es/places/es/${fixture.thin.citySlug}`,
    `/es/places/es/${fixture.citySlug}?type=SAUNA`,
  ]) {
    await page.goto(`${cruising}${path}`);
    expect(await robots(page), path).toContain('noindex');
    await expect(page.locator('h1')).toHaveCount(1);
    await expect(page.locator('#city-summary'), path).toHaveCount(0);
    await expect(page.locator('#city-centers'), path).toHaveCount(0);
    await expect(page.locator('#city-faq'), path).toHaveCount(0);
    await expect(page.locator('details'), path).toHaveCount(0);
    await expect(page.locator('script[type="application/ld+json"]'), path).toHaveCount(0);
  }
});

/*
 * The workflow seeds Madrid (3 live spots with long descriptions) and a testing centre in it before
 * the website starts, so the website's five-minute cache of the places and the centres has them from
 * its first request. Madrid has a hand-written text, so it also carries the FAQPage markup.
 */
const MADRID = '/es/places/es/madrid';

test('the Cruising home and the map link the indexed cities and no other', async ({
  page,
  request,
  baseURL,
}) => {
  const cruising = neoqlickUrl('cruising', baseURL);
  const all = (await places(request)).countries.flatMap((country) =>
    country.cities.map((city) => ({
      ...city,
      path: `/places/${country.countryCode.toLowerCase()}/${city.citySlug}`,
    })),
  );
  const thin = all.filter((city) => city.indexableCount < 3).map((city) => city.path);
  const indexed = all.filter((city) => city.indexableCount >= 3).map((city) => city.path);
  expect(thin, 'the run has a noindex city to look for').toContain(
    `/places/es/${fixture.thin.citySlug}`,
  );
  expect(indexed).toContain('/places/es/madrid');

  for (const path of ['/es', '/es/map']) {
    await page.goto(`${cruising}${path}`);
    const block = page.locator('[data-top-cities]');
    await expect(block, path).toHaveCount(1);
    const hrefs = await block
      .locator('ul a')
      .evaluateAll((links) =>
        links.map((link) =>
          new URL((link as HTMLAnchorElement).href).pathname.replace(/^\/es/, ''),
        ),
      );
    expect(hrefs, path).toContain('/places/es/madrid');
    expect(hrefs.length, path).toBeLessThanOrEqual(12);
    for (const href of hrefs) {
      expect(thin, `${path} links a noindex city: ${href}`).not.toContain(href);
      expect(indexed, `${path} ${href}`).toContain(href);
    }
    await expect(block.locator('a[href$="/places"]')).toHaveCount(1);
    await expect(block.getByRole('heading', { level: 2 })).toHaveCount(1);
  }
});

test('a hand-written FAQ is the one sent as FAQPage, and equals the visible text', async ({
  page,
  baseURL,
}) => {
  await page.goto(`${neoqlickUrl('cruising', baseURL)}${MADRID}`);
  expect(await robots(page)).not.toContain('noindex');
  const faq = page.locator('section[aria-labelledby="city-faq"] details');
  const questions = await faq.locator('summary').allTextContents();
  const answers = await faq.locator('p').allTextContents();
  expect(questions.length).toBeGreaterThanOrEqual(4);
  const blocks = await page.locator('script[type="application/ld+json"]').allTextContents();
  const nodes = blocks.flatMap((text) => {
    const data = JSON.parse(text) as Record<string, unknown> & {
      '@graph'?: Record<string, unknown>[];
    };
    return data['@graph'] ?? [data];
  });
  const ld = nodes.filter((node) => node['@type'] === 'FAQPage');
  expect(ld).toHaveLength(1);
  const entity = (ld[0] as { mainEntity: { name: string; acceptedAnswer: { text: string } }[] })
    .mainEntity;
  expect(entity.map((item) => item.name)).toEqual(questions);
  expect(entity.map((item) => item.acceptedAnswer.text)).toEqual(answers);
});

test('the health page links back to the city page of an indexed city', async ({
  page,
  baseURL,
}) => {
  await page.goto(`${neoqlickUrl('cruising', baseURL)}/es/health`);
  const section = page.locator('section[id="es-madrid"]');
  await expect(section).toHaveCount(1);
  await expect(section.locator('a[href$="/places/es/madrid"]')).toHaveCount(1);
});

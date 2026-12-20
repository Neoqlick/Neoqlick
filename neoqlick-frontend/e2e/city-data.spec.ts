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

test('an indexed city shows its numbers, its testing centres and a FAQ made of them', async ({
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
  const questions = await faq.locator('summary').allTextContents();
  const answers = await faq.locator('p').allTextContents();
  expect(answers[0]).toContain('6');
  const blocks = await page.locator('script[type="application/ld+json"]').allTextContents();
  const nodes = blocks.flatMap((text) => {
    const data = JSON.parse(text) as Record<string, unknown> & {
      '@graph'?: Record<string, unknown>[];
    };
    return data['@graph'] ?? [data];
  });
  const ld = nodes.find((node) => node['@type'] === 'FAQPage') as {
    mainEntity: { name: string; acceptedAnswer: { text: string } }[];
  };
  expect(ld.mainEntity.map((item) => item.name)).toEqual(questions);
  expect(ld.mainEntity.map((item) => item.acceptedAnswer.text)).toEqual(answers);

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
 * The website keeps the list of places for five minutes (`revalidate: 300` of the API call, and a
 * page read earlier in the run, such as the one the workflow opens to see the site is up, holds the
 * list as it was), with no address to revalidate from a browser test. So what is checked here holds
 * whatever snapshot the page has: no link goes to a city that is not indexed, now. A city that is
 * not indexed now never was (a city only gains spots in a run), so a thin city in the snapshot would
 * be a link to a noindex page. When the block is not drawn (an old, empty snapshot) the case is
 * written down, not hidden; the unit tests of the block hold the rest (the order, the limit, the
 * links, and that only indexed cities are listed).
 */
test('the Cruising home and the map link only indexed cities', async ({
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
  expect(thin, 'the run has noindex cities to look for').toContain(
    `/places/es/${fixture.thin.citySlug}`,
  );
  const indexed = all.filter((city) => city.indexableCount >= 3).map((city) => city.path);

  for (const path of ['/es', '/es/map']) {
    await page.goto(`${cruising}${path}`);
    const block = page.locator('[data-top-cities]');
    if ((await block.count()) === 0) {
      test.info().annotations.push({
        type: 'top cities not checked',
        description: `${path}: the cached list of places had no indexed city yet`,
      });
      continue;
    }
    const hrefs = await block
      .locator('ul a')
      .evaluateAll((links) =>
        links.map((link) =>
          new URL((link as HTMLAnchorElement).href).pathname.replace(/^\/es/, ''),
        ),
      );
    expect(hrefs.length, path).toBeGreaterThan(0);
    expect(hrefs.length, path).toBeLessThanOrEqual(12);
    for (const href of hrefs) {
      expect(thin, `${path} links a noindex city: ${href}`).not.toContain(href);
      expect(indexed, `${path} ${href}`).toContain(href);
    }
    // And one link to all the places.
    await expect(block.locator('a[href$="/places"]')).toHaveCount(1);
    // Text links, 44 px tall, in the page's language.
    await expect(block.getByRole('heading', { level: 2 })).toHaveCount(1);
  }
});

test('the health page links back to the city page when the city has one', async ({
  page,
  baseURL,
}) => {
  await page.goto(`${neoqlickUrl('cruising', baseURL)}/es/health`);
  const section = page.locator(`section[id="es-${fixture.citySlug}"]`);
  // The list of centres is cached for five minutes too: a list read before this spec's centres
  // were made has none of them (see above).
  if ((await section.count()) === 0) {
    test.info().annotations.push({
      type: 'health back link not checked',
      description: 'the cached list of testing centres had none of this run yet',
    });
    return;
  }
  await expect(section.locator(`a[href$="/places/es/${fixture.citySlug}"]`)).toHaveCount(1);
});

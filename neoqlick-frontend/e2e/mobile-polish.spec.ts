import { expect, test, type BrowserContext, type Locator, type Page } from '@playwright/test';
import {
  accountUrl,
  adminHeaders,
  adminUrl,
  API_URL,
  asAdmin,
  createNeoqlickUser,
  deleteNeoqlickUser,
  neoqlickUrl,
  runTag,
  type NeoqlickUser,
} from './helpers';
import { overflow, smallTargets } from './touch-targets';

/*
 * The main pages on a phone (360 and 390 px wide, a coarse pointer): nothing scrolls sideways,
 * every control is at least 44 x 44 px to a finger, the account and admin bars are one row, and the
 * account's tab strip never leaves the current tab cut off.
 */
test.use({
  isMobile: true,
  hasTouch: true,
  launchOptions: { executablePath: process.env.E2E_CHROMIUM_PATH || undefined },
});

const SIZES = [
  { width: 360, height: 780 },
  { width: 390, height: 844 },
];

const tag = runTag();
const member: NeoqlickUser = {
  name: `Polish ${tag}`,
  email: `polish-${tag}@neoqlick.test`,
  password: 'polish-pass-12345',
};
let token = '';
let spotSlug = '';
let citySlug = '';
// A city of its own: the website keeps a city's data for five minutes, so a city another spec
// also made spots in could be served as it was before this spec's spots (and be thin).
const city = `Polishcity ${tag}`;

test.beforeAll(async ({ request }) => {
  token = await createNeoqlickUser(request, member);
  const auth = { Authorization: `Bearer ${token}` };
  for (const app of ['cruising', 'swipe', 'videochat']) {
    const status = await request.get(`${API_URL}/${app}/me`, { headers: auth });
    const { termsVersion } = (await status.json()) as { termsVersion: string };
    await request.put(`${API_URL}/${app}/me`, {
      headers: auth,
      data: { acceptTerms: true, consentSpecialData: true, termsVersion },
    });
  }
  // Data for the pages that list it: a spot by the team, one the member proposed (and the team
  // approved), a review and a meetup, in one city.
  const lat = 36 + Math.random();
  const lng = -5 + Math.random();
  const admin = await adminHeaders();
  const team = await request.post(`${API_URL}/admin/cruising/spots`, {
    headers: admin,
    data: {
      name: `Team cove ${tag}`,
      type: 'BEACH',
      lat,
      lng,
      countryCode: 'ES',
      city,
      description: 'A quiet cove for the phone test.',
    },
  });
  expect(team.ok()).toBeTruthy();
  const proposed = await request.post(`${API_URL}/cruising/spots`, {
    headers: auth,
    data: {
      name: `Own park ${tag}`,
      type: 'PARK',
      lat: lat + 0.2,
      lng: lng + 0.2,
      countryCode: 'ES',
      city,
      description: 'A park the member proposed.',
    },
  });
  expect(proposed.ok()).toBeTruthy();
  // Two more with a real description, so the city has 3 indexable spots, is indexed and shows
  // what an indexed city adds (its numbers, a testing centre and a FAQ): the guards cover it.
  for (const [index, type] of (['SAUNA', 'BAR_CLUB'] as const).entries()) {
    const more = await request.post(`${API_URL}/admin/cruising/spots`, {
      headers: admin,
      data: {
        name: `Team ${type.toLowerCase()} ${tag}`,
        type,
        lat: lat + 0.4 + index / 10,
        lng: lng + 0.4,
        countryCode: 'ES',
        city,
        description: 'A venue with a description long enough to be indexed by search.',
      },
    });
    expect(more.ok(), await more.text()).toBeTruthy();
  }
  const centre = await request.post(`${API_URL}/admin/cruising/health-centers`, {
    headers: admin,
    data: {
      name: `Polish centre ${tag}`,
      address: 'Calle de la Prueba 1',
      lat,
      lng,
      countryCode: 'ES',
      city,
      free: true,
      anonymous: true,
      rapid: true,
    },
  });
  expect(centre.ok(), await centre.text()).toBeTruthy();
  const own = (await proposed.json()) as { id: string };
  expect(
    (
      await request.post(`${API_URL}/admin/cruising/spots/${own.id}/approve`, { headers: admin })
    ).ok(),
  ).toBeTruthy();
  const { id: teamId, slug: teamSlug } = (await team.json()) as { id: string; slug: string };
  spotSlug = teamSlug;
  const places = (await (await request.get(`${API_URL}/cruising/places`)).json()) as {
    countries: { countryCode: string; cities: { city: string; citySlug: string }[] }[];
  };
  citySlug =
    places.countries
      .find((country) => country.countryCode === 'ES')
      ?.cities.find((entry) => entry.city === city)?.citySlug ?? '';
  expect(citySlug, 'the city of the spots is in the places').not.toBe('');
  expect(
    (
      await request.put(`${API_URL}/cruising/spots/${teamId}/review`, {
        headers: auth,
        data: { rating: 5, text: 'Calm at sunset.' },
      })
    ).ok(),
  ).toBeTruthy();
  const meetup = await request.post(`${API_URL}/cruising/meetups`, {
    headers: auth,
    data: {
      spotId: teamId,
      startsAt: new Date(Date.now() + 2 * 24 * 3600_000).toISOString(),
      hours: 2,
      title: `Sunset walk ${tag}`,
    },
  });
  expect(meetup.ok()).toBeTruthy();
});

test.afterAll(async ({ request }) => {
  await deleteNeoqlickUser(request, member);
});

async function asMember(context: BrowserContext, baseURL: string | undefined) {
  const hosts = ['', 'account', 'cruising', 'swipe', 'videochat'].map((name) =>
    neoqlickUrl(name, baseURL),
  );
  await context.addCookies(
    hosts.map((url) => ({ name: 'cq_at', value: token, url, httpOnly: true })),
  );
}

type Case = {
  name: string;
  url: (base: string | undefined) => string;
  who: 'anon' | 'member' | 'admin';
};
const app = (name: string, path: string) => (base: string | undefined) =>
  `${neoqlickUrl(name, base)}/es${path}`;

const PAGES: Case[] = [
  { name: 'portal', url: (b) => `${neoqlickUrl('', b)}/es`, who: 'anon' },
  { name: 'cruising landing', url: app('cruising', ''), who: 'anon' },
  { name: 'cruising map', url: app('cruising', '/map'), who: 'member' },
  { name: 'cruising places', url: app('cruising', '/places'), who: 'member' },
  // The testing centres: the list and the page of a seeded city with two (indexed, public).
  { name: 'cruising health', url: app('cruising', '/health'), who: 'anon' },
  { name: 'cruising health city', url: app('cruising', '/health/es/madrid'), who: 'anon' },
  {
    name: 'cruising city',
    url: (b) => `${neoqlickUrl('cruising', b)}/es/places/es/${citySlug}`,
    who: 'member',
  },
  {
    name: 'cruising spot',
    url: (b) => `${neoqlickUrl('cruising', b)}/es/spots/${spotSlug}`,
    who: 'member',
  },
  { name: 'cruising me', url: app('cruising', '/me'), who: 'member' },
  { name: 'cruising messages', url: app('cruising', '/messages'), who: 'member' },
  { name: 'swipe landing', url: app('swipe', ''), who: 'anon' },
  { name: 'swipe deck', url: app('swipe', '/deck'), who: 'member' },
  { name: 'swipe matches', url: app('swipe', '/matches'), who: 'member' },
  { name: 'swipe me', url: app('swipe', '/me'), who: 'member' },
  { name: 'swipe now', url: app('swipe', '/now'), who: 'member' },
  { name: 'swipe live', url: app('swipe', '/live'), who: 'member' },
  { name: 'videochat landing', url: app('videochat', ''), who: 'anon' },
  { name: 'videochat random video chat', url: app('videochat', '/random-video-chat'), who: 'anon' },
  { name: 'videochat safe video chat', url: app('videochat', '/safe-video-chat'), who: 'anon' },
  { name: 'videochat gay video chat', url: app('videochat', '/gay-video-chat'), who: 'anon' },
  { name: 'login', url: (b) => accountUrl('/es/login', b), who: 'anon' },
  { name: 'register', url: (b) => accountUrl('/es/register', b), who: 'anon' },
  { name: 'account summary', url: (b) => accountUrl('/es', b), who: 'member' },
  { name: 'account inbox', url: (b) => accountUrl('/es/inbox', b), who: 'member' },
  { name: 'account profile', url: (b) => accountUrl('/es/profile', b), who: 'member' },
  { name: 'account security', url: (b) => accountUrl('/es/security', b), who: 'member' },
  { name: 'account privacy', url: (b) => accountUrl('/es/privacy', b), who: 'member' },
  { name: 'account notifications', url: (b) => accountUrl('/es/notifications', b), who: 'member' },
  { name: 'account apps', url: (b) => accountUrl('/es/apps', b), who: 'member' },
  { name: 'admin dashboard', url: (b) => adminUrl('/es', b), who: 'admin' },
  { name: 'admin users', url: (b) => adminUrl('/es/users', b), who: 'admin' },
];

async function open(page: Page, context: BrowserContext, baseURL: string | undefined, item: Case) {
  if (item.who === 'member') await asMember(context, baseURL);
  if (item.who === 'admin') await asAdmin(context);
  await page.goto(item.url(baseURL));
  await page.waitForLoadState('networkidle');
  await page.evaluate(() => document.fonts.ready);
}

for (const size of SIZES) {
  test.describe(`${size.width} px`, () => {
    test.use({ viewport: size });

    for (const item of PAGES) {
      test(`${item.name}: nothing scrolls sideways and every control is 44 px`, async ({
        page,
        context,
        baseURL,
      }) => {
        await open(page, context, baseURL, item);
        expect(await overflow(page), 'sideways overflow').toEqual([]);
        expect(
          (await smallTargets(page))
            // The map's markers have a hit area that grows past their box and, under the tour's
            // sheet, are covered by it: the map test below checks their reach with the tour away.
            // The testing centres' markers (a Leaflet icon box with a "+") overlap when centres
            // stand a street apart, so the guard skips them: each centre is also a card in the
            // list, and the test below checks the reach of one that stands alone.
            .filter((fault) => !/_marker |leaflet-marker-icon "\+"/.test(fault.target))
            .map((fault) => `${fault.target} ${fault.width}x${fault.height}`),
          'controls under 44 x 44 px',
        ).toEqual([]);
      });
    }
  });
}

/** A testing centre's marker, alone on the map, is 44 px to a finger (a coarse pointer). */
for (const size of SIZES) {
  test(`${size.width} px: the marker of a testing centre is reachable over 44 px`, async ({
    page,
    baseURL,
  }) => {
    await page.setViewportSize(size);
    await page.goto(`${neoqlickUrl('cruising', baseURL)}/es/health`);
    await page.waitForLoadState('networkidle');
    // Vera's only centre (seeded) stands far from Madrid's, so nothing covers its marker.
    const marker = page.locator('.leaflet-marker-icon[title="Seed lone testing centre"]');
    await expect(marker).toHaveCount(1);
    const reach = await marker.evaluate((el) => {
      el.scrollIntoView({ block: 'center', behavior: 'instant' });
      const r = el.getBoundingClientRect();
      const [cx, cy] = [r.left + r.width / 2, r.top + r.height / 2];
      return {
        coarse: window.matchMedia('(pointer: coarse)').matches,
        size: Math.round(r.width),
        corners: [
          [-21, -21],
          [21, -21],
          [-21, 21],
          [21, 21],
        ].map(([dx, dy]) => {
          const hit = document.elementFromPoint(cx + dx!, cy + dy!);
          return hit !== null && el.contains(hit) ? 'ok' : 'miss';
        }),
      };
    });
    expect(reach.coarse).toBe(true);
    expect(reach.size).toBeLessThan(44);
    expect(reach.corners).toEqual(['ok', 'ok', 'ok', 'ok']);
  });
}

/** The guards above are not vacuous: the city page and the home really have the data blocks. */
test('the city page and the Cruising home carry the blocks of an indexed city', async ({
  page,
  context,
  baseURL,
}) => {
  await asMember(context, baseURL);
  await page.goto(`${neoqlickUrl('cruising', baseURL)}/es/places/es/${citySlug}`);
  await expect(page.locator('#city-summary')).toHaveCount(1);
  await expect(page.locator('#city-centers')).toHaveCount(1);
  await expect(page.locator('#city-faq')).toHaveCount(1);
  await page.goto(`${neoqlickUrl('cruising', baseURL)}/es`);
  await expect(page.locator('[data-top-cities] a').first()).toBeVisible();
});

/** The rect of an element, or fails the test with the element's name. */
async function box(locator: Locator) {
  const rect = await locator.boundingBox();
  expect(rect, 'the element is on screen').not.toBeNull();
  return rect!;
}

/*
 * The account's tab strip (eight tabs) and the admin's (six) scroll sideways on a phone. At rest the
 * current tab is whole and clear of the fade at the end of the row, and no tab is cut through the
 * middle at the left edge: the first tab on screen starts where a tab starts (the row scrolls to
 * its end only when the current tab is among the last ones, and then the fade says so).
 */
const TABS = [
  { host: 'account', path: '/security', locale: 'es' },
  { host: 'account', path: '/linked-profiles', locale: 'es' },
  { host: 'account', path: '/notifications', locale: 'es' },
  { host: 'account', path: '/apps', locale: 'es' },
  { host: 'account', path: '/security', locale: 'de' },
  { host: 'account', path: '/privacy', locale: 'de' },
  { host: 'account', path: '/notifications', locale: 'fr' },
  { host: 'account', path: '/linked-profiles', locale: 'it' },
  { host: 'account', path: '/security', locale: 'pt' },
  { host: 'account', path: '/privacy', locale: 'pt-br' },
  { host: 'account', path: '/profile', locale: 'en' },
  { host: 'admin', path: '/swipe', locale: 'es' },
  { host: 'admin', path: '/cruising', locale: 'en' },
] as const;

for (const size of SIZES) {
  test.describe(`${size.width} px tab strip`, () => {
    test.use({ viewport: size });

    for (const { host, path, locale } of TABS) {
      test(`${host}${path} in ${locale}: the current tab is whole and no tab is cut at the left`, async ({
        page,
        context,
        baseURL,
      }) => {
        if (host === 'admin') await asAdmin(context);
        else await asMember(context, baseURL);
        const url =
          host === 'admin'
            ? adminUrl(`/${locale}${path}`, baseURL)
            : accountUrl(`/${locale}${path}`, baseURL);
        await page.goto(url);
        await page.evaluate(() => document.fonts.ready);
        const nav = page.locator('aside nav:has(a[aria-current="page"])');
        const row = await box(nav);
        const current = nav.locator('a[aria-current="page"]');
        await expect(current).toHaveCount(1);
        // Let the row settle on its starting scroll.
        await page.waitForTimeout(300);
        const mine = await box(current);
        expect(mine.x, 'the current tab starts inside the row').toBeGreaterThanOrEqual(row.x);
        expect(mine.x + mine.width, 'the current tab ends inside the row').toBeLessThanOrEqual(
          row.x + row.width,
        );
        const atEnd = await nav.evaluate(
          (el) => el.scrollLeft + el.clientWidth >= el.scrollWidth - 1,
        );
        // Not under the fade at the end that has more tabs.
        if (!atEnd) {
          expect(mine.x + mine.width).toBeLessThanOrEqual(row.x + row.width - 40 + 1);
        }
        // No tab straddles the left edge, but at the very end of the row.
        if (!atEnd) {
          for (const link of await nav.getByRole('link').all()) {
            const tab = await box(link);
            const edge = row.x + 15;
            const straddles = tab.x < edge && tab.x + tab.width > edge;
            expect(
              straddles,
              `a tab is cut through at the left edge (${await link.textContent()})`,
            ).toBe(false);
          }
        }
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
          size.width,
        );
      });
    }
  });
}

/*
 * Cruising's map filters on a phone: every control is on screen (none cut by the edge, none
 * scrolled out of sight) and 44 px, the tag list opens inside the screen, and the markers (26 px to
 * the eye) are 44 px to a finger. The spots are made up, in the view the map opens on.
 */
const TILE = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

for (const size of SIZES) {
  test.describe(`${size.width} px map`, () => {
    test.use({ viewport: size });

    test('the filters are all on screen and 44 px, and the markers are 44 px to a finger', async ({
      page,
      context,
      baseURL,
    }) => {
      await asMember(context, baseURL);
      await page.addInitScript(() =>
        sessionStorage.setItem(
          'neoqlick.cruising.map-view',
          JSON.stringify({ lat: 40.4, lng: -3.7, zoom: 12 }),
        ),
      );
      await page.route('**/tile.openstreetmap.org/**', (route) =>
        route.fulfill({ status: 200, contentType: 'image/png', body: TILE }),
      );
      const types = ['BEACH', 'PARK', 'FOREST', 'SAUNA'];
      await page.route('**/api/spots?**', (route) =>
        route.fulfill({
          contentType: 'application/json',
          body: JSON.stringify({
            truncated: false,
            items: types.map((type, index) => ({
              id: `spot-${index}`,
              slug: `spot-${index}`,
              name: `Spot ${index}`,
              type,
              lat: index % 2 === 0 ? 40.38 : 40.42,
              lng: -3.73 + index * 0.025,
              ratingAvg: 4,
              ratingCount: 3,
            })),
          }),
        }),
      );
      await page.goto(`${neoqlickUrl('cruising', baseURL)}/es/map`);
      await expect(page.getByRole('region', { name: /Mapa de cruising|Mapa/ })).toBeVisible();
      await expect(page.locator('button[class*="marker"]').first()).toBeVisible();
      await page.waitForTimeout(400);
      // The onboarding tour floats over the map, and over its markers (it has its own spec).
      await page.addStyleTag({ content: '[class*="tour"] { display: none !important; }' });

      // The header keeps a gap between the 18+ badge and the bell: nothing touches.
      const badge = await box(page.locator('header').getByTestId('adult-badge'));
      const bell = await box(page.locator('header').getByTestId('notification-bell').first());
      expect(bell.x - (badge.x + badge.width), 'the badge and the bell').toBeGreaterThanOrEqual(8);

      // Every control of the toolbar lies inside the screen, across.
      const toolbar = page.locator('[class*="mapToolbar"]');
      const controls = toolbar.locator(
        'input:not([type=hidden]), select, button, summary, a[href]',
      );
      expect(await controls.count()).toBeGreaterThan(3);
      for (const control of await controls.all()) {
        if (!(await control.isVisible())) continue;
        const rect = await box(control);
        const name = (await control.getAttribute('aria-label')) ?? (await control.textContent());
        expect(rect.x, `${name} starts inside the screen`).toBeGreaterThanOrEqual(0);
        expect(rect.x + rect.width, `${name} ends inside the screen`).toBeLessThanOrEqual(
          size.width,
        );
      }

      // The markers, 44 px or more to a finger: the corners of a 44 px square around the centre
      // hit the marker itself.
      const markers = page.locator('button[class*="marker"]');
      expect(await markers.count()).toBe(types.length);
      for (const marker of await markers.all()) {
        const rect = await box(marker);
        const reach = await marker.evaluate((el) => {
          el.scrollIntoView({ block: 'center', behavior: 'instant' });
          const r = el.getBoundingClientRect();
          const [cx, cy] = [r.left + r.width / 2, r.top + r.height / 2];
          return [
            [-21, -21],
            [21, -21],
            [-21, 21],
            [21, 21],
          ].map(([dx, dy]) => {
            const hit = document.elementFromPoint(cx + dx!, cy + dy!);
            return hit !== null && el.contains(hit)
              ? 'ok'
              : `${hit?.className ?? 'off screen'} at ${Math.round(cx + dx!)},${Math.round(cy + dy!)}`;
          });
        });
        expect(reach, `a marker of ${Math.round(rect.width)} px is reachable over 44 px`).toEqual([
          'ok',
          'ok',
          'ok',
          'ok',
        ]);
      }

      expect(await overflow(page)).toEqual([]);
      expect(
        (await smallTargets(page)).map((fault) => `${fault.target} ${fault.width}x${fault.height}`),
      ).toEqual([]);

      // A two-digit count wraps if it must inside the toolbar, past neither the
      // screen nor the map's edge.
      await toolbar.locator('output').evaluate((el) => {
        el.textContent = '24 lugares a la vista';
      });
      expect(await overflow(page)).toEqual([]);

      // The tags and "active now" are behind the Filters button, which is 44 px and opens them.
      const filters = toolbar.getByRole('button', { name: 'Filtros' });
      await expect(filters).toHaveAttribute('aria-expanded', 'false');
      await expect(toolbar.locator('summary')).toBeHidden();
      expect((await box(filters)).height).toBeGreaterThanOrEqual(43.5);
      await filters.click();
      await expect(filters).toHaveAttribute('aria-expanded', 'true');
      // The panel that just opened is the next thing the Tab key reaches.
      await page.keyboard.press('Tab');
      expect(await page.evaluate(() => document.activeElement?.textContent?.trim())).toMatch(
        /^Cómo es/,
      );
      await expect(toolbar.getByRole('checkbox', { name: 'Activos ahora' })).toBeVisible();
      expect(await overflow(page)).toEqual([]);
      expect(
        (await smallTargets(page)).map((fault) => `${fault.target} ${fault.width}x${fault.height}`),
      ).toEqual([]);

      // The tag list opens as a panel inside the screen, its rows 44 px.
      await toolbar.locator('summary').click();
      const list = toolbar.locator('fieldset');
      await expect(list).toBeVisible();
      const panel = await box(list);
      expect(panel.x).toBeGreaterThanOrEqual(0);
      expect(panel.x + panel.width).toBeLessThanOrEqual(size.width);
      for (const row of await list.locator('label').all()) {
        expect((await box(row)).height).toBeGreaterThanOrEqual(43.5);
      }
    });
  });
}

/* From 40rem the Tab key follows what the eye sees: the selects, the tags, "active now", "locate". */
test.describe('1280 px map', () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test('Tab goes from the selects to the tags, "active now" and "locate", left to right', async ({
    page,
    context,
    baseURL,
  }) => {
    await asMember(context, baseURL);
    await page.goto(`${neoqlickUrl('cruising', baseURL)}/es/map`);
    const toolbar = page.locator('[class*="mapToolbar"]');
    await expect(toolbar.getByRole('checkbox', { name: 'Activos ahora' })).toBeVisible();
    await toolbar.locator('select').nth(1).focus();
    const seen: string[] = [];
    for (let step = 0; step < 3; step += 1) {
      await page.keyboard.press('Tab');
      seen.push(
        await page.evaluate(() => {
          const el = document.activeElement as HTMLInputElement | null;
          return (el?.labels?.[0]?.textContent ?? el?.textContent ?? '').trim();
        }),
      );
    }
    expect(seen[0]).toMatch(/^Cómo es/);
    expect(seen[1]).toBe('Activos ahora');
    expect(seen[2]).toBe('Localizarme');
  });
});

/*
 * Between a phone and a laptop (700 and 768 px, a coarse pointer: a small tablet), the account and
 * admin bars keep the language and sign-out controls in their row, and every one is still 44 px.
 */
for (const width of [700, 768]) {
  test.describe(`${width} px touch bar`, () => {
    test.use({ viewport: { width, height: 900 } });

    for (const item of PAGES.filter((page) =>
      ['admin dashboard', 'account summary', 'cruising landing'].includes(page.name),
    )) {
      test(`${item.name}: every control is 44 px and nothing scrolls sideways`, async ({
        page,
        context,
        baseURL,
      }) => {
        await open(page, context, baseURL, item);
        expect(await overflow(page), 'sideways overflow').toEqual([]);
        expect(
          (await smallTargets(page)).map(
            (fault) => `${fault.target} ${fault.width}x${fault.height}`,
          ),
          'controls under 44 x 44 px',
        ).toEqual([]);
      });
    }
  });
}

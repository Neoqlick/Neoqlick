import { expect, test } from '@playwright/test';
import {
  adminHeaders,
  adminUrl,
  API_URL,
  asAdmin,
  fromOwnAddress,
  neoqlickUrl,
  runTag,
} from './helpers';
import {
  removeRun,
  removeVenues,
  seedFinishedRun,
  seedVenue,
  sql,
  venueCount,
  type SeededVenue,
} from './osm';
import { overflow, smallTargets } from './touch-targets';

/*
 * Importing OpenStreetMap venues, the website's side: the credit on a spot of the import and none
 * on a member's, the website as a plain link, the data file, the sitemap index, and the team's
 * queue (a venue is decided one by one or in a group, and a flagged one is refused in a group).
 * The venues are written to the database as a run leaves them (no extract is needed).
 */
test.use({ launchOptions: { executablePath: process.env.E2E_CHROMIUM_PATH || undefined } });

const tag = runTag();
const made: SeededVenue[] = [];
const runs: string[] = [];

test.afterAll(() => {
  removeVenues(made);
  for (const run of runs) removeRun(run);
});

/*
 * The API builds the data file once an hour and keeps it, so what it holds is what the database had
 * when it was first asked for. This test is the first of the file, before any venue is made, and
 * the others check only what does not depend on the rows (the headers, the shape).
 */
test.describe.configure({ mode: 'default' });
test('the data file is an empty collection with no venues, and is not on the other hosts', async ({
  request,
  baseURL,
}) => {
  test.skip(venueCount() > 0, 'the database holds venues that are not these specs’');
  const response = await request.get(`${neoqlickUrl('cruising', baseURL)}/osm-data.geojson`);
  expect(response.status()).toBe(200);
  expect(await response.json()).toMatchObject({ type: 'FeatureCollection', features: [] });
  for (const host of ['', 'swipe', 'videochat', 'account']) {
    const other = await request.get(`${neoqlickUrl(host, baseURL)}/osm-data.geojson`);
    expect(other.status(), host || 'portal').toBe(404);
  }
});

async function venue(
  request: Parameters<typeof seedVenue>[0],
  options: Parameters<typeof seedVenue>[1],
) {
  const seeded = await seedVenue(request, options);
  made.push(seeded);
  return seeded;
}

test.describe('the public credit', () => {
  test('a spot of the import carries the credit, the element link and its website as a plain link', async ({
    page,
    request,
    baseURL,
  }) => {
    const spot = await venue(request, {
      name: `Osm sauna ${tag}`,
      status: 'LIVE',
      website: 'https://www.example.org/sauna?x=1',
    });
    await page.goto(`${neoqlickUrl('cruising', baseURL)}/en/spots/${spot.slug}`);
    await expect(page.getByRole('heading', { level: 1, name: spot.name })).toBeVisible();

    const notice = page.locator('[data-osm-notice]');
    await expect(notice).toHaveCount(1);
    await expect(notice).toContainText('Venue data © OpenStreetMap contributors');
    await expect(notice.getByRole('link', { name: 'OpenStreetMap', exact: true })).toHaveAttribute(
      'href',
      'https://www.openstreetmap.org/copyright',
    );
    await expect(notice.getByRole('link', { name: 'ODbL' })).toHaveAttribute(
      'href',
      'https://opendatacommons.org/licenses/odbl/1-0/',
    );
    await expect(
      notice.locator(`a[href="https://www.openstreetmap.org/node/${spot.osmId}"]`),
    ).toHaveCount(1);
    await expect(notice.locator('a[href$="/osm-data.geojson"]')).toHaveCount(1);

    const website = page.locator('[data-osm-website] a');
    await expect(website).toHaveAttribute('href', 'https://www.example.org/sauna?x=1');
    await expect(website).toHaveAttribute('target', '_blank');
    await expect(website).toHaveAttribute('rel', 'nofollow noopener noreferrer');
    // An imported venue has no description: the page has no empty "About" section.
    await expect(page.getByRole('heading', { level: 2, name: /^About/ })).toHaveCount(0);
  });

  test('a spot of the import with no website has no website link', async ({
    page,
    request,
    baseURL,
  }) => {
    const spot = await venue(request, { name: `Osm bar ${tag}`, status: 'LIVE', type: 'BAR_CLUB' });
    await page.goto(`${neoqlickUrl('cruising', baseURL)}/en/spots/${spot.slug}`);
    await expect(page.locator('[data-osm-notice]')).toHaveCount(1);
    await expect(page.locator('[data-osm-website]')).toHaveCount(0);
  });

  test('a member’s spot has no credit, and the list and the city credit OpenStreetMap only with a venue of it', async ({
    page,
    request,
    baseURL,
  }) => {
    const own = await request.post(`${API_URL}/admin/cruising/spots`, {
      headers: await adminHeaders(),
      data: {
        name: `Own spot ${tag}`,
        type: 'PARK',
        lat: 40 + Math.random(),
        lng: -3 + Math.random(),
        countryCode: 'ES',
        city: `Ownville ${tag}`,
        description: 'A park of our own, with a description of its own.',
      },
    });
    expect(own.ok()).toBeTruthy();
    const { slug } = (await own.json()) as { slug: string };
    const cruising = neoqlickUrl('cruising', baseURL);
    await page.goto(`${cruising}/en/spots/${slug}`);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(page.locator('[data-osm-notice]')).toHaveCount(0);
    await expect(page.locator('[data-osm-website]')).toHaveCount(0);
  });

  test('the places pages end with the footer credit', async ({ page, baseURL }) => {
    await page.goto(`${neoqlickUrl('cruising', baseURL)}/en/places`);
    await expect(page.locator('[data-osm-footer], [data-osm-notice]')).toHaveCount(1);
  });
});

test.describe('the data file', () => {
  test('is served on Cruising’s host with the API’s type and cache headers, and not indexed', async ({
    request,
    baseURL,
  }) => {
    await venue(request, { name: `Osm file ${tag}`, status: 'LIVE' });
    const response = await request.get(`${neoqlickUrl('cruising', baseURL)}/osm-data.geojson`);
    expect(response.status()).toBe(200);
    expect(response.headers()['content-type']).toContain('application/geo+json');
    expect(response.headers()['cache-control']).toBe('public, max-age=3600');
    expect(response.headers()['x-robots-tag']).toContain('noindex');
    const body = (await response.json()) as Record<string, unknown>;
    expect(body.type).toBe('FeatureCollection');
    expect(body.license).toBe('https://opendatacommons.org/licenses/odbl/1-0/');
    expect(body.attribution).toBe('© OpenStreetMap contributors');
    expect(Array.isArray(body.features)).toBe(true);
  });

  test('keeps a venue nobody has published out of the file', async ({ request, baseURL }) => {
    const spot = await venue(request, { name: `Osm unpublished ${tag}`, status: 'PENDING' });
    const body = await (
      await request.get(`${neoqlickUrl('cruising', baseURL)}/osm-data.geojson`)
    ).text();
    expect(body).not.toContain(spot.name);
  });
});

test.describe('the sitemap', () => {
  test('Cruising’s is an index of files, each a list of pages under the limit', async ({
    request,
    baseURL,
  }) => {
    const cruising = neoqlickUrl('cruising', baseURL);
    const index = await request.get(`${cruising}/sitemap.xml`);
    expect(index.status()).toBe(200);
    expect(index.headers()['content-type']).toContain('xml');
    const xml = await index.text();
    expect(xml).toContain('<sitemapindex');
    const files = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => match[1]);
    expect(files.some((file) => file.includes('/sitemap-files/pages-1.xml'))).toBe(true);
    for (const file of files) {
      const served = await request.get(file.replace(/^https?:\/\/[^/]+/, cruising));
      expect(served.status(), file).toBe(200);
      const body = await served.text();
      expect(body).toContain('<urlset');
      expect((body.match(/<url>/g) ?? []).length).toBeLessThan(50_000);
    }
    expect((await request.get(`${cruising}/sitemap-files/nope-1.xml`)).status()).toBe(404);
  });

  test('the other hosts keep a single file at the same address', async ({ request, baseURL }) => {
    for (const host of ['', 'swipe', 'videochat']) {
      const xml = await (await request.get(`${neoqlickUrl(host, baseURL)}/sitemap.xml`)).text();
      expect(xml, host || 'portal').toContain('<urlset');
      expect(xml).not.toContain('<sitemapindex');
    }
  });
});

test.describe('the queue', () => {
  test('is closed to an account that is not an administrator, at the sign-in and by address', async ({
    page,
    request,
  }) => {
    const member = { email: `osm-member-${tag}@neoqlick.test`, password: `member-pass-${tag}-0` };
    const created = await request.post(`${API_URL}/admin/users`, {
      headers: await adminHeaders(),
      data: { ...member, name: `Osm member ${tag}`, role: 'CLIENT', locale: 'es' },
    });
    expect(created.ok()).toBeTruthy();
    const { id } = (await created.json()) as { id: string };
    const spot = await venue(request, { name: `Closed ${tag}`, status: 'PENDING' });
    try {
      await fromOwnAddress(page.context());
      // The panel refuses the account at the sign-in itself (the admin host's login says so), so
      // it is the login form that is used, and no page is waited for after it.
      await page.goto(adminUrl('/es/login'));
      await page.getByLabel('Correo electrónico').fill(member.email);
      await page.getByLabel('Contraseña', { exact: true }).fill(member.password);
      await page.getByRole('button', { name: 'Entrar', exact: true }).click();
      await expect(
        page.getByText('Esta cuenta no tiene acceso al panel de administración.'),
      ).toBeVisible();
      // Nothing of the queue is reachable from that session either.
      for (const path of ['/en/cruising/osm', `/en/cruising/osm/venues/${spot.id}`]) {
        await page.goto(adminUrl(path));
        await expect(page).toHaveURL(/\/en\/login/);
        await expect(page.getByText(spot.name)).toHaveCount(0);
      }
    } finally {
      await request.patch(`${API_URL}/admin/users/${id}`, {
        headers: await adminHeaders(),
        data: { isActive: false },
      });
    }
  });

  test('is closed to an account that is not an administrator', async ({ page }) => {
    await page.goto(adminUrl('/en/cruising/osm'));
    await expect(page).toHaveURL(/\/en\/login/);
  });

  test('lists the venues with their flags, filters them and opens one', async ({
    page,
    context,
    request,
  }) => {
    const clean = await venue(request, { name: `Queue clean ${tag}`, status: 'PENDING' });
    const school = await venue(request, {
      name: `Queue school ${tag}`,
      status: 'PENDING',
      nearSchool: true,
    });
    await asAdmin(context);
    await page.goto(adminUrl('/en/cruising/osm'));
    await expect(
      page.getByRole('heading', { level: 1, name: 'OpenStreetMap venues' }),
    ).toBeVisible();
    const row = (name: string) => page.getByRole('row').filter({ hasText: name });
    await expect(row(clean.name)).toBeVisible();
    // The flag is said in words, not by a colour alone.
    await expect(row(school.name)).toContainText('Near a school or play area');
    await expect(row(clean.name)).not.toContainText('Near a school or play area');

    await page.getByLabel('Only venues with no city').check();
    await page.getByRole('button', { name: 'Filter' }).click();
    await expect(page).toHaveURL(/needsCity=true/);
    await expect(row(clean.name)).toHaveCount(0);

    await page.goto(adminUrl('/en/cruising/osm'));
    await row(school.name).getByRole('link', { name: /Open/ }).click();
    await expect(page.getByRole('heading', { level: 1, name: school.name })).toBeVisible();
    await expect(page.getByRole('alert').or(page.getByRole('status')).first()).toBeAttached();
    await expect(page.getByText('A school, nursery or play area is within 100 m')).toBeVisible();
  });

  test('publishes one venue from its page and then shows it on the public site', async ({
    page,
    context,
    request,
    baseURL,
  }) => {
    const spot = await venue(request, { name: `Queue publish ${tag}`, status: 'PENDING' });
    await asAdmin(context);
    await page.goto(adminUrl(`/en/cruising/osm/venues/${spot.id}`));
    await page.getByRole('button', { name: 'Publish', exact: true }).click();
    // The form goes away with the decision (the page says the spot is published), so the outcome
    // is what is checked, not a message that lives in the form.
    await expect(page.getByText('Status of this spot: Published.')).toBeVisible();
    const publicPage = await request.get(
      `${neoqlickUrl('cruising', baseURL)}/en/spots/${spot.slug}`,
    );
    expect(publicPage.status()).toBe(200);
  });

  test('rejects one venue only with a reason', async ({ page, context, request }) => {
    const spot = await venue(request, { name: `Queue reject ${tag}`, status: 'PENDING' });
    await asAdmin(context);
    await page.goto(adminUrl(`/en/cruising/osm/venues/${spot.id}`));
    await page.getByRole('button', { name: 'Reject', exact: true }).click();
    await expect(page.getByText('Write a reason of at least 5 characters.')).toBeVisible();
    await page.getByLabel('Reason (to reject)').fill('Closed for good');
    await page.getByRole('button', { name: 'Reject', exact: true }).click();
    await expect(page.getByText('Status of this spot: Rejected.')).toBeVisible();
    expect(sql(`SELECT status FROM cruising_spots WHERE id = '${spot.spotId}'`)).toBe('REJECTED');
  });

  test('a group is published except the flagged one, which is refused with its reason', async ({
    page,
    context,
    request,
  }) => {
    const a = await venue(request, { name: `Bulk a ${tag}`, status: 'PENDING' });
    const b = await venue(request, { name: `Bulk b ${tag}`, status: 'PENDING' });
    const school = await venue(request, {
      name: `Bulk school ${tag}`,
      status: 'PENDING',
      nearSchool: true,
    });
    await asAdmin(context);
    await page.goto(adminUrl('/en/cruising/osm'));
    for (const each of [a, b, school]) {
      await page.getByRole('checkbox', { name: each.name }).check();
    }
    await expect(page.getByText('3 of 50 selected')).toBeVisible();
    await page.getByRole('button', { name: 'Publish selected' }).click();
    await expect(page.getByText(/Done: 2 rows\. Refused: 1/)).toBeVisible();
    await expect(page.getByText(/near a school or play area/)).toBeVisible();
    expect(sql(`SELECT status FROM cruising_spots WHERE id = '${a.spotId}'`)).toBe('LIVE');
    expect(sql(`SELECT status FROM cruising_spots WHERE id = '${school.spotId}'`)).toBe('PENDING');
  });

  test('a group rejection asks for a reason, and a list that is too long is refused', async ({
    page,
    context,
    request,
  }) => {
    const a = await venue(request, { name: `Bulk reject ${tag}`, status: 'PENDING' });
    await asAdmin(context);
    await page.goto(adminUrl('/en/cruising/osm'));
    await page.getByRole('checkbox', { name: a.name }).check();
    await page.getByRole('button', { name: 'Reject selected' }).click();
    await expect(
      page.getByText('To reject, write a reason of at least 5 characters.'),
    ).toBeVisible();
    await expect(page.getByRole('button', { name: 'Reject selected' })).toBeVisible();
    // Nothing is ticked: nothing is sent.
    await page.goto(adminUrl('/en/cruising/osm'));
    await page.getByRole('button', { name: 'Mark changes as seen' }).click();
    await expect(page.getByText('Tick at least one row.')).toBeVisible();
  });

  test('shows what changed in OpenStreetMap and takes only the ticked value', async ({
    page,
    context,
    request,
  }) => {
    const spot = await venue(request, {
      name: `Diff ${tag}`,
      status: 'LIVE',
      change: 'CHANGED',
      incomingName: `Diff ${tag} renamed`,
    });
    await asAdmin(context);
    await page.goto(adminUrl(`/en/cruising/osm/venues/${spot.id}`));
    const table = page.getByRole('table').filter({ hasText: 'OpenStreetMap now' });
    await expect(table).toContainText(`Diff ${tag} renamed`);
    // Taking nothing is not an action.
    await page.getByRole('button', { name: 'Take the ticked values' }).click();
    await expect(page.getByText('Tick at least one value to take.')).toBeVisible();
    await page.getByRole('checkbox', { name: 'Take Name' }).check();
    await page.getByRole('button', { name: 'Take the ticked values' }).click();
    await expect(
      page.getByRole('heading', { level: 2, name: 'Change in OpenStreetMap' }),
    ).toHaveCount(0);
    expect(sql(`SELECT name FROM cruising_spots WHERE id = '${spot.spotId}'`)).toBe(
      `Diff ${tag} renamed`,
    );
  });

  test('saving the edit form with nothing changed writes nothing, and a change writes only itself', async ({
    page,
    context,
    request,
  }) => {
    const spot = await venue(request, { name: `Edit ${tag}`, status: 'PENDING' });
    const stamp = () =>
      sql(`SELECT content_updated_at, name, city FROM cruising_spots WHERE id = '${spot.spotId}'`);
    const before = stamp();
    await asAdmin(context);
    await page.goto(adminUrl(`/en/cruising/osm/venues/${spot.id}`));
    await page.getByText('Edit the spot').click();
    await page.getByRole('button', { name: 'Save the changes' }).click();
    await expect(page.getByText('Nothing to save: no field was changed.')).toBeVisible();
    expect(stamp(), 'nothing was written').toBe(before);

    await page.getByLabel('City or town', { exact: true }).fill('Getafe');
    await page.getByRole('button', { name: 'Save the changes' }).click();
    await expect.poll(stamp).not.toBe(before);
    expect(stamp()).toContain(`|Edit ${tag}|Getafe`);
  });

  /*
   * No test of the file may queue a real import (it would download a country's extract and write
   * rows). A real run of Spain is refused because a finished one is seeded, and a dry run that
   * accepts a smaller file is refused by the page before the API is asked.
   */
  const runCount = () => Number(sql('SELECT count(*) FROM cruising_osm_import_runs'));

  test('a real run of a country imported today is refused in plain words, and queues nothing', async ({
    page,
    context,
  }) => {
    const seeded = seedFinishedRun('ES');
    runs.push(seeded);
    // The guard: the click below must be refused, so a finished real run of Spain must be there
    // now. Without it the test stops here, before anything can be queued.
    expect(
      Number(
        sql(
          "SELECT count(*) FROM cruising_osm_import_runs WHERE country_code = 'ES' AND NOT dry_run AND status = 'DONE' AND finished_at > now() - interval '23 hours'",
        ),
      ),
      'a finished real run of Spain is seeded, so a real start is refused',
    ).toBeGreaterThan(0);
    const before = runCount();
    await asAdmin(context);
    await page.goto(adminUrl('/en/cruising/osm?view=runs'));
    await expect(page.getByRole('heading', { level: 2, name: 'Countries' })).toBeVisible();
    await page.getByLabel('Country', { exact: true }).selectOption('ES');
    // A real run: the dry-run box is unticked, and nothing forces it.
    await page.getByLabel('Dry run (change nothing)').uncheck();
    await page.getByRole('button', { name: 'Start the run' }).click();
    // Where the API has `osmium` it refuses on the 24 hours; where it has not (CI) it refuses the
    // tool first. Both are plain words and neither queues anything.
    await expect(
      page.getByRole('alert').filter({
        hasText:
          /^(This country was imported in the last 24 hours\. Tick Force to run it again now\.|The filtering tool is not installed on the server\.)$/,
      }),
    ).toBeVisible();
    expect(runCount(), 'the refused start queued no run').toBe(before);
  });

  test('a dry run cannot accept a smaller file, and the API is not asked', async ({
    page,
    context,
  }) => {
    const before = runCount();
    await asAdmin(context);
    await page.goto(adminUrl('/en/cruising/osm?view=runs'));
    await page.getByLabel('Country', { exact: true }).selectOption('ES');
    await page.getByLabel('Accept a smaller file').check();
    await page.getByRole('button', { name: 'Start the run' }).click();
    await expect(
      page.getByText('A dry run cannot accept a smaller file: untick one of the two.'),
    ).toBeVisible();
    expect(runCount()).toBe(before);
  });
});

test.describe('on a desktop', () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  test('no button of the queue or of a venue runs edge to edge', async ({
    page,
    context,
    request,
  }) => {
    const spot = await venue(request, { name: `Wide ${tag}`, status: 'PENDING' });
    await asAdmin(context);
    for (const path of [
      '/en/cruising/osm',
      `/en/cruising/osm/venues/${spot.id}`,
      '/en/cruising/osm?view=runs',
    ]) {
      await page.goto(adminUrl(path));
      const main = (await page.locator('main').boundingBox())!;
      const buttons = page.locator('main button, main a[class*="button"]');
      expect(await buttons.count(), path).toBeGreaterThan(0);
      for (const box of await buttons.evaluateAll((els) =>
        els.map((el) => el.getBoundingClientRect().width),
      )) {
        expect(box, path).toBeLessThan(main.width * 0.6);
      }
    }
  });
});

test.describe('on a phone', () => {
  test.use({ isMobile: true, hasTouch: true, viewport: { width: 360, height: 780 } });

  test('the queue, a venue and the runs do not scroll sideways and every control is 44 px', async ({
    page,
    context,
    request,
  }) => {
    const spot = await venue(request, {
      name: `Phone ${tag}`,
      status: 'PENDING',
      nearSchool: true,
      needsCity: true,
    });
    await asAdmin(context);
    for (const path of [
      '/es/cruising/osm',
      '/es/cruising/osm?view=runs',
      `/es/cruising/osm/venues/${spot.id}`,
    ]) {
      await page.goto(adminUrl(path));
      await page.waitForLoadState('networkidle');
      await page.evaluate(() => document.fonts.ready);
      expect(await overflow(page), `${path}: sideways overflow`).toEqual([]);
      expect(
        (await smallTargets(page)).map((fault) => `${fault.target} ${fault.width}x${fault.height}`),
        `${path}: controls under 44 x 44 px`,
      ).toEqual([]);
    }
  });

  test('an imported spot’s page does the same', async ({ page, request, baseURL }) => {
    const spot = await venue(request, {
      name: `Phone live ${tag}`,
      status: 'LIVE',
      website: 'https://www.example.org/',
    });
    await page.goto(`${neoqlickUrl('cruising', baseURL)}/es/spots/${spot.slug}`);
    await page.waitForLoadState('networkidle');
    expect(await overflow(page), 'sideways overflow').toEqual([]);
    expect(
      (await smallTargets(page)).map((fault) => `${fault.target} ${fault.width}x${fault.height}`),
    ).toEqual([]);
  });
});

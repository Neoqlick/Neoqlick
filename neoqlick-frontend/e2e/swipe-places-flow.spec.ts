import { expect, test, type APIRequestContext, type Browser, type Page } from '@playwright/test';
import { SWIPE_TERMS_VERSION } from '../src/lib/swipe-terms';
import {
  accountId,
  API_URL,
  chooseFile,
  createNeoqlickUser,
  deleteNeoqlickUser,
  neoqlickUrl,
  runTag,
  signIn,
  type NeoqlickUser,
} from './helpers';
import { testPng } from './images';
import { sql } from './osm';

/*
 * Flash's Location sticker, the whole way, with four accounts (the pages are in Spanish): the author
 * has the position given, taps Location, taps a nearby place and shares the Flash with their matches;
 * a match opens it, taps the place and reads its page (the map's tiles load, the author's circle is
 * there); a person who may not see the Flash gets the same not-found as for a place that does not
 * exist; a fourth refuses the position and finds a place by searching. The place search and the tile
 * server are `fake-places.mjs` (PLACES_SEARCH_URL and TILES_URL of the API are set to it): the real
 * services are never called. The author looking at the page of their own Flash is checked too.
 */
test.use({ launchOptions: { executablePath: process.env.E2E_CHROMIUM_PATH || undefined } });

const FAKE = process.env.E2E_PLACES_URL ?? 'http://127.0.0.1:2322';
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
const PLACE = 'Cafe Sol E2E';
const PLACE_KEY = 'N910001';

type Member = { user: NeoqlickUser & { nickname: string }; token: string; id: string };

async function member(request: APIRequestContext, name: string, tag: string): Promise<Member> {
  const user = {
    name,
    username: `${name}_${tag}`,
    nickname: `${name}_${tag}`,
    email: `e2e-places-${name}-${tag}@neoqlick.test`,
    password: `places-pass-${tag}-0`,
  };
  const token = await createNeoqlickUser(request, user);
  const entered = await request.put(`${API_URL}/swipe/me`, {
    headers: bearer(token),
    data: { acceptTerms: true, consentSpecialData: true, termsVersion: SWIPE_TERMS_VERSION },
  });
  expect(entered.ok()).toBeTruthy();
  return { user, token, id: await accountId(request, token) };
}

function matched(a: Member, b: Member) {
  const [first, second] = a.id < b.id ? [a.id, b.id] : [b.id, a.id];
  sql(`insert into swipe_matches (id, user_a_id, user_b_id, created_at)
    values (gen_random_uuid(), '${first}', '${second}', now())`);
}

async function inSwipe(
  browser: Browser,
  baseURL: string | undefined,
  who: Member,
  options: { position?: { latitude: number; longitude: number } } = {},
) {
  const base = neoqlickUrl('swipe', baseURL);
  const context = await browser.newContext({
    baseURL: base,
    viewport: { width: 390, height: 844 },
    reducedMotion: 'reduce',
    ...(options.position
      ? { permissions: ['geolocation'], geolocation: options.position }
      : { permissions: [] }),
  });
  const page = await context.newPage();
  await signIn(page, who.user, '/es/swipe/deck');
  return { context, page };
}

/** The editor, open on a photo. */
async function editing(page: Page) {
  await page.goto('/es/create');
  await page
    .getByLabel(/Tengo 18 años o más/)
    .check({ timeout: 2_000 })
    .catch(() => {});
  await chooseFile(page, { name: 'a.png', mimeType: 'image/png', buffer: testPng(3, 720, 1280) });
  await expect(page.locator('dialog[open] [class*=toolsBar]')).toBeVisible({ timeout: 15_000 });
}

async function openLocation(page: Page) {
  await page.getByRole('button', { name: 'Añadir una pegatina' }).click();
  await page.getByRole('button', { name: 'Ubicación', exact: true }).click();
}

/** Shares the Flash with the matches only, and says its id. */
async function shareToMatches(page: Page, request: APIRequestContext, author: Member) {
  await page.getByRole('button', { name: 'Siguiente' }).click();
  const published = page.waitForResponse(
    (response) =>
      response.url().includes('/swipe/api/flash') && response.request().method() === 'POST',
  );
  await page.getByRole('button', { name: 'Solo matches', exact: true }).click();
  expect((await published).status()).toBe(201);
  const mine = await request.get(`${API_URL}/swipe/flashes/mine`, {
    headers: bearer(author.token),
  });
  const [flash] = ((await mine.json()) as { items: Array<{ id: string }> }).items;
  expect(flash).toBeTruthy();
  return flash!.id;
}

async function openFlash(page: Page, id: string) {
  await page.goto(`/es/flash/${id}`);
  const open = page.getByRole('button', { name: 'Abrir', exact: true });
  await expect(open).toBeVisible();
  await page.waitForTimeout(600);
  await open.click();
}

const upstreamRequests = async (request: APIRequestContext) =>
  (await (await request.get(`${FAKE}/__requests`)).json()) as string[];

test('a Flash with a place: picked nearby, opened by a match, its page, and nobody else sees it', async ({
  browser,
  request,
  baseURL,
}) => {
  test.setTimeout(300_000);
  const tag = runTag();
  const author = await member(request, 'author', tag);
  const friend = await member(request, 'friend', tag);
  const stranger = await member(request, 'stranger', tag);
  matched(author, friend);
  const contexts: Array<{ close: () => Promise<void> }> = [];

  try {
    await request.delete(`${FAKE}/__requests`);

    // --- The author: the position is asked only on the tap on Location. ----------------------
    const writer = await inSwipe(browser, baseURL, author, {
      position: { latitude: 40.41683, longitude: -3.70379 },
    });
    contexts.push(writer.context);
    const page = writer.page;
    await page.addInitScript(() => {
      const real = navigator.geolocation.getCurrentPosition.bind(navigator.geolocation);
      const counter = { calls: 0 };
      (window as unknown as { __geo: typeof counter }).__geo = counter;
      navigator.geolocation.getCurrentPosition = (...args) => {
        counter.calls += 1;
        return real(...args);
      };
    });
    await editing(page);
    const asked = () =>
      page.evaluate(() => (window as unknown as { __geo: { calls: number } }).__geo.calls);
    expect(await asked()).toBe(0);
    await page.getByRole('button', { name: 'Añadir una pegatina' }).click();
    expect(await asked()).toBe(0);
    await page.getByRole('button', { name: 'Ubicación', exact: true }).click();
    // One tap on a nearby place puts it on the photo.
    await page.getByRole('button', { name: new RegExp(PLACE) }).click();
    await expect(page.getByRole('button', { name: `Lugar: ${PLACE}` })).toBeVisible();
    expect(await asked()).toBe(1);
    const flashId = await shareToMatches(page, request, author);

    // What left the API for the search service: the position rounded to three decimals, no finer.
    const sent = (await upstreamRequests(request)).filter((line) => line.startsWith('/reverse'));
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatch(/^\/reverse\?lat=40\.417&lon=-3\.704&/);
    expect(sent.join()).not.toMatch(/40\.4168|3\.7037/);

    // --- The author looks at the page of their own Flash (the API lets them). -----------------
    const own = await page.goto(`/es/place/${PLACE_KEY}?flash=${flashId}`);
    expect(own?.status()).toBe(200);
    await expect(page.getByRole('heading', { level: 1, name: PLACE })).toBeVisible();

    // --- A match opens the Flash, taps the place and reads its page. --------------------------
    const seeing = await inSwipe(browser, baseURL, friend);
    contexts.push(seeing.context);
    const other = seeing.page;
    await openFlash(other, flashId);
    const link = other.getByRole('link', { name: `Lugar: ${PLACE}` });
    await expect(link).toBeVisible();
    await link.click();
    await expect(other).toHaveURL(new RegExp(`/es/place/${PLACE_KEY}\\?flash=${flashId}$`));
    await expect(other.getByRole('heading', { level: 1, name: PLACE })).toBeVisible();
    await expect(other.getByText('Cafetería')).toBeVisible();
    // The map: nine tiles, each one loaded through the website's own route.
    const tiles = other.locator('figure img');
    await expect(tiles).toHaveCount(9);
    await expect
      .poll(
        () =>
          other.$$eval(
            'figure img',
            (images) =>
              images.filter(
                (image) =>
                  (image as HTMLImageElement).complete &&
                  (image as HTMLImageElement).naturalWidth > 0,
              ).length,
          ),
        { timeout: 30_000 },
      )
      .toBe(9);
    for (const src of await tiles.evaluateAll((images) =>
      images.map((image) => image.getAttribute('src') ?? ''),
    )) {
      expect(src).toMatch(/^\/es\/place-tile\/osm\/15\/\d+\/\d+\?t=/);
    }
    // The author's circle is there, and opens their Flash.
    const circle = other.getByRole('navigation', { name: 'Flashes aquí' });
    await expect(
      circle.getByRole('link', { name: new RegExp(author.user.nickname) }),
    ).toHaveAttribute('href', new RegExp(`/es/flash/${flashId}$`));
    // Nothing of it is indexed or cached; the page passes on only its origin in a referrer (as the
    // Flash pages do) and its tiles pass on nothing.
    const headers = (await other.request.get(other.url())).headers();
    expect(headers['x-robots-tag']).toContain('noindex');
    expect(headers['cache-control']).toContain('no-store');
    expect(headers['referrer-policy']).toBe('strict-origin');
    const firstTile = await tiles.first().getAttribute('src');
    const tileHeaders = (await other.request.get(firstTile!)).headers();
    expect(tileHeaders['referrer-policy']).toBe('no-referrer');

    // --- Somebody who may not see the Flash: the same not-found as for a place that is not. -----
    const outside = await inSwipe(browser, baseURL, stranger);
    contexts.push(outside.context);
    const real = await outside.page.goto(`/es/place/${PLACE_KEY}?flash=${flashId}`);
    const missing = await outside.page.goto(`/es/place/N999999999?flash=${flashId}`);
    expect(real?.status()).toBe(404);
    expect(missing?.status()).toBe(404);
    const text = await outside.page.locator('body').innerText();
    expect(text).not.toContain(PLACE);
    expect(text).not.toContain(author.user.nickname);
    // Their own Flash view does not carry it either.
    const view = await request.post(`${API_URL}/swipe/flashes/${flashId}/view`, {
      headers: bearer(stranger.token),
      data: { ackListed: true },
    });
    expect(view.ok()).toBeFalsy();
    expect(await view.text()).not.toContain(PLACE);
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
    await Promise.all(
      [author, friend, stranger].map((one) => deleteNeoqlickUser(request, one.user)),
    );
  }
});

test('with the position refused, a place is found by searching and the rest still works', async ({
  browser,
  request,
  baseURL,
}) => {
  test.setTimeout(180_000);
  const tag = runTag();
  const finder = await member(request, 'finder', tag);
  const contexts: Array<{ close: () => Promise<void> }> = [];
  try {
    await request.delete(`${FAKE}/__requests`);
    const writer = await inSwipe(browser, baseURL, finder);
    contexts.push(writer.context);
    const page = writer.page;
    await editing(page);
    await openLocation(page);
    // Refused: it says so once and does not insist; nothing was sent to the search service.
    await expect(
      page.getByText('Tu ubicación está desactivada. Aun así puedes buscar.'),
    ).toBeVisible();
    expect((await upstreamRequests(request)).filter((line) => line.startsWith('/reverse'))).toEqual(
      [],
    );
    await page.getByRole('searchbox', { name: 'Busca un lugar' }).fill('Museo');
    await page.getByRole('button', { name: /Museo Prado E2E/ }).click();
    await expect(page.getByRole('button', { name: 'Lugar: Museo Prado E2E' })).toBeVisible();
    const search = (await upstreamRequests(request)).filter((line) => line.startsWith('/api'));
    expect(search).toHaveLength(1);
    // No position went with the text.
    expect(search[0]).not.toMatch(/[?&]lat=|[?&]lon=/);
    // It publishes with the place it found.
    const posted = page.waitForResponse(
      (response) =>
        response.url().includes('/swipe/api/flash') && response.request().method() === 'POST',
    );
    await page.getByRole('button', { name: 'Siguiente' }).click();
    await page.getByRole('button', { name: 'Compartir', exact: true }).click();
    expect((await posted).status()).toBe(201);
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
    await deleteNeoqlickUser(request, finder.user);
  }
});

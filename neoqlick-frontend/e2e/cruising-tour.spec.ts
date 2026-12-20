import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { API_URL, createNeoqlickUser, neoqlickUrl, runTag } from './helpers';

/*
 * Cruising's onboarding tour on the map, on Cruising's own host (cruising.neoqlick.localhost):
 * a compact panel over the map that leaves the map in view on a desktop and on a phone, one primary
 * action per step ("Siguiente"; the username and the country are the account's, so no step has a
 * form), folds down to its header,
 * and "Saltar" ends it for good.
 */
test.use({ launchOptions: { executablePath: process.env.E2E_CHROMIUM_PATH || undefined } });

function cruisingUrl(baseURL: string | undefined): string {
  return neoqlickUrl('cruising', baseURL);
}

/** A new account that has entered Cruising (rules and consent) but not done the tour; its token. */
async function newMember(request: APIRequestContext): Promise<string> {
  const tag = runTag();
  const member = { email: `e2e-tour-${tag}@neoqlick.test`, password: `tour-pass-${tag}-0` };
  // Neoqlick's accounts are a user base of their own.
  const token = await createNeoqlickUser(request, {
    ...member,
    name: `Tour ${tag}`,
    username: `tour_${tag}`,
  });
  const headers = { Authorization: `Bearer ${token}` };
  const status = await request.get(`${API_URL}/cruising/me`, { headers });
  const { termsVersion } = (await status.json()) as { termsVersion: string };
  const entered = await request.put(`${API_URL}/cruising/me`, {
    headers,
    data: { acceptTerms: true, consentSpecialData: true, termsVersion },
  });
  expect(entered.ok()).toBeTruthy();
  return token;
}

/** The map's top is above the fold and the tour doesn't cover the map's top part. */
async function expectMapInView(page: Page) {
  const viewport = page.viewportSize()!;
  const map = await page.getByRole('region', { name: 'Mapa de lugares de cruising' }).boundingBox();
  const tour = await page
    .getByRole('region', { name: 'Te damos la bienvenida a Cruising' })
    .boundingBox();
  expect(map && tour).toBeTruthy();
  expect(map!.y).toBeLessThan(viewport.height / 2);
  // At least a quarter of the screen's height of map shows above the tour, at every width.
  expect(tour!.y - map!.y).toBeGreaterThan(viewport.height / 4);
}

test('the tour floats over the map and leaves it in view (desktop and phone)', async ({
  browser,
  request,
  baseURL,
}) => {
  const base = cruisingUrl(baseURL);
  const token = await newMember(request);

  for (const device of [
    { viewport: { width: 1440, height: 900 } },
    { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true },
    { viewport: { width: 360, height: 640 }, isMobile: true, hasTouch: true },
  ]) {
    const context = await browser.newContext(device);
    await context.addCookies([{ name: 'cq_at', value: token, url: base, httpOnly: true }]);
    const page = await context.newPage();
    await page.goto(`${base}/es/map`);
    const tour = page.getByRole('region', { name: 'Te damos la bienvenida a Cruising' });
    await expect(tour).toBeVisible();
    // The account already has its username, so the tour opens after the name step.
    await expect(tour.getByText('2/4')).toBeVisible();
    await expectMapInView(page);
    // The tags and "active now" are behind the Filters button on a phone, closed at first.
    if (device.viewport.width < 640) {
      await expect(page.getByRole('button', { name: 'Filtros' })).toHaveAttribute(
        'aria-expanded',
        'false',
      );
    }
    // No page-wide sideways scrolling on the phone.
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      device.viewport.width,
    );
    await context.close();
  }
});

test('one action per step, foldable, and "Saltar" ends it', async ({
  browser,
  request,
  baseURL,
}) => {
  const base = cruisingUrl(baseURL);
  const token = await newMember(request);
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await context.addCookies([{ name: 'cq_at', value: token, url: base, httpOnly: true }]);
  const page = await context.newPage();
  await page.goto(`${base}/es/map`);
  const tour = page.getByRole('region', { name: 'Te damos la bienvenida a Cruising' });

  // The account's username comes from sign-up, so the tour opens at step 2; Back reaches step 1.
  const favourites = tour.getByRole('heading', { name: 'Guarda tus sitios favoritos' });
  await expect(favourites).toBeVisible();
  await tour.getByRole('button', { name: 'Atrás' }).click();

  // Step 1: nothing to type (the username and the country are the account's): the text, the link
  // to the account's profile and "Siguiente" like any other step.
  await expect(tour.getByRole('heading', { name: 'Tu nombre de usuario' })).toBeVisible();
  await expect(tour.getByLabel('Nombre de usuario')).toHaveCount(0);
  await expect(tour.getByLabel('País')).toHaveCount(0);
  await expect(tour.getByRole('combobox')).toHaveCount(0);
  await expect(tour.getByRole('button', { name: 'Guardar y seguir' })).toHaveCount(0);
  await expect(tour.getByRole('link', { name: 'Abrir el perfil de tu cuenta' })).toHaveAttribute(
    'href',
    /^https?:\/\/account\.[^/]+\/es\/profile$/,
  );
  await tour.getByRole('button', { name: 'Siguiente' }).click();
  await expect(favourites).toBeFocused();
  await expect(tour.getByText('2/4')).toBeVisible();

  // Folded down to its header and back.
  const fold = tour.getByRole('button', { name: 'Pasos del recorrido' });
  await fold.click();
  await expect(fold).toHaveAttribute('aria-expanded', 'false');
  await expect(favourites).toBeHidden();
  await fold.click();
  await expect(favourites).toBeVisible();

  // The next steps: "Siguiente" and "Atrás".
  await tour.getByRole('button', { name: 'Siguiente' }).click();
  await expect(tour.getByRole('heading', { name: 'Activa las notificaciones' })).toBeFocused();
  await tour.getByRole('button', { name: 'Atrás' }).click();
  await expect(favourites).toBeFocused();

  await tour.getByRole('button', { name: 'Saltar' }).click();
  await expect(tour).toBeHidden();
  await page.reload();
  await expect(page.getByRole('region', { name: 'Mapa de lugares de cruising' })).toBeVisible();
  await expect(tour).toHaveCount(0);
  await context.close();
});

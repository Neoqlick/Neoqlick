import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import {
  accountUrl,
  API_URL,
  createNeoqlickUser,
  deleteNeoqlickUser,
  neoqlickUrl,
  runTag,
  signIn,
} from './helpers';
import { testPng } from './images';

/*
 * Linked profiles: Ana turns on "Also on" in Cruising and in Swipe on the account host's page
 * (/es/linked-profiles), and Ben, who can see both of her profiles, gets a link from each to the
 * other. One switch alone shows nothing; turning one off removes the link from both pages. The
 * page says who will see it, is never indexed, and its switches are plain forms.
 */
test.use({
  launchOptions: { executablePath: process.env.E2E_CHROMIUM_PATH || undefined },
});

const open: BrowserContext[] = [];

/** Enters Swipe (rules and consent) and uploads a photo; the photo is live at once. */
async function swipeMember(
  browser: Browser,
  user: { email: string; password: string },
  seed: number,
): Promise<Page> {
  const context = await browser.newContext({ baseURL: neoqlickUrl('swipe'), locale: 'es-ES' });
  open.push(context);
  const page = await context.newPage();
  await signIn(page, user, '/es/swipe/deck');
  await page.getByLabel(/Tengo 18 años o más/).check();
  await page.getByLabel(/Consiento que Neoqlick trate datos/).check();
  await page.getByRole('button', { name: 'Entrar' }).click();
  await expect(page.getByLabel(/Tengo 18 años o más/)).toBeHidden();
  await page.goto('/es/me');
  await page.getByRole('button', { name: 'Añadir una foto' }).click();
  const input = page.getByLabel('Elige una foto', { exact: true });
  const box = input.locator('xpath=ancestor::div[contains(@class,"upload")][1]');
  await input.setInputFiles({
    name: `photo-${seed}.png`,
    mimeType: 'image/png',
    buffer: testPng(seed),
  });
  await box.getByRole('button', { name: 'Subir', exact: true }).click();
  await expect(page.getByText('Hecho: tu foto ya está publicada').first()).toBeVisible({
    timeout: 20_000,
  });
  return page;
}

/** Enters Cruising through the API, as the other specs do. */
async function enterCruising(
  request: Parameters<typeof createNeoqlickUser>[0],
  token: string,
): Promise<void> {
  const auth = { Authorization: `Bearer ${token}` };
  const status = await request.get(`${API_URL}/cruising/me`, { headers: auth });
  const { termsVersion } = (await status.json()) as { termsVersion: string };
  const entered = await request.put(`${API_URL}/cruising/me`, {
    headers: auth,
    data: { acceptTerms: true, consentSpecialData: true, termsVersion },
  });
  expect(entered.ok()).toBeTruthy();
  const saved = await request.patch(`${API_URL}/cruising/profile`, { headers: auth, data: {} });
  expect(saved.ok()).toBeTruthy();
}

test('turning both switches on shows "Also on" on both profile pages, and turning one off hides it', async ({
  browser,
  request,
}) => {
  test.setTimeout(300_000);
  const tag = runTag();
  const people = ['ana', 'ben'].map((name) => ({
    name,
    username: `${name}_${tag}`,
    email: `e2e-links-${name}-${tag}@neoqlick.test`,
    password: `links-pass-${tag}-0`,
  }));
  const [ana, ben] = people as [(typeof people)[0], (typeof people)[0]];
  const tokens: string[] = [];
  for (const person of people) tokens.push(await createNeoqlickUser(request, person));
  for (const token of tokens) await enterCruising(request, token);

  try {
    const anaSwipe = await swipeMember(browser, ana, 11);
    const benSwipe = await swipeMember(browser, ben, 12);
    const anaContext = anaSwipe.context();
    const benContext = benSwipe.context();

    const cruisingProfile = `${neoqlickUrl('cruising')}/${ana.username}`;
    const swipeProfile = `${neoqlickUrl('swipe')}/${ana.username}`;
    const benCruising = await benContext.newPage();
    const benSwipePage = benSwipe;
    const alsoOnSwipe = benCruising.locator(`a[href="${swipeProfile}"]`);
    const alsoOnSwipeNamed = benCruising.getByRole('link', {
      name: `Perfil de ${ana.username} en Swipe`,
    });
    const alsoOnCruising = benSwipePage.locator(`a[href="${cruisingProfile}"]`);

    // Off by default: Ben sees no row on either page.
    await benCruising.goto(cruisingProfile);
    await expect(benCruising.getByRole('heading', { name: ana.username })).toBeVisible();
    await expect(alsoOnSwipe).toHaveCount(0);
    await benSwipePage.goto(swipeProfile);
    await expect(benSwipePage.getByRole('heading', { name: ana.username })).toBeVisible();
    await expect(alsoOnCruising).toHaveCount(0);

    // The page: never indexed, says who will see it, and both switches start off.
    const settings = await anaContext.newPage();
    const response = await settings.goto(accountUrl('/es/linked-profiles'));
    expect(response?.headers()['x-robots-tag']).toContain('noindex');
    expect(response?.headers()['cache-control']).toContain('no-store');
    await expect(settings.getByRole('heading', { name: 'Quién lo verá' })).toBeVisible();
    await expect(settings.getByText(/Cualquiera que pueda ver ese perfil/)).toBeVisible();
    const cruisingSwitch = settings.getByLabel(
      'Mostrar en mi perfil de Cruising que estoy también en Swipe',
    );
    const swipeSwitch = settings.getByLabel(
      'Mostrar en mi perfil de Swipe que estoy también en Cruising',
    );
    await expect(cruisingSwitch).not.toBeChecked();
    await expect(swipeSwitch).not.toBeChecked();
    // The consent sentence sits next to its switch.
    await expect(
      settings.getByText(
        'Cualquiera que pueda ver tu perfil de Cruising verá que estás también en Swipe',
      ),
    ).toBeVisible();

    // One switch alone shows nothing, and the page says to turn on the other.
    await cruisingSwitch.check();
    await cruisingSwitch
      .locator('xpath=ancestor::form')
      .getByRole('button', { name: 'Guardar' })
      .click();
    await expect(settings).toHaveURL(/\/es\/linked-profiles\?result=saved$/);
    await expect(settings.getByRole('status').filter({ hasText: 'Guardado' })).toBeVisible();
    await expect(settings.getByText('Aún no se muestra: activa también Swipe.')).toBeVisible();
    await benCruising.goto(cruisingProfile);
    await expect(benCruising.getByRole('heading', { name: ana.username })).toBeVisible();
    await expect(alsoOnSwipe).toHaveCount(0);

    // Both on: each page links to the other, with no query and no language in the address.
    await swipeSwitch.check();
    await swipeSwitch
      .locator('xpath=ancestor::form')
      .getByRole('button', { name: 'Guardar' })
      .click();
    await expect(
      settings.getByText('Se muestra: quien puede ver tu perfil ve el enlace.').first(),
    ).toBeVisible();
    await benCruising.goto(cruisingProfile);
    await expect(alsoOnSwipe).toBeVisible();
    await expect(alsoOnSwipe).toHaveAttribute('href', swipeProfile);
    await expect(alsoOnSwipe).toHaveAttribute('rel', /noopener/);
    await expect(alsoOnSwipeNamed).toBeVisible();
    await benSwipePage.goto(swipeProfile);
    await expect(alsoOnCruising).toBeVisible();
    await expect(alsoOnCruising).toHaveAttribute('href', cruisingProfile);

    // The link goes to the other app's page of the same person.
    await alsoOnCruising.click();
    await expect(benSwipePage).toHaveURL(new RegExp(`cruising\\.[^/]+/${ana.username}$`));
    await expect(benSwipePage.getByRole('heading', { name: ana.username })).toBeVisible();

    // The person herself sees the row too, with the way back to the switches.
    const own = await anaContext.newPage();
    await own.goto(cruisingProfile);
    await expect(
      own.getByRole('link', { name: `Perfil de ${ana.username} en Swipe` }),
    ).toBeVisible();
    await expect(own.getByRole('link', { name: 'Elige dónde estás vinculado' })).toBeVisible();

    // Turning one off removes the link from both pages at once, with JavaScript off too.
    const plain = await browser.newContext({
      javaScriptEnabled: false,
      storageState: await anaContext.storageState(),
      locale: 'es-ES',
    });
    open.push(plain);
    const bare = await plain.newPage();
    await bare.goto(accountUrl('/es/linked-profiles'));
    const bareSwitch = bare.getByLabel(
      'Mostrar en mi perfil de Swipe que estoy también en Cruising',
    );
    await expect(bareSwitch).toBeChecked();
    await bareSwitch.uncheck();
    await bareSwitch
      .locator('xpath=ancestor::form')
      .getByRole('button', { name: 'Guardar' })
      .click();
    await expect(bare).toHaveURL(/\/es\/linked-profiles\?result=saved$/);
    await expect(
      bare.getByLabel('Mostrar en mi perfil de Swipe que estoy también en Cruising'),
    ).not.toBeChecked();
    await benCruising.goto(cruisingProfile);
    await expect(benCruising.getByRole('heading', { name: ana.username })).toBeVisible();
    await expect(alsoOnSwipe).toHaveCount(0);
    await benSwipePage.goto(swipeProfile);
    await expect(benSwipePage.getByRole('heading', { name: ana.username })).toBeVisible();
    await expect(alsoOnCruising).toHaveCount(0);
  } finally {
    await Promise.all(open.splice(0).map((context) => context.close()));
    for (const person of people) await deleteNeoqlickUser(request, person);
  }
});

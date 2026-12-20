import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import {
  accountId,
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
 * The inbox on the account host (account.neoqlick.localhost/es/inbox): one list of a person's
 * conversations from Swipe and Cruising. Ana has a Swipe match with Ben and a Cruising
 * conversation with Cleo, who wrote to her. The page is never indexed, each row opens its
 * conversation on its own app's host already signed in, the filters are plain links (they work
 * with JavaScript off) and no name of one app shows in the other's pages.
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
  const context = await browser.newContext({ baseURL: neoqlickUrl('swipe') });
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
): Promise<{ Authorization: string }> {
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
  return auth;
}

test('the inbox lists Swipe and Cruising separately, opens each app signed in and keeps names apart', async ({
  browser,
  request,
}) => {
  test.setTimeout(240_000);
  const tag = runTag();
  const people = ['ana', 'ben', 'cleo'].map((name) => ({
    name,
    username: `${name}_${tag}`,
    email: `e2e-inbox-${name}-${tag}@neoqlick.test`,
    password: `inbox-pass-${tag}-0`,
  }));
  const [ana, ben, cleo] = people as [(typeof people)[0], (typeof people)[0], (typeof people)[0]];
  const tokens: string[] = [];
  for (const person of people) tokens.push(await createNeoqlickUser(request, person));
  const [anaToken, , cleoToken] = tokens as [string, string, string];
  await accountId(request, anaToken);

  try {
    // Cruising: Ana opens a conversation with Cleo, who writes to her (one unread for Ana).
    const anaAuth = await enterCruising(request, anaToken);
    const cleoAuth = await enterCruising(request, cleoToken);
    const opened = await request.post(`${API_URL}/cruising/conversations`, {
      headers: anaAuth,
      data: { nickname: cleo.username },
    });
    expect(opened.ok()).toBeTruthy();
    const { id: conversationId } = (await opened.json()) as { id: string };
    const sent = await request.post(
      `${API_URL}/cruising/conversations/${conversationId}/messages`,
      {
        headers: cleoAuth,
        data: { text: 'Hola Ana' },
      },
    );
    expect(sent.ok()).toBeTruthy();

    // Swipe: Ana and Ben like each other and match.
    const anaSwipe = await swipeMember(browser, ana, 1);
    const benSwipe = await swipeMember(browser, ben, 2);
    await benSwipe.goto('/es/deck');
    await expect(benSwipe.getByAltText(`Foto 1 de ${ana.username}`)).toBeVisible();
    await benSwipe.getByRole('button', { name: 'Me gusta', exact: true }).click();
    await anaSwipe.goto('/es/deck');
    await expect(anaSwipe.getByAltText(`Foto 1 de ${ben.username}`)).toBeVisible();
    await anaSwipe.getByRole('button', { name: 'Me gusta', exact: true }).click();
    await expect(anaSwipe.getByText(`¡Match con ${ben.username}!`)).toBeVisible();

    // Each app's messages page lists only its own people, and links to the inbox as "Bandeja".
    await anaSwipe.goto('/es/matches');
    await expect(anaSwipe.getByText(ben.username).first()).toBeVisible();
    await expect(anaSwipe.getByText(cleo.username)).toHaveCount(0);
    const swipeInbox = anaSwipe.getByRole('link', { name: 'Bandeja de entrada' });
    await expect(swipeInbox).toHaveAttribute('href', /^https?:\/\/account\.[^/]+\/es\/inbox$/);

    const anaContext = anaSwipe.context();
    const cruising = await anaContext.newPage();
    await cruising.goto(`${neoqlickUrl('cruising')}/es/messages`);
    await expect(cruising.getByText(cleo.username).first()).toBeVisible();
    await expect(cruising.getByText(ben.username)).toHaveCount(0);
    await expect(cruising.getByRole('link', { name: 'Bandeja de entrada' })).toHaveAttribute(
      'href',
      /^https?:\/\/account\.[^/]+\/es\/inbox$/,
    );

    // The inbox: never indexed (header and meta), never cached, both rows, no text.
    const inbox = await anaContext.newPage();
    const response = await inbox.goto(accountUrl('/es/inbox'));
    expect(response?.headers()['x-robots-tag']).toContain('noindex');
    expect(response?.headers()['cache-control']).toContain('no-store');
    await expect(inbox.locator('meta[name="robots"]')).toHaveAttribute('content', /noindex/);
    const swipeRow = inbox.getByRole('link', { name: new RegExp(`^Swipe, ${ben.username}`) });
    const cruisingRow = inbox.getByRole('link', {
      name: new RegExp(`^Cruising, ${cleo.username}, 1 sin leer`),
    });
    await expect(swipeRow).toBeVisible();
    await expect(cruisingRow).toBeVisible();
    await expect(inbox.getByText('Hola Ana')).toHaveCount(0);
    await expect(inbox.getByText('New').or(inbox.getByText('Nuevo')).first()).toBeVisible();

    // Each row goes to its own app's host and opens signed in (no sign-in form).
    await expect(swipeRow).toHaveAttribute('href', /^https?:\/\/swipe\.[^/]+\/es\/matches\/[^/]+$/);
    await expect(cruisingRow).toHaveAttribute(
      'href',
      new RegExp(`^https?://cruising\\.[^/]+/es/messages/${conversationId}$`),
    );
    await swipeRow.click();
    await expect(inbox).toHaveURL(/swipe\.[^/]+\/es\/matches\/[^/]+$/);
    await expect(inbox.getByPlaceholder('Escribe un mensaje…')).toBeVisible();
    await expect(inbox.getByLabel('Contraseña', { exact: true })).toHaveCount(0);
    await inbox.goto(accountUrl('/es/inbox'));
    await cruisingRow.click();
    await expect(inbox).toHaveURL(new RegExp(`cruising\\.[^/]+/es/messages/${conversationId}$`));
    await expect(inbox.getByText('Hola Ana')).toBeVisible();
    await expect(inbox.getByLabel('Contraseña', { exact: true })).toHaveCount(0);

    // The filters are plain links: they work with JavaScript off.
    const plain = await browser.newContext({
      javaScriptEnabled: false,
      storageState: await anaContext.storageState(),
    });
    open.push(plain);
    const bare = await plain.newPage();
    await bare.goto(accountUrl('/es/inbox'));
    await bare
      .getByRole('navigation', { name: 'Filtrar por app' })
      .getByRole('link', { name: 'Cruising' })
      .click();
    await expect(bare).toHaveURL(/\/es\/inbox\?app=cruising$/);
    await expect(
      bare.getByRole('link', { name: new RegExp(`^Cruising, ${cleo.username}`) }),
    ).toBeVisible();
    await expect(
      bare.getByRole('link', { name: new RegExp(`^Swipe, ${ben.username}`) }),
    ).toHaveCount(0);
    await bare
      .getByRole('navigation', { name: 'Filtrar por lectura' })
      .getByRole('link', { name: 'Solo sin leer' })
      .click();
    await expect(bare).toHaveURL(/\/es\/inbox\?app=cruising&unread=true$/);
    await bare
      .getByRole('navigation', { name: 'Filtrar por app' })
      .getByRole('link', { name: 'Swipe' })
      .click();
    await expect(bare).toHaveURL(/\/es\/inbox\?app=swipe&unread=true$/);
    // Nothing unread in Swipe: the empty state, with a way back to everything.
    await expect(bare.getByRole('heading', { name: 'Nada sin leer' })).toBeVisible();
  } finally {
    await Promise.all(open.splice(0).map((context) => context.close()));
    for (const person of people) await deleteNeoqlickUser(request, person);
  }
});

import {
  expect,
  test,
  type Browser,
  type BrowserContext,
  type Page,
  type Route,
} from '@playwright/test';
import {
  accountId,
  adminHeaders,
  API_URL,
  adminUrl,
  asAdmin,
  createNeoqlickUser,
  deleteNeoqlickUser,
  neoqlickUrl,
  runTag,
  signIn,
} from './helpers';
import { testPng } from './images';
import { sendVerificationPhoto } from './verification';

/*
 * Swipe on its own host (swipe.neoqlick.localhost): two people get in (rules and consent) and
 * upload a photo, which is live at once with no review; one of them also sends the optional
 * verification photo and the admin approves it from the moderation page (the Verified badge).
 * They like each other, match and talk.
 */
test.use({
  launchOptions: { executablePath: process.env.E2E_CHROMIUM_PATH || undefined },
});

function swipeUrl(baseURL: string | undefined): string {
  return neoqlickUrl('swipe', baseURL);
}

const open: BrowserContext[] = [];

/**
 * The accounts of the running test. They are deleted in a hook, which runs after a timeout too:
 * an account left behind keeps its approved verification photo, and the next run's (or the retry's)
 * same photo is then refused as another account's.
 */
const created: Parameters<typeof deleteNeoqlickUser>[1][] = [];

test.afterEach(async ({ request }) => {
  for (const user of created.splice(0)) await deleteNeoqlickUser(request, user);
});

/**
 * Picks a generated image in a Swipe upload that is already on screen (the photos' one is in the
 * dialog the plus tile opens: the caller opens it), confirms the tick when there is one (the verification's; a profile photo has none and says so), sends it and waits for `sent`.
 */
async function upload(
  page: Page,
  pick: string,
  consent: RegExp | null,
  seed: number,
  sent: string,
  send: string,
) {
  const input = page.getByLabel(pick, { exact: true });
  // The upload's own box: the photos page has two (public photos and the private album).
  const box = input.locator('xpath=ancestor::div[contains(@class,"upload")][1]');
  await input.setInputFiles({
    name: `photo-${seed}.png`,
    mimeType: 'image/png',
    buffer: testPng(seed),
  });
  if (consent) {
    await box.getByLabel(consent).check();
  } else {
    // No tick at a profile photo: the line under the button points to the terms.
    await expect(box.getByRole('checkbox')).toHaveCount(0);
    await expect(box.getByText(/Al subir confirmas la declaración de/)).toBeVisible();
  }
  await box.getByRole('button', { name: send, exact: true }).click();
  // The page reloads with the new state once the upload is through.
  await expect(page.getByText(sent).first()).toBeVisible({ timeout: 20_000 });
}

/**
 * Signs in on Swipe's host, passes the entry (the rules and the consent: no date of birth, no name,
 * the account has them) and uploads a photo: nothing to wait for, it is live at once.
 */
async function member(
  browser: Browser,
  base: string,
  user: { email: string; password: string },
  nickname: string,
  seed: number,
) {
  const context = await browser.newContext({ baseURL: base });
  open.push(context);
  const page = await context.newPage();
  await signIn(page, user, '/es/swipe/deck');
  await expect(page).toHaveURL(`${base}/es/deck`);
  await expect(page.getByLabel('Fecha de nacimiento')).toHaveCount(0);
  await page.getByLabel(/Tengo 18 años o más/).check();
  await page.getByLabel(/Consiento que Neoqlick trate datos/).check();
  await page.getByRole('button', { name: 'Entrar' }).click();
  await expect(page.getByLabel(/Tengo 18 años o más/)).toBeHidden();

  await page.goto('/es/me');
  // The page's title heads it, outside the profile's card.
  await expect(page.getByRole('heading', { level: 1, name: 'Mi perfil' })).toBeVisible();
  // The old address leads here (HTTP 307), and its anchors to the page that holds them now.
  await page.goto('/es/photos');
  await expect(page).toHaveURL(new RegExp('/es/me$'));
  // The name is the account's: shown on the profile section, not asked.
  await page.goto('/es/me/profile');
  await expect(page.getByLabel('Nombre de usuario')).toHaveCount(0);
  // In the list of the account's facts, not the card beside it.
  await expect(page.locator('dl').getByText(nickname)).toBeVisible();
  await page.getByLabel('Una frase sobre ti').fill('Hola desde las pruebas');
  await page.getByRole('button', { name: 'Guardar' }).click();
  await expect(page.getByText('Guardado.')).toBeVisible();
  await page.goto('/es/me');
  // No verification asked first: the photo form is there and the photo is published at once.
  await page.getByRole('button', { name: 'Añadir una foto' }).click();
  await upload(page, 'Elige una foto', null, seed, 'Hecho: tu foto ya está publicada', 'Subir');
  return page;
}

test('two people upload at once, one verifies, they match on Swipe and talk', async ({
  browser,
  request,
  baseURL,
}) => {
  test.setTimeout(180_000);
  const tag = runTag();
  const base = swipeUrl(baseURL);
  const users = ['ana', 'ben'].map((name) => ({
    name,
    username: `${name}_${tag}`,
    nickname: `${name}_${tag}`,
    email: `e2e-swipe-${name}-${tag}@neoqlick.test`,
    password: `swipe-pass-${tag}-0`,
  }));
  created.push(...users);
  const ids: string[] = [];
  for (const user of users) {
    ids.push(await accountId(request, await createNeoqlickUser(request, user)));
  }
  const [anaUser, benUser] = users as [(typeof users)[0], (typeof users)[0]];

  try {
    const ana = await member(browser, base, anaUser, anaUser.nickname, 1);
    const ben = await member(browser, base, benUser, benUser.nickname, 2);

    // Ana also sends the optional verification photo; the admin approves it from the panel (admin
    // host) and only then does her card get the badge. Ben does not verify. Her photos' dialog is
    // still open on /es/me: the verification's form is on its own page, with no plus tile.
    await ana.goto('/es/me/verification');
    await sendVerificationPhoto(ana, 21);
    const adminContext = await browser.newContext({ baseURL: adminUrl() });
    open.push(adminContext);
    await asAdmin(adminContext);
    const admin = await adminContext.newPage();
    await admin.goto('/es/swipe');
    const item = admin.locator('article').filter({ hasText: anaUser.nickname });
    await item.getByRole('button', { name: 'Aprobar' }).click();
    await expect(item).toBeHidden();
    // Their photos are live with no panel step: nothing waits in a queue of photos.
    const pending = await request.get(`${API_URL}/admin/swipe/photos?status=LIVE`, {
      headers: await adminHeaders(),
    });
    const { items } = (await pending.json()) as { items: Array<{ owner: { id: string } }> };
    expect(items.map((photo) => photo.owner.id)).toEqual(expect.arrayContaining(ids));

    // Ben likes Ana's photo; then Ana likes his: a match.
    await ben.goto('/es/deck');
    await expect(ben.getByAltText(`Foto 1 de ${anaUser.nickname}`)).toBeVisible();
    // Ana verified: her card shows the badge. Ben has not, and uploads all the same.
    await expect(ben.getByTitle(/^Verificado\. El equipo revisó una foto/)).toBeVisible();
    await ben.getByRole('button', { name: 'Me gusta', exact: true }).click();
    await ana.goto('/es/deck');
    await expect(ana.getByAltText(`Foto 1 de ${benUser.nickname}`)).toBeVisible();
    await ana.getByRole('button', { name: 'Me gusta', exact: true }).click();
    await expect(ana.getByText(`¡Match con ${benUser.nickname}!`)).toBeVisible();

    // They talk: Ana writes from the match, Ben reads it in his matches.
    await ana.getByRole('link', { name: 'Escribir' }).click();
    await ana.getByPlaceholder('Escribe un mensaje…').fill('¡Hola, Ben!');
    await ana.getByRole('button', { name: 'Enviar' }).click();
    await ben.goto('/es/matches');
    // On a wide screen the list stands beside an invitation to pick a match.
    await expect(ben.getByText('Elige un match de la lista para abrir el chat.')).toBeVisible();
    // The match's row, in the list beside the chat.
    const matchList = ben.getByRole('navigation', { name: 'Tus matches' });
    const row = matchList.getByRole('link', { name: new RegExp(`^${anaUser.nickname}`) });
    await expect(row).not.toHaveAttribute('aria-current', 'page');
    // The skip link comes right before the list: hidden until it has focus, and Enter moves
    // the focus into the chat's column (here the invitation), past every match.
    const skip = ben.getByRole('link', { name: 'Saltar al chat' });
    await row.focus();
    await ben.keyboard.press('Shift+Tab');
    await expect(skip).toBeFocused();
    await expect(skip).toBeVisible();
    await ben.keyboard.press('Enter');
    await expect
      .poll(() =>
        ben.evaluate(() =>
          document.getElementById('matches-main')?.contains(document.activeElement),
        ),
      )
      .toBe(true);
    await expect(skip).not.toBeFocused();
    // Ana's message is unread for Ben: the row says so. Opening the chat is a client navigation
    // (no reload), and the list beside it is rendered again: the count is gone with it.
    await expect(row.getByLabel(/mensaje nuevo/)).toBeVisible();
    await ben.evaluate(() => {
      (window as unknown as { keptByNavigation: boolean }).keptByNavigation = true;
    });
    await row.click();
    // The text is in the list's preview and in the chat: the chat's is the later one.
    await expect(ben.getByText('¡Hola, Ben!').last()).toBeVisible({ timeout: 15_000 });
    await expect(ben.getByPlaceholder('Escribe un mensaje…')).toBeVisible();
    // The list stays, marks the open chat, and sits left of it.
    await expect(row).toHaveAttribute('aria-current', 'page');
    await expect(row.getByLabel(/mensaje nuevo/)).toHaveCount(0);
    expect(
      await ben.evaluate(
        () => (window as unknown as { keptByNavigation?: boolean }).keptByNavigation,
      ),
    ).toBe(true);
    // A message Ben sends is the preview of his own row, with no reload and no navigation.
    await ben.getByPlaceholder('Escribe un mensaje…').fill('Respuesta de Ben');
    await ben.getByRole('button', { name: 'Enviar', exact: true }).click();
    await expect(row).toContainText('Tú: Respuesta de Ben', { timeout: 15_000 });
    // The refresh that updates the list never holds the composer: with the refreshes of the page
    // slowed down to 4 s, the box is usable again at once after a send.
    // A held refresh is let go when the 4 s are up or when the test is done with the slowdown,
    // whichever is first, so taking the route off never waits for a request still being held.
    // The app aborts a refresh that a newer one supersedes: the browser has then settled that
    // request already and the route's `continue` says so. Anything else it throws is a real error.
    let endSlowdown: () => void = () => undefined;
    const slowdownEnded = new Promise<void>((resolve) => (endSlowdown = resolve));
    const slowRefresh = async (route: Route) => {
      await Promise.race([new Promise((resolve) => setTimeout(resolve, 4_000)), slowdownEnded]);
      await route.continue().catch((error: Error) => {
        if (!/already handled/i.test(error.message)) throw error;
      });
    };
    await ben.route((url) => url.searchParams.has('_rsc'), slowRefresh);
    const box = ben.getByPlaceholder('Escribe un mensaje…');
    await box.fill('Otra más');
    await ben.getByRole('button', { name: 'Enviar', exact: true }).click();
    await expect(ben.getByText('Otra más').first()).toBeVisible();
    await expect(box).toBeEnabled({ timeout: 1_500 });
    await box.fill('Y otra');
    await expect(ben.getByRole('button', { name: 'Enviar', exact: true })).toBeEnabled({
      timeout: 1_500,
    });
    endSlowdown();
    await ben.unrouteAll({ behavior: 'wait' });
    const list = await matchList.boundingBox();
    const title = await ben.getByRole('heading', { level: 1 }).boundingBox();
    expect(list && title && list.x + list.width <= title.x).toBeTruthy();

    // Ana's week: Ben saw and liked her photo, and they matched.
    await ana.goto('/es/me');
    const week = ana.getByRole('region', { name: 'Tu semana' });
    await expect(week.getByText('Matches')).toBeVisible();
    // Each figure is a counter: its number first, then its label.
    await expect(week.getByRole('listitem').first().locator('span').first()).toHaveText('1');

    // On a phone the chat is one column with the page's 16 px gutter, and nothing scrolls sideways.
    await ben.setViewportSize({ width: 390, height: 844 });
    const column = await ben.locator('#matches-main').boundingBox();
    expect(column?.x).toBe(16);
    expect(column?.width).toBe(390 - 32);
    expect(await ben.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await ben.setViewportSize({ width: 1280, height: 720 });

    // Ben ends the match from the chat: the list beside it is the layout's, which a client
    // navigation keeps, so it must be refreshed or the ended match stays there (a dead link).
    await expect(row).toHaveAttribute('aria-current', 'page');
    await ben.getByRole('button', { name: 'Terminar', exact: true }).click();
    await ben.getByRole('button', { name: 'Terminar el match' }).click();
    await expect(ben).toHaveURL(new RegExp('/es/matches$'));
    // Ben had no other match: no list at all, not a stale row.
    await expect(row).toHaveCount(0);
  } finally {
    await Promise.all(open.splice(0).map((context) => context.close()));
  }
});

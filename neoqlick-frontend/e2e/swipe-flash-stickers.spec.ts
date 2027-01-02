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
 * The interactive stickers of a Flash, from the composer to the author's sheet, with three
 * accounts: the author publishes a Flash with a poll, a question and a mention of a match; that
 * match and a second one answer it; the author reads who answered, by name; and only the person
 * mentioned is told of the mention. The pages are in Spanish. The matches are written to the
 * database (the likes that lead to a match are not what is tested here).
 */
test.use({ launchOptions: { executablePath: process.env.E2E_CHROMIUM_PATH || undefined } });

const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

type Member = { user: NeoqlickUser & { nickname: string }; token: string; id: string };

/** An account that has entered Swipe; its nickname is its username. */
async function member(request: APIRequestContext, name: string, tag: string): Promise<Member> {
  const user = {
    name,
    username: `${name}_${tag}`,
    nickname: `${name}_${tag}`,
    email: `e2e-flash-stickers-${name}-${tag}@neoqlick.test`,
    password: `stickers-pass-${tag}-0`,
  };
  const token = await createNeoqlickUser(request, user);
  const entered = await request.put(`${API_URL}/swipe/me`, {
    headers: bearer(token),
    data: { acceptTerms: true, consentSpecialData: true, termsVersion: SWIPE_TERMS_VERSION },
  });
  expect(entered.ok()).toBeTruthy();
  return { user, token, id: await accountId(request, token) };
}

/** A match between two members, as the likes would have made it. */
function matched(a: Member, b: Member) {
  const [first, second] = a.id < b.id ? [a.id, b.id] : [b.id, a.id];
  sql(`insert into swipe_matches (id, user_a_id, user_b_id, created_at)
    values (gen_random_uuid(), '${first}', '${second}', now())`);
}

async function inSwipe(browser: Browser, baseURL: string | undefined, who: Member) {
  const base = neoqlickUrl('swipe', baseURL);
  const context = await browser.newContext({
    baseURL: base,
    viewport: { width: 390, height: 844 },
    // Nothing advances by itself while the test reads or answers.
    reducedMotion: 'reduce',
  });
  const page = await context.newPage();
  await signIn(page, who.user, '/es/swipe/deck');
  return { context, page };
}

/** Opens the Flash of a person the way the tray does, and passes the card. */
async function openFlash(page: Page, id: string) {
  await page.goto(`/es/flash/${id}`);
  const open = page.getByRole('button', { name: 'Abrir', exact: true });
  await expect(open).toBeVisible();
  // The card ignores a press in its first half second.
  await page.waitForTimeout(600);
  await open.click();
}

test('a Flash with a poll, a question and a mention: answered, read by name, mention for one', async ({
  browser,
  request,
  baseURL,
}) => {
  test.setTimeout(240_000);
  const tag = runTag();
  const author = await member(request, 'author', tag);
  const friend = await member(request, 'friend', tag);
  const viewer = await member(request, 'viewer', tag);
  matched(author, friend);
  matched(author, viewer);
  const contexts: Array<{ close: () => Promise<void> }> = [];

  try {
    // --- The author writes the three stickers on the photo and shares it. ----------------------
    const writer = await inSwipe(browser, baseURL, author);
    contexts.push(writer.context);
    const page = writer.page;
    await page.goto('/es/create');
    await page
      .getByLabel(/Tengo 18 años o más/)
      .check({ timeout: 2_000 })
      .catch(() => {});
    await chooseFile(page, {
      name: 'a.png',
      mimeType: 'image/png',
      buffer: testPng(3, 720, 1280),
    });
    await expect(page.locator('dialog[open] [class*=toolsBar]')).toBeVisible({ timeout: 15_000 });

    const tray = async (kind: string) => {
      await page.getByRole('button', { name: 'Añadir una pegatina' }).click();
      await page.getByRole('button', { name: 'Preguntar', exact: true }).click();
      await page.getByRole('button', { name: kind, exact: true }).click();
    };

    await tray('Encuesta');
    await page.getByLabel('Pregunta de la encuesta').fill(`Té o café ${tag}`);
    await page.getByLabel('Opción 1').fill('Té');
    await page.getByLabel('Opción 2').fill('Café');
    await page.getByRole('button', { name: 'Hecho' }).click();

    await tray('Pregunta');
    await page.getByRole('textbox', { name: 'Tu pregunta', exact: true }).fill(`Pregúntame ${tag}`);
    await page.getByRole('button', { name: 'Hecho' }).click();

    await tray('Mención');
    await page.getByRole('button', { name: `@${friend.user.nickname}` }).click();

    await page.getByRole('button', { name: 'Siguiente' }).click();
    const published = page.waitForResponse(
      (response) =>
        response.url().includes('/swipe/api/flash') && response.request().method() === 'POST',
    );
    await page.getByRole('button', { name: 'Compartir', exact: true }).click();
    expect((await published).status()).toBe(201);

    const mine = await request.get(`${API_URL}/swipe/flashes/mine`, {
      headers: bearer(author.token),
    });
    const [flash] = ((await mine.json()) as { items: Array<{ id: string }> }).items;
    expect(flash).toBeTruthy();
    const flashId = flash!.id;

    // --- The mentioned match sees it and can go to the chat; the poll answers. -----------------
    const mentioned = await inSwipe(browser, baseURL, friend);
    contexts.push(mentioned.context);
    await openFlash(mentioned.page, flashId);
    const link = mentioned.page.getByRole('link', { name: /te ha mencionado/ });
    await expect(link).toBeVisible();
    await expect(link).toHaveAttribute('href', /\/matches\/[0-9a-f-]{36}$/);
    // Said once, before the first tap, that the author sees who answers.
    await expect(mentioned.page.getByText(`${author.user.nickname} verá tu respuesta`)).toHaveCount(
      1,
    );
    await mentioned.page.getByRole('button', { name: 'Café', exact: true }).click();
    await expect(mentioned.page.getByRole('button', { name: 'Café', exact: true })).toBeDisabled();

    // --- The other match sees the poll and the question, and no mention. -----------------------
    const answering = await inSwipe(browser, baseURL, viewer);
    contexts.push(answering.context);
    const other = answering.page;
    await openFlash(other, flashId);
    await expect(other.getByRole('group', { name: `Té o café ${tag}` })).toBeVisible();
    await expect(other.getByRole('link', { name: /mencionado/ })).toHaveCount(0);
    await expect(other.getByText(new RegExp(`@?${friend.user.nickname}`))).toHaveCount(0);
    const asked = other.getByRole('group', { name: `Pregúntame ${tag}` });
    await asked.getByRole('button', { name: 'Responder', exact: true }).click();
    // The open box is the same group, drawn upright on the screen.
    const box = other.getByRole('group', { name: `Pregúntame ${tag}` });
    await box.getByLabel(/Tu respuesta a/).fill(`Una respuesta ${tag}`);
    await box.getByRole('button', { name: 'Enviar', exact: true }).click();
    await expect(box.getByText('Respuesta enviada')).toBeVisible();

    // What the API sent this viewer (read once the page has done its own view and the answer).
    const api = await request.post(`${API_URL}/swipe/flashes/${flashId}/view`, {
      headers: bearer(viewer.token),
      data: { ackListed: true },
    });
    const sent = (await api.json()) as { stickers: Array<{ type: string }> };
    expect(sent.stickers.map((sticker) => sticker.type).sort()).toEqual(['POLL', 'QUESTION']);

    // --- The author reads who answered, by name, in the activity sheet. ------------------------
    await page.goto(`/es/flash/${flashId}`);
    await page.getByRole('button', { name: /^Actividad/ }).click();
    const sheet = page.locator('dialog[data-panel="activity"]');
    await expect(sheet.getByRole('heading', { name: 'Respuestas' })).toBeVisible();
    // The friend's own row says what the friend chose.
    await expect(
      sheet
        .getByRole('listitem')
        .filter({ hasText: `@${friend.user.nickname}` })
        .filter({ hasText: 'Café' }),
    ).toBeVisible();
    await expect(sheet.getByText(`Una respuesta ${tag}`)).toBeVisible();
    await expect(sheet.getByText(`@${viewer.user.nickname}`).first()).toBeVisible();
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
    await Promise.all([author, friend, viewer].map((one) => deleteNeoqlickUser(request, one.user)));
  }
});

import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test';
import { onboardSwipe, signInWithToken } from '../e2e-rt/rt';
import { API_URL, createNeoqlickUser, deleteNeoqlickUser, neoqlickUrl, runTag } from './helpers';

/*
 * The hidden words of Swipe's settings (the privacy page of "My profile"): a line to write a word
 * and "Add", the words as chips with a cross each, saved by themselves, 50 at a time. They are
 * added, added again (nothing changes), refused when there is nothing to match, removed and still
 * there or gone after a reload, at the width of a small phone and at a desktop's, with a word of
 * forty letters and no space that must not widen anything.
 */
test.use({
  launchOptions: { executablePath: process.env.E2E_CHROMIUM_PATH || undefined },
});

const SIZES = [
  { width: 360, height: 740 },
  { width: 1280, height: 800 },
];
const LONG = 'abcdefghijklmnopqrstuvwxyzabcdefghijklmn';

type Account = { name: string; username: string; email: string; password: string; token: string };

async function account(request: APIRequestContext): Promise<Account> {
  const tag = runTag();
  const user = {
    name: 'hw',
    username: `hw_${tag}`,
    email: `e2e-hidden-${tag}@neoqlick.test`,
    password: `hidden-pass-${tag}-0`,
  };
  const token = await createNeoqlickUser(request, user);
  await onboardSwipe(request, token);
  return { ...user, token };
}

/** The section of the hidden words: the page has other regions, so every locator starts here. */
const section = (page: Page) => page.getByRole('region', { name: 'Palabras ocultas' });
const line = (page: Page) => section(page).getByLabel('Palabra que ocultar');
const addButton = (page: Page) =>
  section(page).getByRole('button', { name: 'Añadir', exact: true });
const chips = (page: Page) => section(page).getByRole('listitem');
const crossOf = (page: Page, word: string) =>
  section(page).getByRole('button', { name: `Quitar ${word}`, exact: true });
/** What the polite line says (the only `output` of the section). */
const said = (page: Page) => section(page).locator('output');

async function add(page: Page, word: string) {
  await line(page).fill(word);
  await addButton(page).click();
}

/** Nothing is wider than the screen, and the targets and the button are the size they should be. */
async function checkLayout(page: Page, size: (typeof SIZES)[number], at: string) {
  const wide = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(wide, `${at}: the page does not scroll sideways`).toBeLessThanOrEqual(size.width);
  const box = await section(page).boundingBox();
  const add = await addButton(page).boundingBox();
  // On a phone the button is a target of 44 px; with a mouse it is the small button of the site.
  if (size.width < 600) {
    expect(add!.height, `${at}: Add is 44 px high`).toBeGreaterThanOrEqual(43.5);
  }
  // Sized to its content: never the width of the card.
  expect(add!.width, `${at}: Add is not full width`).toBeLessThan(box!.width * 0.6);
  for (const chip of await chips(page).all()) {
    const found = (await chip.boundingBox())!;
    expect(found.x, `${at}: a chip is on screen`).toBeGreaterThanOrEqual(0);
    expect(found.x + found.width, `${at}: a chip is on screen`).toBeLessThanOrEqual(
      size.width + 0.5,
    );
    const cross = (await chip.getByRole('button').boundingBox())!;
    expect(cross.width, `${at}: a cross is 44 px wide`).toBeGreaterThanOrEqual(43.5);
    expect(cross.height, `${at}: a cross is 44 px high`).toBeGreaterThanOrEqual(43.5);
  }
}

/** The words on screen, whatever their order. */
async function expectWords(list: Locator, words: string[]) {
  await expect(list).toHaveCount(words.length);
  await expect
    .poll(async () => (await list.allInnerTexts()).map((text) => text.trim()).toSorted())
    .toEqual(words.toSorted());
}

/** Removes one word, waits for the answer (a reload before it would bring the word back) and checks where the focus went: the next chip's cross, or the line after the last. */
async function remove(page: Page, word: string) {
  const before = (await chips(page).allInnerTexts()).map((text) => text.trim());
  const next = before[before.indexOf(word) + 1];
  await crossOf(page, word).click();
  await expect(chips(page)).toHaveCount(before.length - 1);
  await expect(next === undefined ? line(page) : crossOf(page, next)).toBeFocused();
  await expect(said(page)).toHaveText(`Quitada: ${word}`);
}

test('hidden words: add, a word again, a refusal, remove, reload, at 360 and 1280 px', async ({
  browser,
  request,
  baseURL,
}) => {
  test.setTimeout(150_000);
  const base = neoqlickUrl('swipe', baseURL);
  const me = await account(request);
  try {
    for (const size of SIZES) {
      const at = `${size.width}x${size.height}`;
      const context = await browser.newContext({ baseURL: base, viewport: size });
      await signInWithToken(context, base, me.token);
      const page = await context.newPage();
      await page.goto('/es/me/privacy');

      await test.step(`${at}: with no words there is the line, its button and one sentence`, async () => {
        await expect(line(page)).toBeVisible();
        await expect(chips(page)).toHaveCount(0);
        await expect(
          section(page).getByRole('button', { name: 'Ver más', exact: true }),
        ).toHaveCount(0);
        await expect(
          section(page).getByText(
            'En tus Directos, un comentario con alguna de estas palabras solo lo ve quien lo escribió.',
          ),
        ).toBeVisible();
        await expect(section(page).locator('img, svg')).toHaveCount(0);
        await checkLayout(page, size, `${at} empty`);
      });

      await test.step(`${at}: a word is added at once, the focus stays in the line and it is said`, async () => {
        await add(page, 'alfa');
        await expectWords(chips(page), ['alfa']);
        await expect(line(page)).toHaveValue('');
        await expect(line(page)).toBeFocused();
        await expect(said(page)).toHaveText('Añadida: alfa');
        await expect(crossOf(page, 'alfa')).toBeVisible();
      });

      await test.step(`${at}: Enter adds too, and the same word again changes nothing and says no error`, async () => {
        await line(page).fill('Alfa');
        await line(page).press('Enter');
        await expect(said(page)).toHaveText('Añadida: Alfa');
        // Compared after the accents and the case: still one "alfa".
        await expectWords(chips(page), ['alfa']);
        await expect(section(page).getByRole('alert')).toHaveCount(0);
        await expect(line(page)).toBeFocused();
        await line(page).fill('beta gamma');
        await line(page).press('Enter');
        await expectWords(chips(page), ['alfa', 'beta gamma']);
      });

      await test.step(`${at}: a line with nothing to match is refused at the field and keeps what was typed`, async () => {
        await add(page, '!!!');
        await expect(section(page).getByRole('alert')).toHaveText(
          'Usa una palabra o una frase corta, de 40 caracteres como máximo.',
        );
        await expect(line(page)).toHaveValue('!!!');
        await expect(line(page)).toHaveAttribute('aria-invalid', 'true');
        await expect(line(page)).toBeFocused();
        await expectWords(chips(page), ['alfa', 'beta gamma']);
        // A word of 41 characters is refused the same way.
        await add(page, `${LONG}x`);
        // Back in the line: the answer has come, and the error is this word's.
        await expect(line(page)).toHaveValue(`${LONG}x`);
        await expect(section(page).getByRole('alert')).toBeVisible();
        await expectWords(chips(page), ['alfa', 'beta gamma']);
      });

      await test.step(`${at}: a word of 40 letters and no space stays inside its chip`, async () => {
        await add(page, LONG);
        await expect(section(page).getByRole('alert')).toHaveCount(0);
        await expectWords(chips(page), ['alfa', 'beta gamma', LONG]);
        await checkLayout(page, size, `${at} with a long word`);
      });

      await test.step(`${at}: they are still there after a reload`, async () => {
        await page.reload();
        await expectWords(chips(page), ['alfa', 'beta gamma', LONG]);
        await expect(crossOf(page, LONG)).toBeVisible();
        await expect(line(page)).toHaveValue('');
      });

      await test.step(`${at}: the cross of a word removes it, the focus goes on (to the next chip, or to the line after the last), and it is gone after a reload`, async () => {
        await remove(page, 'alfa');
        await expectWords(chips(page), ['beta gamma', LONG]);
        await page.reload();
        await expectWords(chips(page), ['beta gamma', LONG]);
        await remove(page, LONG);
        await remove(page, 'beta gamma');
        await expect(line(page)).toBeFocused();
        await expect(chips(page)).toHaveCount(0);
        await page.reload();
        await expect(chips(page)).toHaveCount(0);
      });

      await context.close();
    }
  } finally {
    await deleteNeoqlickUser(request, me);
  }
});

test('hidden words come 50 at a time and a removal in between skips none and repeats none', async ({
  browser,
  request,
  baseURL,
}) => {
  test.setTimeout(120_000);
  const base = neoqlickUrl('swipe', baseURL);
  const me = await account(request);
  try {
    const words = Array.from(
      { length: 60 },
      (_, index) => `palabra${String(index + 1).padStart(2, '0')}`,
    );
    for (const batch of [words.slice(0, 30), words.slice(30)]) {
      const sent = await request.post(`${API_URL}/swipe/hidden-words`, {
        headers: { Authorization: `Bearer ${me.token}` },
        data: { words: batch },
      });
      expect(sent.ok()).toBe(true);
    }
    const context = await browser.newContext({ baseURL: base, viewport: SIZES[0] });
    await signInWithToken(context, base, me.token);
    const page = await context.newPage();
    await page.goto('/es/me/privacy');

    const more = section(page).getByRole('button', { name: 'Ver más', exact: true });
    await expect(chips(page)).toHaveCount(50);
    await expect(more).toBeVisible();

    // The last word of the first page (the one the next page is asked for after) goes first.
    const first = (await chips(page).last().innerText()).trim();
    await crossOf(page, first).click();
    await expect(chips(page)).toHaveCount(49);
    await more.click();
    await expect(chips(page)).toHaveCount(59);
    await expect(more).toHaveCount(0);

    const shown = (await chips(page).allInnerTexts()).map((text) => text.trim());
    expect(new Set(shown).size, 'no word is shown twice').toBe(59);
    expect(shown.toSorted(), 'every word but the removed one is shown').toEqual(
      words.filter((word) => word !== first).toSorted(),
    );
    await context.close();
  } finally {
    await deleteNeoqlickUser(request, me);
  }
});

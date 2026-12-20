import { expect, test, type BrowserContext, type Locator, type Page } from '@playwright/test';
import { VIDEOCHAT_TERMS_VERSION } from '../src/lib/videochat-terms';
import {
  accountUrl,
  API_URL,
  createNeoqlickUser,
  deleteNeoqlickUser,
  neoqlickUrl,
  runTag,
  type NeoqlickUser,
} from './helpers';

/*
 * The account's notification page is a matrix: one row per event, grouped by app, with two
 * switches (Centre and Push), one save for the whole page and a reason under every switch that is
 * locked. At 390 and 1280 px: the page is short, each row keeps its two switches on its line, the
 * save bar is on screen, and a toggle that is saved is still there after a reload.
 */

const SIZES = [
  { width: 390, height: 844 },
  { width: 1280, height: 800 },
];

const tag = runTag();
const member: NeoqlickUser = {
  name: `Matrix ${tag}`,
  email: `matrix-${tag}@neoqlick.test`,
  password: 'matrix-pass-12345',
};
let token = '';

test.beforeAll(async ({ request }) => {
  token = await createNeoqlickUser(request, member);
  const auth = { Authorization: `Bearer ${token}` };
  for (const app of ['cruising', 'swipe', 'videochat']) {
    const status = await request.get(`${API_URL}/${app}/me`, { headers: auth });
    const told = ((await status.json()) as { termsVersion?: string }).termsVersion;
    const entered = await request.put(`${API_URL}/${app}/me`, {
      headers: auth,
      data: {
        acceptTerms: true,
        consentSpecialData: true,
        termsVersion: told || VIDEOCHAT_TERMS_VERSION,
      },
    });
    expect(entered.ok(), `${app} entered`).toBeTruthy();
  }
  // Swipe's emails belong to a profile: a date and a gender are enough for it to exist.
  await request.patch(`${API_URL}/cruising/profile`, { headers: auth, data: {} });
});

test.afterAll(async ({ request }) => {
  await deleteNeoqlickUser(request, member);
});

async function signedIn(context: BrowserContext, baseURL: string | undefined) {
  await context.addCookies([
    { name: 'cq_at', value: token, url: neoqlickUrl('account', baseURL), httpOnly: true },
  ]);
}

/** The vertical middle of an element, to see two controls on one line. */
const middle = async (page: Page, selector: ReturnType<Page['locator']>) => {
  const box = (await selector.boundingBox())!;
  return box.y + box.height / 2;
};

/** The daily limit's box ends above the bar's top, once the page has stopped scrolling. */
async function expectAboveBar(page: Page, save: Locator) {
  const limit = page.getByLabel('Límite diario de push');
  // The page scrolls smoothly: wait until it has stopped, then compare once (a poll on the
  // comparison itself would pass on a sample taken on the way).
  let last = -1;
  await expect
    .poll(async () => {
      const now = await page.evaluate(() => scrollY);
      const settled = now === last;
      last = now;
      return settled;
    })
    .toBe(true);
  const field = (await limit.boundingBox())!;
  const bar = (await save.locator('xpath=..').boundingBox())!;
  expect(field.y + field.height, 'the limit ends above the save bar').toBeLessThanOrEqual(bar.y);
}

/** With the bar at the foot of the last card, the card's last control ends above the bar. */
async function expectLastCardAboveBar(page: Page, save: Locator) {
  await page.evaluate(() => {
    const card = document.getElementById('centre-quiet')!.closest('section')!;
    scrollTo({
      top: card.getBoundingClientRect().bottom + scrollY - innerHeight,
      behavior: 'instant',
    });
  });
  await expectAboveBar(page, save);
}

/**
 * Start with the limit straddling the edge of the room a fixed 6rem would keep (a browser reveals only what is out of that room, so
 * without room kept for the bar the field would stay under it), then Shift+Tab to it from the save
 * button: it must end up above the bar.
 */
async function limitClearsBar(page: Page, save: Locator) {
  await page.evaluate(() => {
    const input = document.getElementById('field-settings-dailyLimit')!;
    const top = input.getBoundingClientRect().top + scrollY;
    scrollTo({ top: top - innerHeight + 116, behavior: 'instant' });
  });
  await save.focus();
  await page.keyboard.press('Shift+Tab');
  await expect(page.getByLabel('Límite diario de push')).toBeFocused();
  await expectAboveBar(page, save);
}

for (const size of SIZES) {
  test.describe(`${size.width} px`, () => {
    test.use({ viewport: size, isMobile: size.width < 600, hasTouch: size.width < 600 });

    test('is a short matrix with one save, locked switches say why, and a save persists', async ({
      page,
      request,
      baseURL,
    }) => {
      await signedIn(page.context(), baseURL);
      await page.goto(accountUrl('/es/notifications', baseURL));
      const cruising = page.getByRole('region', { name: /Cruising/ });
      await expect(cruising.getByRole('table')).toBeVisible();

      // One save button for the page, not one per app.
      await expect(page.getByRole('button', { name: 'Guardar cambios', exact: true })).toHaveCount(
        1,
      );
      // Each event is a row with the two columns, and the page is no longer a wall of checkboxes.
      await expect(cruising.getByRole('columnheader', { name: 'Centro' })).toBeVisible();
      await expect(cruising.getByRole('columnheader', { name: 'Push' })).toBeVisible();

      expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBeLessThan(
        size.width < 600 ? 5200 : 4000,
      );
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        size.width,
      );

      // Both switches of a row sit on the row's own line, and each is a 44 px target.
      const messages = cruising.getByRole('row', { name: /Mensajes/ });
      const centre = messages.getByLabel('Mensajes: Centro');
      const push = messages.getByLabel('Mensajes: Push');
      const line = await middle(page, messages.getByRole('rowheader'));
      expect(Math.abs((await middle(page, centre)) - line)).toBeLessThan(24);
      expect(Math.abs((await middle(page, push)) - line)).toBeLessThan(24);
      const hit = (await centre.boundingBox())!;
      expect(hit.width).toBeGreaterThanOrEqual(44);
      expect(hit.height).toBeGreaterThanOrEqual(44);

      // A mandatory event's centre switch is locked and says so; the push of an app whose push is
      // off is locked and says so, once per switch.
      const published = cruising.getByRole('row', { name: /Tu sitio se ha publicado/ });
      await expect(published.getByLabel('Tu sitio se ha publicado: Centro')).toBeDisabled();
      await expect(published.getByText('Obligatorio')).toBeVisible();
      await expect(messages.getByText('Desactivado', { exact: true })).toBeVisible();
      await expect(push).toBeDisabled();

      // The save bar is on the screen from the top of a long page, at the button's own width, on
      // the right.
      const save = page.getByRole('button', { name: 'Guardar cambios', exact: true });
      await expect(save).toBeInViewport();
      const bar = (await save.boundingBox())!;
      expect(bar.width).toBeLessThan(size.width * 0.6);
      const column = (await cruising.boundingBox())!;
      expect(bar.x + bar.width).toBeGreaterThan(column.x + column.width - 48);

      // Cards are spaced by the stack's gap alone: the save bar takes no room between two of them.
      const cards = await page.evaluate(() =>
        [...document.querySelectorAll('main section[aria-labelledby]')].map((el) => {
          const box = el.getBoundingClientRect();
          return { top: box.top + scrollY, bottom: box.bottom + scrollY };
        }),
      );
      expect(cards.length).toBeGreaterThanOrEqual(4);
      for (let i = 1; i < cards.length; i++) {
        const gap = cards[i]!.top - cards[i - 1]!.bottom;
        expect(gap, `gap between cards ${i - 1} and ${i}`).toBeGreaterThanOrEqual(0);
        expect(gap, `gap between cards ${i - 1} and ${i}`).toBeLessThanOrEqual(40);
      }

      // Tabbing back to the daily limit (the last field, down by the bar) never leaves it under it.
      await limitClearsBar(page, save);

      // A refused submit shows its error in the bar and moves the focus to the field that is wrong:
      // the bar grows with the error, and the room kept for it with it.
      await page
        .locator('form')
        .first()
        .evaluate((form) => ((form as HTMLFormElement).noValidate = true));
      await page.getByLabel('Límite diario de push').fill('500');
      await save.click();
      await expect(
        page.getByText('Escribe un número del 5 al 100.', { exact: true }).first(),
      ).toBeVisible();
      await expect(page.getByLabel('Límite diario de push')).toBeFocused();
      await expectAboveBar(page, save);

      // Toggle a centre switch and an email, set the limit, save, reload: it is all still there.
      await centre.uncheck();
      await cruising.getByLabel('Correos sobre mis mensajes y mis sitios').uncheck();
      await page.getByLabel('Límite diario de push').fill('30');
      await save.click();
      await expect(page.getByText('Guardado.').first()).toBeVisible();
      // With "Guardado." in the bar (taller than before), the last card still ends above it and the
      // limit still clears it.
      await expectLastCardAboveBar(page, save);
      await limitClearsBar(page, save);
      await page.reload();
      const after = page
        .getByRole('region', { name: /Cruising/ })
        .getByRole('row', { name: /Mensajes/ });
      await expect(after.getByLabel('Mensajes: Centro')).not.toBeChecked();
      await expect(page.getByLabel('Correos sobre mis mensajes y mis sitios')).not.toBeChecked();
      await expect(page.getByLabel('Límite diario de push')).toHaveValue('30');

      // And it is what the API holds; a save never touched the kinds it did not show.
      const preferences = await request.get(`${API_URL}/notifications/preferences`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const { kinds, settings } = (await preferences.json()) as {
        kinds: { app: string; kind: string; centre: boolean }[];
        settings: { dailyLimit: number };
      };
      expect(settings.dailyLimit).toBe(30);
      expect(kinds.find((k) => k.app === 'CRUISING' && k.kind === 'MESSAGE')?.centre).toBe(false);
      expect(kinds.find((k) => k.app === 'CRUISING' && k.kind === 'WINK')?.centre).toBe(true);

      // Put it back for the other size.
      await after.getByLabel('Mensajes: Centro').check();
      await page.getByRole('button', { name: 'Guardar cambios', exact: true }).click();
      await expect(page.getByText('Guardado.').first()).toBeVisible();
    });
  });
}

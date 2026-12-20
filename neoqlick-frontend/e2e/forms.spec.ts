import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { testPng } from './images';
import {
  accountUrl,
  createNeoqlickUser,
  deleteNeoqlickUser,
  neoqlickUrl,
  runTag,
  type NeoqlickUser,
} from './helpers';

/*
 * Forms and gates. A gate refused on submit moves the focus to the first control that is wrong and
 * says so to a screen reader; its checks are 44 px rows in regular weight with the long legal text
 * one tap away; a sign-up with nothing typed says what each field needs; the photo picker is a
 * button and a name in the page's language. At 390 and 1280 px.
 */

const SIZES = [
  { width: 390, height: 844 },
  { width: 1280, height: 800 },
];

const tag = runTag();
const newcomer: NeoqlickUser = {
  name: `Forms ${tag}`,
  email: `forms-${tag}@neoqlick.test`,
  password: 'forms-pass-12345',
};
let token = '';

test.beforeAll(async ({ request }) => {
  token = await createNeoqlickUser(request, newcomer);
});

test.afterAll(async ({ request }) => {
  await deleteNeoqlickUser(request, newcomer);
});

async function asNewcomer(context: BrowserContext, baseURL: string | undefined, value = token) {
  const hosts = ['', 'account', 'cruising', 'swipe', 'videochat'].map((name) =>
    neoqlickUrl(name, baseURL),
  );
  await context.addCookies(hosts.map((url) => ({ name: 'cq_at', value, url, httpOnly: true })));
}

const GATES = [
  { name: 'swipe', host: 'swipe', path: '/es/deck', submit: 'Entrar' },
  { name: 'cruising', host: 'cruising', path: '/es/me', submit: 'Continuar' },
  { name: 'videochat', host: 'videochat', path: '/es/room', submit: 'Entrar' },
] as const;

/** The checks of a gate: their label's weight and the row's height. */
async function rows(page: Page) {
  return page.evaluate(() =>
    [...document.querySelectorAll<HTMLInputElement>('form input[type=checkbox]')].map((box) => {
      const row = box.closest('label')!;
      return {
        weight: getComputedStyle(row).fontWeight,
        height: Math.round(row.getBoundingClientRect().height),
        checked: box.checked,
      };
    }),
  );
}

for (const size of SIZES) {
  test.describe(`${size.width} px`, () => {
    test.use({ viewport: size, isMobile: size.width < 600, hasTouch: size.width < 600 });

    for (const gate of GATES) {
      test(`the ${gate.name} gate: rows, collapsed legal text, focus on the first error`, async ({
        page,
        baseURL,
      }) => {
        await asNewcomer(page.context(), baseURL);
        await page.goto(`${neoqlickUrl(gate.host, baseURL)}${gate.path}`);
        const accept = page.getByLabel(/Tengo 18 años o más/);
        const consent = page.getByLabel(/Consiento que Neoqlick trate datos/);
        await expect(accept).toBeVisible();

        // Two checks, none ticked, each a regular-weight row of at least 44 px.
        const before = await rows(page);
        expect(before).toHaveLength(2);
        for (const row of before) {
          expect(row.checked).toBe(false);
          expect(row.weight).toBe('400');
          expect(row.height).toBeGreaterThanOrEqual(44);
        }
        // The whole row is the label: a click on its far edge ticks the box.
        const box = (await accept.locator('xpath=ancestor::label').boundingBox())!;
        await page.mouse.click(box.x + box.width - 4, box.y + box.height / 2);
        await expect(accept).toBeChecked();
        await accept.uncheck();

        // The consent's long note is behind a link, and opens.
        const more = page.locator('details summary', { hasText: 'Más información' }).last();
        await expect(more).toBeVisible();
        await expect(page.getByText(/Datos de categoría especial/)).toBeHidden();
        await more.click();
        await expect(page.getByText(/Datos de categoría especial/)).toBeVisible();

        // Refused with nothing ticked: the focus lands on the first check, which says why.
        await page.getByRole('button', { name: gate.submit, exact: true }).click();
        await expect(accept).toBeFocused();
        await expect(accept).toHaveAttribute('aria-invalid', 'true');
        const described = await accept.getAttribute('aria-describedby');
        expect(described).toContain('-error');
        await expect(
          page.locator(`#${described!.split(' ').find((id) => id.endsWith('-error'))}`),
        ).toBeVisible();
        await expect(page.locator('form div[aria-live]')).toContainText(/error/);

        // Ticked, refused again on the other: the focus moves on to it.
        await accept.check();
        await page.getByRole('button', { name: gate.submit, exact: true }).click();
        await expect(consent).toBeFocused();
        await expect(consent).toHaveAttribute('aria-invalid', 'true');

        // Nothing was ticked for them, and the page does not overflow the screen.
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
          size.width,
        );
      });
    }

    test('sign-up with nothing typed says what each field needs and focuses the first', async ({
      page,
      baseURL,
    }) => {
      await page.goto(accountUrl('/es/register', baseURL));
      await page.locator('form button[type=submit]').first().click();
      await expect(page.getByLabel('Nombre de usuario')).toBeFocused();
      await expect(
        page.getByText('Elige un nombre de usuario de 3 a 20 caracteres.'),
      ).toBeVisible();
      await expect(page.getByText(/Elige tu fecha de nacimiento: día, mes y año/)).toBeVisible();
      await expect(
        page.getByText('Escribe tu correo, por ejemplo nombre@ejemplo.com.'),
      ).toBeVisible();
      // The password's rule is said once (the hint), its error says what is wrong.
      await page.getByLabel('Contraseña', { exact: true }).fill('corta');
      await page.locator('form button[type=submit]').first().click();
      const text = await page.locator('form').innerText();
      expect(text.match(/Al menos 12 caracteres/g)).toHaveLength(1);
      expect(text).toContain('Todavía es demasiado corta');
      await expect(page.getByLabel('Contraseña', { exact: true })).toHaveAttribute(
        'aria-invalid',
        'true',
      );
    });

    test('the photo picker is a button and a name, in the page’s language', async ({
      page,
      baseURL,
      request,
    }) => {
      // A member of their own: entering Swipe here must not touch the gates above.
      const photographer: NeoqlickUser = {
        name: `Photo ${tag} ${size.width}`,
        email: `forms-photo-${size.width}-${tag}@neoqlick.test`,
        password: 'forms-pass-12345',
      };
      const photoToken = await createNeoqlickUser(request, photographer);
      await asNewcomer(page.context(), baseURL, photoToken);
      await page.goto(`${neoqlickUrl('swipe', baseURL)}/es/deck`);
      await page.getByLabel(/Tengo 18 años o más/).check();
      await page.getByLabel(/Consiento que Neoqlick trate datos/).check();
      await page.getByRole('button', { name: 'Entrar', exact: true }).click();
      await expect(page.getByLabel(/Tengo 18 años o más/)).toBeHidden();
      await page.goto(`${neoqlickUrl('swipe', baseURL)}/es/me`);
      await page.getByRole('button', { name: 'Añadir una foto' }).click();
      const input = page.getByLabel('Elige una foto', { exact: true });
      const picker = input.locator('xpath=ancestor::div[contains(@class,"upload")][1]');
      await expect(picker.locator('button', { hasText: 'Elegir foto' })).toBeVisible();
      await expect(picker.getByText('Ningún archivo elegido')).toBeVisible();
      // The button keeps its own width, and none of the browser's English shows.
      const width = await picker
        .locator('button', { hasText: 'Elegir foto' })
        .evaluate((el) => el.getBoundingClientRect().width);
      expect(width).toBeLessThan(size.width * 0.8);
      expect(await picker.innerText()).not.toMatch(/Choose File|No file chosen/);
      // Choosing a file shows its name and turns the button into "change".
      await input.setInputFiles({ name: 'me.png', mimeType: 'image/png', buffer: testPng(7) });
      await expect(picker.getByText('me.png')).toBeVisible();
      await expect(picker.locator('button', { hasText: 'Cambiar archivo' })).toBeVisible();
      await deleteNeoqlickUser(request, photographer);
    });
  });
}

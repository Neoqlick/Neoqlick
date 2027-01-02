import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { describeFlash, inShareOptions, shareOptions } from './composer-share';
import {
  chooseFile,
  createNeoqlickUser,
  deleteNeoqlickUser,
  neoqlickUrl,
  runTag,
  signIn,
} from './helpers';
import { testPng } from './images';
import { behindTheLayer, ONLY_NIGHT } from './night-layer';
import { smallTargets } from './touch-targets';

/*
 * The last step of the Flash composer: one tap publishes, to everyone or to the matches. What each
 * press sends, the options, a cancel, a refusal, going back and forth, a double tap, the keyboard,
 * and what is painted below the layer. With E2E_SHOTS_DIR set, every screen is saved as a picture.
 */
test.use({
  launchOptions: { executablePath: process.env.E2E_CHROMIUM_PATH || undefined },
});

const SCREENS = [
  { width: 360, height: 640 },
  { width: 390, height: 844 },
  { width: 430, height: 932 },
  { width: 844, height: 390 },
  { width: 1280, height: 800 },
] as const;

const shots = process.env.E2E_SHOTS_DIR;
if (shots) mkdirSync(shots, { recursive: true });
async function shot(page: Page, name: string) {
  const size = page.viewportSize()!;
  if (shots)
    await page.screenshot({
      path: join(shots, `${size.width}x${size.height}-${name}.png`),
      animations: 'disabled',
    });
}

const share = (page: Page) => page.getByRole('button', { name: 'Compartir', exact: true });
const matchesOnly = (page: Page) => page.getByRole('button', { name: 'Solo matches', exact: true });
const next = (page: Page) => page.getByRole('button', { name: 'Siguiente' });
const alerts = (page: Page) => page.locator('[role=alert]:not(#__next-route-announcer__)');
const mark = (page: Page) =>
  page.locator('dialog[open] section > div p', { hasText: 'Ver una vez' });

type Part = Record<string, string>;
/** What each upload carried: written by the page itself, since the page is replaced when it is done. */
const posts = (page: Page) =>
  page.evaluate(() => JSON.parse(sessionStorage.getItem('flashPosts') ?? '[]') as Part[]);

const user = (() => {
  const tag = runTag();
  return {
    name: 'share',
    username: `shr_${tag}`,
    nickname: `shr_${tag}`,
    email: `e2e-composer-share-${tag}@neoqlick.test`,
    password: `swipe-pass-${tag}-0`,
  };
})();
let state: Awaited<ReturnType<Awaited<ReturnType<Browser['newContext']>>['storageState']>>;

test.beforeAll(async ({ browser, request, baseURL }) => {
  await createNeoqlickUser(request, user);
  const context = await browser.newContext({ baseURL: neoqlickUrl('swipe', baseURL) });
  const page = await context.newPage();
  await signIn(page, user, '/es/swipe/deck');
  await page.goto('/es/create');
  await page.getByLabel(/Tengo 18 años o más/).check();
  await page.getByLabel(/Consiento que Neoqlick trate datos/).check();
  await page.getByRole('button', { name: 'Entrar' }).click();
  await expect(page.getByLabel(/Tengo 18 años o más/)).toBeHidden();
  state = await context.storageState();
  await context.close();
});
test.afterAll(({ request }) => deleteNeoqlickUser(request, user));

/** Opens the editor with a photo, in a page that writes down what it uploads. */
async function withPhoto(
  browser: Browser,
  baseURL: string | undefined,
  size: { width: number; height: number },
  run: (page: Page, base: string) => Promise<void>,
  locale = 'es',
) {
  const base = neoqlickUrl('swipe', baseURL);
  const touch = size.width < 1000;
  const context = await browser.newContext({
    baseURL: base,
    viewport: size,
    storageState: state,
    hasTouch: touch,
  });
  try {
    await context.addInitScript(() => {
      const send = XMLHttpRequest.prototype.send;
      XMLHttpRequest.prototype.send = function (body) {
        if (body instanceof FormData) {
          const sent = JSON.parse(sessionStorage.getItem('flashPosts') ?? '[]') as unknown[];
          sent.push(
            Object.fromEntries(
              [...body.entries()].map(([key, value]) => [
                key,
                typeof value === 'string' ? value : value.type,
              ]),
            ),
          );
          sessionStorage.setItem('flashPosts', JSON.stringify(sent));
        }
        return send.call(this, body);
      };
    });
    const page = await context.newPage();
    await page.goto(`/${locale}/create`);
    await chooseFile(page, {
      name: 'a.png',
      mimeType: 'image/png',
      buffer: testPng(3, 720, 1280),
    });
    await expect(page.locator('dialog[open] [class*=toolsBar]')).toBeVisible({ timeout: 15_000 });
    await run(page, base);
    // The session may have been renewed by the page: the next test goes on from there.
    state = await context.storageState();
  } finally {
    await context.close();
  }
}

async function addText(page: Page, text: string) {
  await page.getByRole('button', { name: 'Añadir texto' }).click();
  const layer = page.getByRole('region', { name: 'Editar texto', exact: true });
  await layer.getByRole('textbox', { name: 'Texto', exact: true }).fill(text);
  await layer.getByRole('button', { name: 'Hecho' }).click();
  await expect(layer).toBeHidden();
}

async function addStroke(page: Page) {
  await page.getByRole('button', { name: 'Dibujar' }).click();
  const box = (await page.locator('dialog[open] [data-drawing=true]').boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.2, box.y + box.height * 0.3);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.8, box.y + box.height * 0.35, { steps: 6 });
  await page.mouse.up();
  await page.getByRole('button', { name: 'Hecho' }).click();
}

/** Answers the uploads in place of the server, so nothing is published. */
const refuse = (page: Page, status: number, body: object) =>
  page.route('**/es/swipe/api/flash', (route) =>
    route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) }),
  );

for (const size of SCREENS) {
  const name = `${size.width}x${size.height}`;

  test(`${name}: everything is on the screen, readable before publishing and big enough to touch`, async ({
    browser,
    baseURL,
  }) => {
    test.setTimeout(90_000);
    await withPhoto(browser, baseURL, size, async (page) => {
      await addText(page, 'Hola');
      const at = (await next(page).boundingBox())!;
      await next(page).click();
      await expect(share(page)).toBeVisible();

      // Nothing to open or to scroll: the buttons, the line with the declaration and its link.
      const links = page.locator('dialog[open]').getByRole('link', { name: 'las condiciones' });
      const parts = [
        share(page),
        matchesOnly(page),
        page.getByRole('button', { name: 'Opciones' }),
        page.getByText(/Dura 24 horas.*Al compartir confirmas/),
        links,
        page.getByRole('button', { name: 'Cómo funciona' }),
        page.getByRole('button', { name: 'Volver a editar' }),
      ];
      for (const part of parts) await expect(part).toBeInViewport({ ratio: 1 });
      expect(await smallTargets(page)).toEqual([]);
      for (const button of [share(page), matchesOnly(page)])
        expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44);

      // The second half of a double tap on Next does not fall on a button that publishes.
      for (const button of [share(page), matchesOnly(page)]) {
        const box = (await button.boundingBox())!;
        const x = at.x + at.width / 2;
        const y = at.y + at.height / 2;
        const hit = x >= box.x && x <= box.x + box.width && y >= box.y && y <= box.y + box.height;
        expect(hit).toBe(false);
      }

      // The photo is the largest 9:16 box, with its text on it.
      const picture = (await page.locator('dialog[open] canvas').first().boundingBox())!;
      expect(picture.width / picture.height).toBeCloseTo(9 / 16, 1);
      expect(Math.max(picture.height / size.height, picture.width / size.width)).toBeGreaterThan(
        0.94,
      );
      await expect(page.locator('dialog[open] section').getByText('Hola')).toBeVisible();

      // Below the layer (behind the floating bar of Safari on iOS) there is only night.
      expect(await behindTheLayer(page)).toEqual(ONLY_NIGHT);
      await shot(page, '1-share');

      await page.getByRole('button', { name: 'Opciones' }).click();
      await expect(shareOptions(page)).toBeInViewport();
      await shareOptions(page).getByRole('switch', { name: 'Ver una vez' }).check();
      expect(await smallTargets(page)).toEqual([]);
      await shot(page, '2-options');
      await page.keyboard.press('Escape');
      await expect(shareOptions(page)).toBeHidden();
      await expect(mark(page)).toBeInViewport({ ratio: 1 });
      await expect(page.locator('dialog[open] output[aria-live=polite]')).toHaveText(
        '«Ver una vez» activado.',
      );
      await shot(page, '3-once');

      await page.getByRole('button', { name: 'Cómo funciona' }).click();
      const how = page.getByRole('dialog', { name: 'Cómo funciona' });
      await expect(how).toContainText('El equipo solo ve un Flash si se denuncia');
      await shot(page, '4-how');
      await how.getByRole('button', { name: 'Cerrar' }).click();

      // Going out: the photo stays, with the progress and Cancel.
      const cdp = await page.context().newCDPSession(page);
      const speed = (bytes: number) =>
        cdp.send('Network.emulateNetworkConditions', {
          offline: false,
          latency: 0,
          downloadThroughput: -1,
          uploadThroughput: bytes,
        });
      await speed(1500);
      await share(page).click();
      await expect(page.getByRole('progressbar', { name: /Subiendo/ })).toBeVisible();
      await expect(share(page)).toBeDisabled();
      await expect(page.locator('dialog[open] canvas').first()).toBeVisible();
      await expect(page.getByRole('button', { name: 'Cancelar' })).toBeInViewport({ ratio: 1 });
      await shot(page, '5-uploading');
      await page.getByRole('button', { name: 'Cancelar' }).click();
      await expect(share(page)).toBeEnabled();
      await expect(share(page)).toBeFocused();
      await expect(mark(page)).toBeVisible();
      await speed(-1);

      await refuse(page, 429, { code: 'FLASH_SERVER_FULL' });
      await matchesOnly(page).click();
      await expect(alerts(page)).toContainText('Hay mucha actividad en Flash ahora mismo');
      await expect(page.getByRole('button', { name: 'Reintentar, solo matches' })).toBeInViewport({
        ratio: 1,
      });
      await expect(share(page)).toBeInViewport({ ratio: 1 });
      await shot(page, '6-refusal');
    });
  });
}

for (const [who, audience, press] of [
  ['everyone', 'DECK', share],
  ['the matches', 'MATCHES', matchesOnly],
] as const) {
  test(`one tap publishes to ${who}, with the description from the text`, async ({
    browser,
    baseURL,
  }) => {
    test.setTimeout(90_000);
    await withPhoto(browser, baseURL, { width: 390, height: 844 }, async (page) => {
      await addText(page, 'Hola Neoqlick');
      await next(page).click();
      await press(page).tap();
      await expect(page).toHaveURL(/\/es\/flash\/[0-9a-f-]{36}$/, { timeout: 60_000 });
      const sent = await posts(page);
      expect(sent).toHaveLength(1);
      expect(sent[0]).toMatchObject({
        audience,
        viewMode: 'WINDOW',
        altText: 'Hola Neoqlick',
        overlay: 'image/png',
        texts: '["Hola Neoqlick"]',
      });
      // The Flash viewer is such a layer too.
      expect(await behindTheLayer(page)).toEqual(ONLY_NIGHT);
    });
  });
}

test('View once and a description typed by hand go out, and a double tap publishes once', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(90_000);
  await withPhoto(browser, baseURL, { width: 360, height: 640 }, async (page) => {
    await next(page).click();
    await inShareOptions(page, async () => {
      await page.getByRole('switch', { name: 'Ver una vez' }).check();
      await page.getByLabel(/Describe tu Flash/).fill('Una foto de prueba');
    });
    await expect(mark(page)).toBeVisible();
    await share(page).dblclick();
    await expect(page).toHaveURL(/\/es\/flash\/[0-9a-f-]{36}$/, { timeout: 60_000 });
    const sent = await posts(page);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      audience: 'DECK',
      viewMode: 'ONCE',
      altText: 'Una foto de prueba',
    });
  });
});

test('a refusal keeps the photo, the text, the drawing, the description and View once', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(90_000);
  await withPhoto(browser, baseURL, { width: 390, height: 844 }, async (page) => {
    await page.getByRole('button', { name: 'Noir', exact: true }).click();
    await addText(page, 'Hola');
    await addStroke(page);
    await next(page).click();
    await describeFlash(page, 'Llámame');
    await inShareOptions(page, () => page.getByRole('switch', { name: 'Ver una vez' }).check());

    await refuse(page, 400, { code: 'CONTACT_SHARING' });
    await matchesOnly(page).click();
    // About the description: the sheet opens with the reason and the focus on the field.
    const field = shareOptions(page).getByLabel(/Describe tu Flash/);
    await expect(field).toBeFocused();
    await expect(field).toHaveValue('Llámame');
    await expect(alerts(page)).toContainText('Un Flash no puede incluir un teléfono');
    await expect(shareOptions(page).getByRole('switch', { name: 'Ver una vez' })).toBeChecked();
    await shot(page, '7-refused-description');
    await field.fill('Otra cosa');
    await expect(alerts(page)).toHaveCount(0);
    await shareOptions(page).getByRole('button', { name: 'Cerrar' }).click();

    // Back to the editor and forth again: all there.
    await page.getByRole('button', { name: 'Volver a editar' }).click();
    await expect(page.getByRole('button', { name: 'Texto: Hola' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Noir', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await next(page).click();
    await expect(mark(page)).toBeVisible();
    await matchesOnly(page).click();
    await expect(field).toHaveValue('Otra cosa');
    const sent = await posts(page);
    expect(sent).toHaveLength(2);
    expect(sent[1]).toMatchObject({
      audience: 'MATCHES',
      viewMode: 'ONCE',
      filter: 'NOIR',
      altText: 'Otra cosa',
      overlay: 'image/png',
      texts: '["Hola"]',
    });
  });
});

test('with the keyboard only: the order, the sheet, and Back returns to the editor', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(90_000);
  await withPhoto(browser, baseURL, { width: 1280, height: 800 }, async (page) => {
    await next(page).focus();
    await page.keyboard.press('Enter');
    // The key held on Next reaches no button: the focus is on the title.
    await expect(page.getByRole('heading', { name: 'Compartir', level: 2 })).toBeFocused();
    await page.keyboard.press('Enter');
    expect(await posts(page)).toEqual([]);
    for (const name of ['Volver a editar', 'Compartir', 'Solo matches', 'Opciones']) {
      await page.keyboard.press('Tab');
      await expect(page.getByRole('button', { name, exact: true })).toBeFocused();
    }
    await page.keyboard.press('Enter');
    await expect(shareOptions(page)).toBeVisible();
    await shareOptions(page).getByRole('switch', { name: 'Ver una vez' }).focus();
    await page.keyboard.press('Space');
    await page.keyboard.press('Escape');
    await expect(page.getByRole('button', { name: 'Opciones' })).toBeFocused();
    await expect(mark(page)).toBeVisible();
    await page.keyboard.press('Tab');
    await expect(page.getByRole('link', { name: 'las condiciones' })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(page.getByRole('button', { name: 'Cómo funciona' })).toBeFocused();
    // The browser's own Back is the editor too.
    await page.goBack();
    await expect(next(page)).toBeVisible();
  });
});

/** The names of the step in the languages with the longest texts. */
const WORDS = {
  es: { next: 'Siguiente', share: 'Compartir', matches: 'Solo matches', terms: 'las condiciones' },
  de: { next: 'Weiter', share: 'Teilen', matches: 'Nur Matches', terms: 'den Nutzungsbedingungen' },
  fr: {
    next: 'Suivant',
    share: 'Partager',
    matches: 'Matchs seulement',
    terms: 'conditions d’utilisation',
  },
} as const;

for (const size of [SCREENS[0], SCREENS[3]]) {
  for (const [locale, words] of Object.entries(WORDS)) {
    test(`${size.width}x${size.height} ${locale}: the declaration is whole on the screen with both buttons, also under a refusal`, async ({
      browser,
      baseURL,
    }) => {
      await withPhoto(
        browser,
        baseURL,
        size,
        async (page) => {
          await page.getByRole('button', { name: words.next, exact: true }).click();
          const layer = page.locator('dialog[open]');
          const both = [words.share, words.matches].map((name) =>
            layer.getByRole('button', { name, exact: true }),
          );
          const whole = async (when: string) => {
            const link = layer.getByRole('link', { name: words.terms });
            for (const part of [
              ...both,
              link,
              layer.locator('p', { has: page.getByRole('link', { name: words.terms }) }),
            ])
              await expect(part, when).toBeInViewport({ ratio: 1 });
          };
          await whole('before');
          // The longest refusal, one that carries a link, and the busy server's countdown.
          for (const [status, code] of [
            [429, 'FLASH_SERVER_FULL'],
            [409, 'TERMS_NOT_ACCEPTED'],
            [503, 'FLASH_BUSY'],
          ] as const) {
            await page.unroute('**/swipe/api/flash');
            await page.route('**/swipe/api/flash', (route) =>
              route.fulfill({
                status,
                contentType: 'application/json',
                body: JSON.stringify({ code }),
              }),
            );
            await both[1]!.click();
            await expect(alerts(page)).toBeInViewport({ ratio: 1 });
            await whole(code);
          }
          await shot(page, `8-refusal-${locale}`);
        },
        locale,
      );
    });
  }
}

test('once the photo is out, Escape does not offer to discard what may be published', async ({
  browser,
  baseURL,
}) => {
  await withPhoto(browser, baseURL, { width: 390, height: 844 }, async (page) => {
    await next(page).click();
    let answer = () => {};
    const held = new Promise<void>((resolve) => {
      answer = resolve;
    });
    await page.route('**/es/swipe/api/flash', async (route) => {
      await held;
      await route.fulfill({
        status: 429,
        contentType: 'application/json',
        body: JSON.stringify({ code: 'FLASH_SERVER_FULL' }),
      });
    });
    // An upload that Playwright holds never says its body is out: the page is told so here.
    await page.evaluate(() => {
      const send = XMLHttpRequest.prototype.send;
      XMLHttpRequest.prototype.send = function (body) {
        send.call(this, body);
        this.upload.dispatchEvent(new ProgressEvent('load'));
      };
    });
    await share(page).click();
    await expect(
      page.locator('dialog[open] output', { hasText: 'Procesando' }).first(),
    ).toBeVisible();
    const question = page.getByRole('dialog', { name: '¿Descartar este Flash?' });
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await expect(share(page)).toBeVisible();
    await expect(question).toBeHidden();
    answer();
    await expect(alerts(page)).toContainText('Hay mucha actividad en Flash ahora mismo');
    await page.keyboard.press('Escape');
    await expect(question).toBeVisible();
    expect(await posts(page)).toHaveLength(1);
  });
});

import { expect, test, type Page } from '@playwright/test';
import { describeFlash, shareOptions } from './composer-share';
import { testPng } from './images';
import {
  createNeoqlickUser,
  deleteNeoqlickUser,
  neoqlickUrl,
  runTag,
  signIn,
  chooseFile,
} from './helpers';

/*
 * The Flash composer: the camera (a fake device), the gallery, the filter, the share step, the
 * upload through our own route, the errors by code and the discard question. The browser never
 * calls the API: every request it makes goes to the Swipe host.
 */
test.use({
  launchOptions: {
    executablePath: process.env.E2E_CHROMIUM_PATH || undefined,
    args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
  },
  permissions: ['camera'],
});

async function enter(page: Page, user: { email: string; password: string }, base: string) {
  await signIn(page, user, '/es/swipe/deck');
  await page.goto('/es/create');
  await page.getByLabel(/Tengo 18 años o más/).check();
  await page.getByLabel(/Consiento que Neoqlick trate datos/).check();
  await page.getByRole('button', { name: 'Entrar' }).click();
  await expect(page.getByLabel(/Tengo 18 años o más/)).toBeHidden();
  await page.goto(`${base}/es/create`);
}

/** The composer's own alerts (not Next's route announcer, which has the same role). */
const alerts = (page: Page) => page.locator('[role=alert]:not(#__next-route-announcer__)');

async function newUser(request: Parameters<typeof createNeoqlickUser>[0]) {
  const tag = runTag();
  const user = {
    name: 'composer',
    username: `comp_${tag}`,
    nickname: `comp_${tag}`,
    email: `e2e-swipe-composer-${tag}@neoqlick.test`,
    password: `swipe-pass-${tag}-0`,
  };
  await createNeoqlickUser(request, user);
  return user;
}

test('a photo from the camera, a filter and Share: the Flash is published through our own route', async ({
  browser,
  request,
  baseURL,
}) => {
  test.setTimeout(120_000);
  const base = neoqlickUrl('swipe', baseURL);
  const user = await newUser(request);
  const context = await browser.newContext({ baseURL: base, permissions: ['camera'] });
  try {
    const page = await context.newPage();
    const posts: string[] = [];
    const hosts = new Set<string>();
    page.on('request', (one) => {
      hosts.add(new URL(one.url()).host);
      if (one.method() === 'POST' && one.url().endsWith('/api/flash')) posts.push(one.url());
    });
    await enter(page, user, base);

    const shutter = page.getByRole('button', { name: 'Hacer la foto' });
    await expect(shutter).toBeEnabled({ timeout: 15_000 });
    // Nothing is sent just for taking and editing.
    await shutter.click();
    await page.getByRole('button', { name: 'Noir', exact: true }).click();
    await page.getByRole('button', { name: 'Recortar' }).click();
    await page.getByRole('button', { name: 'Hecho' }).click();
    await page.getByRole('button', { name: 'Siguiente' }).click();
    expect(posts).toEqual([]);

    await describeFlash(page, 'Una prueba del compositor');
    await page.getByRole('button', { name: 'Compartir', exact: true }).click();
    await expect(page).toHaveURL(/\/es\/flash\/[0-9a-f-]{36}$/, { timeout: 60_000 });
    expect(posts).toHaveLength(1);
    expect(posts[0]).toBe(`${base}/es/swipe/api/flash`);
    // The browser never calls the API: its hosts are the Swipe host and the account host (sign-in).
    expect([...hosts].filter(Boolean).toSorted()).toEqual(
      [new URL(base).host, new URL(base).host.replace('swipe.', 'account.')].toSorted(),
    );

    // It is in My Flashes, and Back from there is not the composer.
    await page.goto(`${base}/es/my-flashes`);
    await expect(page.getByRole('heading', { level: 1, name: 'Mis Flashes' })).toBeVisible();
    await expect(page.getByText('Activo', { exact: true })).toBeVisible();
  } finally {
    await context.close();
    await deleteNeoqlickUser(request, user);
  }
});

test('a photo chosen before the page is ready is not lost', async ({
  browser,
  request,
  baseURL,
}) => {
  test.setTimeout(120_000);
  const base = neoqlickUrl('swipe', baseURL);
  const user = await newUser(request);
  const first = await browser.newContext({ baseURL: base });
  const context = await (async () => {
    const page = await first.newPage();
    await enter(page, user, base);
    // A new context has a cold cache: its scripts really are requested, and the route holds them.
    return browser.newContext({ baseURL: base, storageState: await first.storageState() });
  })();
  try {
    await context.addInitScript(() => {
      navigator.mediaDevices.getUserMedia = () =>
        Promise.reject(Object.assign(new Error('blocked'), { name: 'NotAllowedError' }));
    });
    const page = await context.newPage();

    // A slow phone: the page's scripts arrive late, long after the person has chosen a photo.
    let release: () => void = () => {};
    const late = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route('**/_next/static/**/*.js', async (route) => {
      await late;
      await route.continue();
    });
    await page.goto(`${base}/es/create`, { waitUntil: 'commit' });
    const input = page.locator('input[type=file]');
    await input.waitFor({ state: 'attached' });
    // The premise: React has not taken the input over, so no change event of this file is heard.
    expect(
      await input.evaluate((one) =>
        Object.keys(one).some((key) => key.startsWith('__reactProps$')),
      ),
    ).toBe(false);
    await input.setInputFiles({
      name: 'early.png',
      mimeType: 'image/png',
      buffer: testPng(4, 720, 1280),
    });
    release();

    // The page takes the photo it finds when it is ready: the editor opens.
    await expect(page.getByRole('button', { name: 'Siguiente' })).toBeVisible({ timeout: 30_000 });
  } finally {
    await first.close();
    await context.close();
    await deleteNeoqlickUser(request, user);
  }
});

test('with the camera blocked the gallery works, and each refusal is told by its code', async ({
  browser,
  request,
  baseURL,
}) => {
  test.setTimeout(120_000);
  const base = neoqlickUrl('swipe', baseURL);
  const user = await newUser(request);
  const context = await browser.newContext({ baseURL: base });
  try {
    await context.addInitScript(() => {
      navigator.mediaDevices.getUserMedia = () =>
        Promise.reject(Object.assign(new Error('blocked'), { name: 'NotAllowedError' }));
    });
    const page = await context.newPage();
    await enter(page, user, base);
    await expect(page.getByText(/La cámara está bloqueada/)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Hacer la foto' })).toBeDisabled();

    await chooseFile(page, {
      name: 'a.png',
      mimeType: 'image/png',
      buffer: testPng(3, 720, 1280),
    });
    await expect(page.getByRole('button', { name: 'Siguiente' })).toBeVisible({ timeout: 15_000 });
    await page.getByRole('button', { name: 'Siguiente' }).click();

    // Each refusal is told by its code, in the person's language, and the page sends once per press.
    let answer: { status: number; body: object; headers?: Record<string, string> } = {
      status: 503,
      body: { code: 'FLASH_BUSY', retryAfter: 3 },
      headers: { 'Retry-After': '3' },
    };
    let sent = 0;
    await page.route('**/es/swipe/api/flash', (route) => {
      sent += 1;
      return route.fulfill({
        status: answer.status,
        contentType: 'application/json',
        body: JSON.stringify(answer.body),
        headers: answer.headers,
      });
    });
    await page.getByRole('button', { name: 'Compartir', exact: true }).click();
    await expect(alerts(page)).toContainText('Flash está ocupado un momento');
    // A visible countdown, and the button is off until it ends: no automatic retry.
    await expect(page.getByRole('button', { name: /Reintenta en \d s/ })).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Reintentar' })).toBeEnabled({ timeout: 10_000 });
    expect(sent).toBe(1);

    answer = { status: 400, body: { code: 'CONTACT_SHARING' } };
    await page.getByRole('button', { name: 'Reintentar' }).click();
    await expect(alerts(page)).toContainText('Un Flash no puede incluir un teléfono');
    // The refused field is open, with the focus.
    await expect(page.getByLabel(/Describe tu Flash/)).toBeFocused();
    expect(sent).toBe(2);

    answer = { status: 400, body: { code: 'IMAGE_REFUSED' } };
    await page.getByLabel(/Describe tu Flash/).fill('otra');
    await shareOptions(page).getByRole('button', { name: 'Cerrar' }).click();
    await page.getByRole('button', { name: 'Compartir', exact: true }).click();
    await expect(alerts(page)).toContainText('Esta imagen se retiró de Swipe');
    for (const name of ['Compartir', 'Solo matches'])
      await expect(page.getByRole('button', { name, exact: true })).toBeDisabled();
  } finally {
    await context.close();
    await deleteNeoqlickUser(request, user);
  }
});

test('closing with a photo asks first, and Escape keeps editing', async ({
  browser,
  request,
  baseURL,
}) => {
  test.setTimeout(120_000);
  const base = neoqlickUrl('swipe', baseURL);
  const user = await newUser(request);
  const context = await browser.newContext({ baseURL: base, permissions: ['camera'] });
  try {
    const page = await context.newPage();
    await enter(page, user, base);
    await chooseFile(page, {
      name: 'a.png',
      mimeType: 'image/png',
      buffer: testPng(4, 720, 1280),
    });
    // The photo is read before the editor shows: Close pressed earlier finds nothing to discard
    // and leaves without asking.
    await expect(page.getByRole('button', { name: 'Siguiente' })).toBeVisible({ timeout: 15_000 });
    await page.getByRole('button', { name: 'Cerrar' }).click();
    const dialog = page.getByRole('dialog', { name: '¿Descartar este Flash?' });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Seguir editando' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(page.getByRole('button', { name: 'Siguiente' })).toBeVisible();

    await page.getByRole('button', { name: 'Cerrar' }).click();
    await dialog.getByRole('button', { name: 'Descartar' }).click();
    await expect(page).toHaveURL(`${base}/es/deck`, { timeout: 15_000 });
  } finally {
    await context.close();
    await deleteNeoqlickUser(request, user);
  }
});

test('a sideways swipe on the photo and the arrow keys change the filter and say its name', async ({
  browser,
  request,
  baseURL,
}) => {
  test.setTimeout(120_000);
  const base = neoqlickUrl('swipe', baseURL);
  const user = await newUser(request);
  const context = await browser.newContext({ baseURL: base, permissions: ['camera'] });
  try {
    const page = await context.newPage();
    await enter(page, user, base);
    await chooseFile(page, {
      name: 'a.png',
      mimeType: 'image/png',
      buffer: testPng(6, 720, 1280),
    });
    const pressed = (name: string) =>
      expect(page.getByRole('button', { name, exact: true })).toHaveAttribute(
        'aria-pressed',
        'true',
      );
    const said = page.locator('dialog[open] output[aria-live=polite]');
    await pressed('Ninguno');

    // The arrow keys, with the photo's slider in focus.
    const slider = page.getByRole('slider', { name: /Vista previa de la foto/ });
    await slider.focus();
    await page.keyboard.press('ArrowRight');
    await pressed('Cálido');
    await expect(said).toHaveText('Filtro: Cálido');
    await page.keyboard.press('ArrowLeft');
    await pressed('Ninguno');
    await page.keyboard.press('ArrowLeft');
    await pressed('Ninguno');

    // A swipe to the left goes to the next filter, to the right to the one before.
    const box = (await slider.locator('..').boundingBox())!;
    const y = box.y + box.height / 2;
    const stroke = async (from: number, to: number) => {
      await page.mouse.move(box.x + from, y);
      await page.mouse.down();
      await page.mouse.move(box.x + (from + to) / 2, y + 4, { steps: 3 });
      await page.mouse.move(box.x + to, y + 6, { steps: 3 });
      await page.mouse.up();
    };
    await stroke(box.width * 0.8, box.width * 0.2);
    await pressed('Cálido');
    await expect(said).toHaveText('Filtro: Cálido');
    await stroke(box.width * 0.2, box.width * 0.8);
    await pressed('Ninguno');

    // A tap, and a mostly vertical stroke, change nothing.
    await page.mouse.click(box.x + box.width / 2, y);
    await page.mouse.move(box.x + box.width / 2, box.y + 40);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 - 70, box.y + box.height - 40, { steps: 5 });
    await page.mouse.up();
    await pressed('Ninguno');
  } finally {
    await context.close();
    await deleteNeoqlickUser(request, user);
  }
});

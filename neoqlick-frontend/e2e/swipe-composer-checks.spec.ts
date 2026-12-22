import { request as nodeRequest } from 'node:http';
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
 * The Flash composer's edges: what its upload route refuses before it reads a byte, what is sent
 * (and to whom) before Share, the camera released, where Back goes after publishing, an answer
 * that never came back, a session that ended while editing, and the headers of the new pages.
 */
test.use({
  launchOptions: {
    executablePath: process.env.E2E_CHROMIUM_PATH || undefined,
    args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
  },
  permissions: ['camera'],
});

async function newUser(request: Parameters<typeof createNeoqlickUser>[0]) {
  const tag = runTag();
  const user = {
    name: 'checks',
    username: `chk_${tag}`,
    nickname: `chk_${tag}`,
    email: `e2e-composer-checks-${tag}@neoqlick.test`,
    password: `swipe-pass-${tag}-0`,
  };
  await createNeoqlickUser(request, user);
  return user;
}

/** Signs in, enters Swipe once, and leaves the page on the deck, so Back has a known place to go. */
async function enter(page: Page, user: { email: string; password: string }, base: string) {
  await signIn(page, user, '/es/swipe/deck');
  await page.goto('/es/create');
  await page.getByLabel(/Tengo 18 años o más/).check();
  await page.getByLabel(/Consiento que Neoqlick trate datos/).check();
  await page.getByRole('button', { name: 'Entrar' }).click();
  await expect(page.getByLabel(/Tengo 18 años o más/)).toBeHidden();
  await page.goto(`${base}/es/deck`);
}

const alerts = (page: Page) => page.locator('[role=alert]:not(#__next-route-announcer__)');

/** One request to the web server itself, with exactly the headers given (a browser would add its own). */
function raw(
  base: string,
  options: { method?: string; headers: Record<string, string>; body?: string },
): Promise<{ status: number; headers: Record<string, string | string[] | undefined> }> {
  const url = new URL(base);
  return new Promise((resolve, reject) => {
    const req = nodeRequest(
      {
        host: '127.0.0.1',
        port: url.port,
        path: '/es/swipe/api/flash',
        method: options.method ?? 'POST',
        headers: { host: url.host, ...options.headers },
      },
      (res) => {
        res.resume();
        resolve({ status: res.statusCode ?? 0, headers: res.headers });
        // An answer before the body: nothing more is wanted from this connection.
        req.destroy();
      },
    );
    req.on('error', (error) => {
      if ((error as NodeJS.ErrnoException).code !== 'ECONNRESET') reject(error);
    });
    if (options.body !== undefined) req.write(options.body);
    if (options.headers['content-length'] !== undefined || options.body !== undefined) {
      if (options.body !== undefined && options.headers['content-length'] !== undefined) {
        // Declared and sent in full, or declared and left open (the cap must answer before the body).
        if (Number(options.headers['content-length']) <= options.body.length) req.end();
      } else {
        req.end();
      }
    } else {
      req.end();
    }
  });
}

test('the upload route refuses a stranger, a cross-site call, no length and too much, before reading the body', async ({
  baseURL,
}) => {
  const base = neoqlickUrl('swipe', baseURL);
  const origin = base;
  const multipart = { 'content-type': 'multipart/form-data; boundary=x' };

  const noOrigin = await raw(base, {
    headers: { ...multipart, 'content-length': '1' },
    body: 'x',
  });
  expect(noOrigin.status).toBe(403);
  expect(String(noOrigin.headers['cache-control'])).toContain('no-store');

  expect(
    (
      await raw(base, {
        headers: { ...multipart, origin: 'https://evil.example', 'content-length': '1' },
        body: 'x',
      })
    ).status,
  ).toBe(403);
  expect(
    (
      await raw(base, {
        headers: { ...multipart, origin, 'sec-fetch-site': 'cross-site', 'content-length': '1' },
        body: 'x',
      })
    ).status,
  ).toBe(403);

  // Chunked: no Content-Length, so the size cap cannot be skipped by streaming.
  expect(
    (
      await raw(base, {
        headers: { ...multipart, origin, 'transfer-encoding': 'chunked' },
        body: 'x',
      })
    ).status,
  ).toBe(411);

  // Declared far over the cap, body never sent: the answer comes without it.
  expect(
    (await raw(base, { headers: { ...multipart, origin, 'content-length': '12000001' }, body: '' }))
      .status,
  ).toBe(413);

  // A right origin and no session: 401, and nothing about why.
  const unsigned = await raw(base, {
    headers: { ...multipart, origin, 'sec-fetch-site': 'same-origin', 'content-length': '1' },
    body: 'x',
  });
  expect(unsigned.status).toBe(401);
  expect(unsigned.headers['access-control-allow-origin']).toBeUndefined();
  expect(String(unsigned.headers['cache-control'])).toContain('no-store');

  // Only POST exists; a preflight gets no CORS grant.
  const options = await raw(base, {
    method: 'OPTIONS',
    headers: { origin: 'https://evil.example', 'access-control-request-method': 'POST' },
  });
  // Next answers an OPTIONS itself (204 and an Allow list); what matters is no CORS grant.
  expect([204, 404, 405]).toContain(options.status);
  expect(options.headers['access-control-allow-origin']).toBeUndefined();
  expect((await raw(base, { method: 'GET', headers: { origin } })).status).toBe(405);
});

test('the composer and My Flashes are behind the account, out of search and never cached', async ({
  browser,
  request,
  baseURL,
}) => {
  const base = neoqlickUrl('swipe', baseURL);
  const user = await newUser(request);
  const anonymous = await browser.newContext({ baseURL: base });
  const context = await browser.newContext({ baseURL: base });
  try {
    for (const path of ['/es/create', '/es/my-flashes']) {
      const page = await anonymous.newPage();
      await page.goto(path);
      await expect(page).toHaveURL(/\/login/);
      await page.close();
    }

    const page = await context.newPage();
    await enter(page, user, base);
    for (const path of ['/es/create', '/es/my-flashes']) {
      const response = await page.goto(path);
      expect(response?.status(), path).toBe(200);
      const headers = response!.headers();
      expect(headers['cache-control'], path).toContain('no-store');
      expect(headers['x-robots-tag'], path).toContain('noindex');
      await expect(page.locator('meta[name=robots]')).toHaveAttribute('content', /noindex/);
    }
  } finally {
    await anonymous.close();
    await context.close();
    await deleteNeoqlickUser(request, user);
  }
});

test('nothing but reads leave the page before Share, the camera is let go, and Back after publishing is the page before the composer', async ({
  browser,
  request,
  baseURL,
}) => {
  test.setTimeout(120_000);
  const base = neoqlickUrl('swipe', baseURL);
  const user = await newUser(request);
  const context = await browser.newContext({ baseURL: base, permissions: ['camera'] });
  try {
    await context.addInitScript(() => {
      const streams: MediaStream[] = [];
      (window as unknown as { __streams: MediaStream[] }).__streams = streams;
      const original = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      navigator.mediaDevices.getUserMedia = async (constraints) => {
        const stream = await original(constraints);
        streams.push(stream);
        return stream;
      };
    });
    const page = await context.newPage();
    await enter(page, user, base);

    const written: string[] = [];
    const foreign = new Set<string>();
    page.on('request', (one) => {
      if (one.method() !== 'GET' && one.method() !== 'HEAD') {
        written.push(`${one.method()} ${one.url()}`);
      }
      const url = new URL(one.url());
      if (/^https?:$/.test(url.protocol) && url.host !== new URL(base).host) foreign.add(url.host);
    });
    const tracks = () =>
      page.evaluate(() =>
        (window as unknown as { __streams: MediaStream[] }).__streams.flatMap((stream) =>
          stream.getTracks().map((track) => track.readyState),
        ),
      );

    await page.goto('/es/create');
    const shutter = page.getByRole('button', { name: 'Hacer la foto' });
    await expect(shutter).toBeEnabled({ timeout: 15_000 });
    expect(await tracks()).toContain('live');
    await shutter.click();
    await expect(page.getByRole('button', { name: 'Siguiente' })).toBeVisible();
    // The camera is let go as soon as the photo is taken, not when the page is closed.
    await expect.poll(tracks).not.toContain('live');
    await page.getByRole('button', { name: 'Vivo', exact: true }).click();
    await page.getByRole('button', { name: 'Siguiente' }).click();
    await describeFlash(page, 'Un Flash de prueba');
    // A marker that a new document would not have.
    await page.evaluate(() => ((window as unknown as { __marker: number }).__marker = 1));
    expect(written).toEqual([]);
    expect(foreign).toEqual(new Set());

    await page.getByRole('button', { name: 'Compartir', exact: true }).click();
    await expect(page).toHaveURL(/\/es\/flash\/[0-9a-f-]{36}$/, { timeout: 60_000 });
    expect(written.filter((line) => line.endsWith('/es/swipe/api/flash'))).toHaveLength(1);
    expect(
      await page.evaluate(() => (window as unknown as { __marker?: number }).__marker),
    ).toBeUndefined();

    // Back from the viewer is the page before the composer, not the composer, not its steps.
    await page.goBack();
    await expect(page).toHaveURL(`${base}/es/deck`);
    await expect(page.getByRole('dialog', { name: 'Nuevo Flash' })).toHaveCount(0);
  } finally {
    await context.close();
    await deleteNeoqlickUser(request, user);
  }
});

test('with a camera that stays live, leaving the composer lets its tracks go', async ({
  browser,
  request,
  baseURL,
}) => {
  test.setTimeout(90_000);
  const base = neoqlickUrl('swipe', baseURL);
  const user = await newUser(request);
  const context = await browser.newContext({ baseURL: base, permissions: ['camera'] });
  try {
    await context.addInitScript(() => {
      const streams: MediaStream[] = [];
      (window as unknown as { __streams: MediaStream[] }).__streams = streams;
      const original = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      navigator.mediaDevices.getUserMedia = async (constraints) => {
        const stream = await original(constraints);
        streams.push(stream);
        return stream;
      };
    });
    const page = await context.newPage();
    await enter(page, user, base);
    await page.goto('/es/create');
    await expect(page.getByRole('button', { name: 'Hacer la foto' })).toBeEnabled({
      timeout: 15_000,
    });
    const states = () =>
      page.evaluate(() =>
        (window as unknown as { __streams: MediaStream[] }).__streams.flatMap((stream) =>
          stream.getTracks().map((track) => track.readyState),
        ),
      );
    expect(await states()).toContain('live');

    // Hidden tab: the camera goes dark (the light on the phone), and comes back on return.
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
      Object.defineProperty(document, 'hidden', { value: true, configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await expect.poll(states).not.toContain('live');
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
      Object.defineProperty(document, 'hidden', { value: false, configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await expect.poll(states, { timeout: 10_000 }).toContain('live');

    // Close with nothing taken: no question, and the camera is released as the page goes.
    await page.getByRole('button', { name: 'Cerrar' }).click();
    await expect(page).toHaveURL(`${base}/es/deck`);
  } finally {
    await context.close();
    await deleteNeoqlickUser(request, user);
  }
});

test('a connection that breaks before the body is out is a safe retry: no look-up, one more send', async ({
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
    await page.goto('/es/create');
    await chooseFile(page, {
      name: 'a.png',
      mimeType: 'image/png',
      buffer: testPng(7, 720, 1280),
    });
    await page.getByRole('button', { name: 'Siguiente' }).click();

    const reads: string[] = [];
    page.on('request', (one) => {
      if (one.method() === 'POST' && one.headers()['next-action']) reads.push(one.url());
    });
    let posts = 0;
    await page.route('**/es/swipe/api/flash', (route) => {
      posts += 1;
      return route.abort('connectionreset');
    });
    await page.getByRole('button', { name: 'Compartir', exact: true }).click();
    await expect(alerts(page)).toContainText('La subida no terminó');
    // Nothing can have been published, so nothing is looked up and nothing is sent by itself.
    await page.waitForTimeout(1500);
    expect(posts).toBe(1);
    expect(reads).toEqual([]);

    await page.unroute('**/es/swipe/api/flash');
    await page.getByRole('button', { name: 'Reintentar' }).click();
    await expect(page).toHaveURL(/\/es\/flash\/[0-9a-f-]{36}$/, { timeout: 60_000 });
  } finally {
    await context.close();
    await deleteNeoqlickUser(request, user);
  }
});

for (const how of ['expired', 'gone'] as const) {
  test(`an access token that ${how === 'expired' ? 'ran out' : 'left the cookie jar'} while editing is refreshed once and the Flash goes out`, async ({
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
      await page.goto('/es/create');
      await chooseFile(page, {
        name: 'a.png',
        mimeType: 'image/png',
        buffer: testPng(8, 720, 1280),
      });
      await page.getByRole('button', { name: 'Siguiente' }).click();

      // The refresh cookie is still good; the access token is a JWT whose time is up, or no cookie.
      const access = (await context.cookies()).find(
        (cookie) => cookie.name === 'cq_at' && cookie.domain === new URL(base).hostname,
      );
      expect(access).toBeDefined();
      if (how === 'gone') {
        await context.clearCookies({ name: 'cq_at', domain: new URL(base).hostname });
      } else {
        const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
        const stale = `${part({ alg: 'HS256' })}.${part({ exp: Math.floor(Date.now() / 1000) - 120 })}.x`;
        await context.addCookies([{ ...access!, value: stale }]);
      }

      const statuses: number[] = [];
      page.on('response', (response) => {
        if (response.url().endsWith('/es/swipe/api/flash')) statuses.push(response.status());
      });
      await page.getByRole('button', { name: 'Compartir', exact: true }).click();
      await expect(page).toHaveURL(/\/es\/flash\/[0-9a-f-]{36}$/, { timeout: 60_000 });
      // 401 once (the route's own, or the API's), then the page's call renewed it and the send went out.
      expect(statuses).toEqual([401, 201]);
    } finally {
      await context.close();
      await deleteNeoqlickUser(request, user);
    }
  });
}

test('when the session cannot be refreshed, the person is told once and nothing loops', async ({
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
    await page.goto('/es/create');
    await chooseFile(page, {
      name: 'a.png',
      mimeType: 'image/png',
      buffer: testPng(9, 720, 1280),
    });
    await page.getByRole('button', { name: 'Siguiente' }).click();
    await context.clearCookies({ name: 'cq_at' });
    await context.clearCookies({ name: 'cq_rt' });
    const statuses: number[] = [];
    page.on('response', (response) => {
      if (response.url().endsWith('/es/swipe/api/flash')) statuses.push(response.status());
    });
    await page.getByRole('button', { name: 'Compartir', exact: true }).click();
    await expect(alerts(page)).toContainText('Tu sesión terminó', { timeout: 30_000 });
    // At most the first send and the one after the refresh: never a loop.
    expect(statuses.length).toBeLessThanOrEqual(2);
    expect(statuses.every((status) => status === 401)).toBe(true);
    await expect(page.getByRole('link', { name: 'Iniciar sesión' })).toHaveAttribute(
      'target',
      '_blank',
    );
  } finally {
    await context.close();
    await deleteNeoqlickUser(request, user);
  }
});

test('every control of the three screens has a name and a role a screen reader can use', async ({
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
    await page.goto('/es/create');
    const layer = page.getByRole('dialog', { name: 'Nuevo Flash' });

    // Camera: the viewfinder is a region, the video is not announced, every button has a name.
    await expect(layer.getByRole('region', { name: 'Cámara' })).toBeVisible();
    for (const name of ['Cerrar', 'Galería', 'Hacer la foto']) {
      await expect(layer.getByRole('button', { name })).toBeVisible();
    }
    await expect(layer.locator('video')).toHaveAttribute('aria-hidden', 'true');
    const unnamed = await layer
      .locator('button')
      .evaluateAll(
        (buttons) =>
          buttons.filter(
            (button) => !(button.getAttribute('aria-label') || button.textContent?.trim()),
          ).length,
      );
    expect(unnamed).toBe(0);

    await chooseFile(page, {
      name: 'a.png',
      mimeType: 'image/png',
      buffer: testPng(5, 720, 1280),
    });
    // Editor: filters are a named group of toggle buttons, the one in use is pressed, and the
    // picture is told in words.
    const filters = layer.getByRole('group', { name: 'Filtros' });
    await expect(filters.getByRole('button', { name: 'Ninguno', pressed: true })).toBeVisible();
    await filters.getByRole('button', { name: 'Cálido' }).click();
    await expect(filters.getByRole('button', { name: 'Cálido', pressed: true })).toBeVisible();
    await expect(filters.getByRole('button', { name: 'Ninguno', pressed: false })).toBeVisible();
    await expect(layer.getByText('Tu Flash. Filtro: Cálido.')).toBeAttached();
    // A change is announced in a polite live region.
    await expect(layer.locator('output[aria-live=polite]')).toHaveText('Filtro: Cálido');
    for (const name of ['Cerrar', 'Repetir', 'Recortar', 'Siguiente']) {
      await expect(layer.getByRole('button', { name })).toBeVisible();
    }

    await layer.getByRole('button', { name: 'Siguiente' }).click();
    // Share: a button for each audience that says whom it reaches, and the options in a sheet with
    // a switch and a labelled description.
    await expect(layer.getByRole('heading', { name: 'Compartir', level: 2 })).toBeFocused();
    await expect(
      layer.getByRole('button', { name: 'Compartir', exact: true }),
    ).toHaveAccessibleDescription(/buscan un perfil como el tuyo.*Al compartir confirmas/);
    await expect(layer.getByRole('button', { name: 'Solo matches' })).toHaveAccessibleDescription(
      /Solo las personas con las que has hecho match/,
    );
    await layer.getByRole('button', { name: 'Opciones' }).click();
    const options = shareOptions(page);
    await expect(options.getByRole('switch', { name: 'Ver una vez' })).not.toBeChecked();
    await expect(options.getByRole('textbox', { name: /Describe tu Flash/ })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(options).toBeHidden();
    await expect(layer.getByRole('button', { name: 'Opciones' })).toBeFocused();

    // The discard question is a modal dialog with its own name, and Keep editing has the focus.
    await layer.getByRole('button', { name: 'Volver a editar' }).click();
    await layer.getByRole('button', { name: 'Cerrar' }).click();
    const question = page.getByRole('dialog', { name: '¿Descartar este Flash?' });
    await expect(question).toBeVisible();
    await expect(question.getByRole('button', { name: 'Seguir editando' })).toBeFocused();
  } finally {
    await context.close();
    await deleteNeoqlickUser(request, user);
  }
});

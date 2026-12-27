import NodeWebSocket from 'ws';
import {
  expect,
  test,
  type APIRequestContext,
  type Browser,
  type BrowserContext,
  type Page,
} from '@playwright/test';
import {
  API_URL,
  createNeoqlickUser,
  deleteNeoqlickUser,
  neoqlickUrl,
  runTag,
} from '../e2e/helpers';
import {
  bridgeLiveSocket,
  clientAddress,
  closeBridges,
  connectedPeers,
  framesDecoded,
  installProbe,
  onboardSwipe,
  signInWithToken,
  waitForFrames,
  type SocketBridge,
} from './rt';

/*
 * Swipe Live with a fake camera and a real LiveKit: the host sends one stream to the media server
 * whatever the number of viewers, and nobody is connected to anybody else.
 */
/** The media server's doors (.github/scripts/start-livekit.sh): UDP, and TCP where UDP is blocked. */
const MEDIA_PORTS = [7896, 7895];

test.use({
  launchOptions: {
    executablePath: process.env.E2E_CHROMIUM_PATH || undefined,
    args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
  },
});

const open: BrowserContext[] = [];

async function leave() {
  await Promise.all(open.splice(0).map((context) => context.close()));
  closeBridges();
}

type Account = { name: string; username: string; email: string; password: string; token: string };

async function accounts(request: APIRequestContext, names: string[]): Promise<Account[]> {
  const tag = runTag();
  const list: Account[] = [];
  for (const name of names) {
    const user = {
      name,
      username: `${name}_${tag}`,
      email: `e2e-rt-${name}-${tag}@neoqlick.test`,
      password: `rt-pass-${tag}-0`,
    };
    const token = await createNeoqlickUser(request, user);
    await onboardSwipe(request, token);
    list.push({ ...user, token });
  }
  return list;
}

const auth = (account: Account) => ({ Authorization: `Bearer ${account.token}` });

/** A signed-in browser of Swipe's host with the probe installed. */
async function swipePage(
  browser: Browser,
  base: string,
  account: Account,
): Promise<{ page: Page; chat: SocketBridge }> {
  const context = await browser.newContext({
    baseURL: base,
    permissions: ['camera', 'microphone'],
  });
  open.push(context);
  await installProbe(context);
  const chat = await bridgeLiveSocket(context, API_URL, base);
  await signInWithToken(context, base, account.token);
  return { page: await context.newPage(), chat };
}

/** The host goes live from the studio, in the browser; returns the Live's id. */
async function goLive(page: Page, request: APIRequestContext, host: Account): Promise<string> {
  await page.goto('/es/live/go');
  await page.getByLabel('Título (opcional)').fill('Directo de pruebas');
  await page.getByRole('button', { name: 'Empezar directo' }).click();
  await expect(page.getByRole('button', { name: 'Finalizar directo' })).toBeVisible({
    timeout: 30_000,
  });
  const list = await request.get(`${API_URL}/swipe/live`, { headers: auth(host) });
  expect(list.ok()).toBeTruthy();
  const { items } = (await list.json()) as { items: { id: string; mine: boolean }[] };
  const mine = items.find((item) => item.mine);
  expect(mine).toBeTruthy();
  return mine!.id;
}

/** The page's media goes to the media server and nowhere else, in one connection. */
async function onlyTheServer(page: Page) {
  const connected = (await connectedPeers(page)).filter((peer) => peer.state === 'connected');
  expect(connected).toHaveLength(1);
  expect(MEDIA_PORTS).toContain(connected[0]!.remotePort);
}

test('a host and two viewers through the media server, and the video outlives the chat', async ({
  browser,
  request,
  baseURL,
}) => {
  const base = neoqlickUrl('swipe', baseURL);
  const [host, one, two] = await accounts(request, ['rth', 'rtv1', 'rtv2']);
  try {
    const live = await swipePage(browser, base, host!);
    const id = await goLive(live.page, request, host!);

    const viewers = [];
    for (const account of [one!, two!]) {
      const viewer = await swipePage(browser, base, account);
      await viewer.page.goto(`/es/live/${id}`);
      viewers.push(viewer);
    }
    for (const { page } of viewers) {
      await waitForFrames(page, 0);
      await onlyTheServer(page);
    }
    // One upload for everybody.
    await onlyTheServer(live.page);

    // The API's socket dies, as in a deploy or a lost network: the chat comes back by itself and
    // the picture never stops, on both sides.
    const [watching] = viewers;
    for (const { chat } of [live, watching!]) {
      expect(chat.received('ready')).toBe(1);
      chat.drop();
    }
    await waitForFrames(watching!.page, (await framesDecoded(watching!.page)) + 10);
    for (const { page, chat } of [live, watching!]) {
      await expect.poll(() => chat.received('ready'), { timeout: 30_000 }).toBe(2);
      await onlyTheServer(page);
    }
    await waitForFrames(watching!.page, (await framesDecoded(watching!.page)) + 10);
  } finally {
    await leave();
    for (const user of [host!, one!, two!]) await deleteNeoqlickUser(request, user);
  }
});

/** Whether the picture moves: video frames that arrive in a second and a half. */
async function moves(page: Page): Promise<boolean> {
  const before = await framesDecoded(page);
  await page.waitForTimeout(1_500);
  return (await framesDecoded(page)) > before;
}

test('a camera turned off is off for the viewers, also after a flip, and a removed viewer stays out', async ({
  browser,
  request,
  baseURL,
}) => {
  const base = neoqlickUrl('swipe', baseURL);
  const [host, viewer] = await accounts(request, ['rth', 'rtv']);
  try {
    const { page: hostPage } = await swipePage(browser, base, host!);
    const id = await goLive(hostPage, request, host!);
    const { page } = await swipePage(browser, base, viewer!);
    await page.goto(`/es/live/${id}`);
    await waitForFrames(page, 0);

    const camera = hostPage.getByRole('button', { name: 'Apagar cámara' });
    await camera.click();
    await expect.poll(() => moves(page), { timeout: 15_000 }).toBe(false);
    await hostPage.getByRole('button', { name: 'Cambiar cámara' }).click();
    await expect(hostPage.getByRole('button', { name: 'Cambiar cámara' })).toBeEnabled();
    expect(await moves(page)).toBe(false);
    await expect(camera).toHaveAttribute('aria-pressed', 'true');
    await camera.click();
    await expect.poll(() => moves(page), { timeout: 15_000 }).toBe(true);

    await hostPage.getByRole('button', { name: 'Espectadores (1)' }).click();
    await hostPage.getByRole('button', { name: /^Opciones de / }).click();
    await hostPage.getByRole('button', { name: /^Expulsar a / }).click();
    const out = page.getByRole('heading', { name: 'Te han expulsado de este directo.' });
    await expect(out).toBeVisible();
    await page.goto(`/es/live/${id}`);
    await expect(out).toBeVisible();
    const again = await request.post(`${API_URL}/swipe/live/${id}/ticket`, {
      headers: auth(viewer!),
    });
    expect(again.status()).toBe(403);
  } finally {
    await leave();
    for (const user of [host!, viewer!]) await deleteNeoqlickUser(request, user);
  }
});

test('hearts, the pin and comments off reach a viewer, and a page that reconnects gets the room back from ready', async ({
  browser,
  request,
  baseURL,
}) => {
  test.setTimeout(120_000);
  const base = neoqlickUrl('swipe', baseURL);
  const [host, viewer] = await accounts(request, ['rth', 'rtv']);
  const hearts = (page: Page) => page.locator('[data-live-hearts] span');
  const pinned = (page: Page) => page.locator('[data-live-pin]');
  const box = (page: Page) => page.getByLabel('Escribe un comentario…');
  const toggle = (page: Page) => page.getByRole('button', { name: 'Desactivar comentarios' });
  try {
    const { page: hostPage } = await swipePage(browser, base, host!);
    const id = await goLive(hostPage, request, host!);
    const { page, chat } = await swipePage(browser, base, viewer!);
    await page.goto(`/es/live/${id}`);
    await waitForFrames(page, 0);
    await expect.poll(() => chat.received('ready'), { timeout: 30_000 }).toBe(1);

    // Everybody in the room sees who joins, once.
    const joined = hostPage.getByText(`${viewer!.username} se ha unido`);
    await expect(joined).toHaveCount(1);

    // A tap on the picture is a heart for the host, who has none of their own to send.
    await page.locator('[data-live-frame]').click({ position: { x: 100, y: 100 } });
    await expect(hearts(page)).toHaveCount(1);
    await expect(hearts(hostPage).first()).toBeVisible();

    // The host pins the viewer's comment, and turns comments off.
    await box(page).fill('Fija esto');
    await page.getByRole('button', { name: 'Enviar', exact: true }).click();
    await hostPage.getByRole('button', { name: /Fija esto/ }).click();
    await hostPage.getByRole('button', { name: 'Fijar', exact: true }).click();
    await expect(pinned(page)).toContainText('Fija esto');
    await toggle(hostPage).click();
    await expect(page.getByText('Los comentarios están desactivados')).toBeVisible();
    await expect(box(page)).toHaveCount(0);

    // The viewer's chat drops. The host unpins and turns comments on meanwhile: whether the page
    // hears it live or from the new ready, it ends up with the room as it is.
    chat.drop();
    await pinned(hostPage).getByRole('button', { name: 'Dejar de fijar' }).click();
    await toggle(hostPage).click();
    await expect.poll(() => chat.received('ready'), { timeout: 30_000 }).toBe(2);
    await expect(pinned(page)).toHaveCount(0);
    await expect(box(page)).toBeVisible();
    // A reconnection is not a new join, and the line is not drawn twice.
    await expect(joined).toHaveCount(1);
  } finally {
    await leave();
    for (const user of [host!, viewer!]) await deleteNeoqlickUser(request, user);
  }
});

test('a Live has no limit of viewers: the ninth, and the ones after, watch', async ({
  browser,
  request,
  baseURL,
}) => {
  test.setTimeout(180_000);
  const base = neoqlickUrl('swipe', baseURL);
  const [host, last, ...others] = await accounts(request, [
    'rth',
    'rtlast',
    ...Array.from({ length: 11 }, (_, index) => `rtw${index}`),
  ]);
  const sockets: NodeWebSocket[] = [];
  try {
    const { page: hostPage } = await swipePage(browser, base, host!);
    const id = await goLive(hostPage, request, host!);

    // Eleven people whose place counts without a browser each: twelve would only test the runner's
    // CPU. They share one address, as people behind the same mobile network do.
    const address = clientAddress();
    for (const viewer of others) {
      const ticket = await request.post(`${API_URL}/swipe/live/${id}/ticket`, {
        headers: auth(viewer),
      });
      expect(ticket.ok()).toBeTruthy();
      const { ticket: value } = (await ticket.json()) as { ticket: string };
      const socket = new NodeWebSocket(
        API_URL.replace(/^http/, 'ws').replace(/\/v1\/?$/, '/v1/swipe/ws'),
        {
          headers: {
            Origin: new URL(base).origin,
            'X-Real-IP': address,
            'X-Forwarded-For': address,
          },
        },
      );
      sockets.push(socket);
      const ready = new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('no ready from the Live socket')), 20_000);
        // The Live is recorded, as every one is unless its host says no: an older page would be told to reload.
        socket.on('open', () => socket.send(JSON.stringify({ type: 'auth', ticket: value, v: 5 })));
        socket.on('error', (error) => {
          clearTimeout(timer);
          reject(error);
        });
        socket.on('message', (data) => {
          const message = JSON.parse(data.toString()) as { type: string; code?: string };
          if (message.type === 'ready') {
            clearTimeout(timer);
            resolve();
          } else if (message.type === 'error') {
            clearTimeout(timer);
            reject(new Error(`Live socket refused: ${message.code}`));
          }
        });
      });
      await ready;
    }

    // The twelfth, in a real browser, watches like the first.
    const { page } = await swipePage(browser, base, last!);
    await page.goto(`/es/live/${id}`);
    await waitForFrames(page, 0);
    await expect(hostPage.getByRole('button', { name: 'Espectadores (12)' })).toBeVisible({
      timeout: 30_000,
    });
    await onlyTheServer(hostPage);
  } finally {
    for (const socket of sockets) socket.terminate();
    await leave();
    for (const user of [host!, last!, ...others]) await deleteNeoqlickUser(request, user);
  }
});

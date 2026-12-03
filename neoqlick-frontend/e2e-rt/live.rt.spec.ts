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
  installProbe,
  onboardSwipe,
  signInWithToken,
  waitForFrames,
} from './rt';

/*
 * Swipe Live today (a mesh: the host sends one peer connection per viewer), with a fake camera and
 * a real coturn. Live is relay-only already, so nothing is forced in the page: the selected
 * candidate of every connection must be a relay on its own.
 */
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
async function swipePage(browser: Browser, base: string, account: Account): Promise<Page> {
  const context = await browser.newContext({
    baseURL: base,
    permissions: ['camera', 'microphone'],
  });
  open.push(context);
  await installProbe(context, { forceRelay: false });
  await bridgeLiveSocket(context, API_URL, base);
  await signInWithToken(context, base, account.token);
  return context.newPage();
}

/** The host goes live from the studio, in the browser; returns the Live's id. */
async function goLive(page: Page, request: APIRequestContext, host: Account): Promise<string> {
  await page.goto('/es/live/go');
  await page.getByLabel('Título del directo').fill('Directo de pruebas');
  await page.getByLabel(/Soy mayor de 18 años, quien aparece consiente/).check();
  await page.getByLabel(/Entiendo que los espectadores podrían capturar/).check();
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

test('a host and two viewers connect through coturn and every viewer decodes video', async ({
  browser,
  request,
  baseURL,
}) => {
  const base = neoqlickUrl('swipe', baseURL);
  const [host, one, two] = await accounts(request, ['rth', 'rtv1', 'rtv2']);
  try {
    const hostPage = await swipePage(browser, base, host!);
    const id = await goLive(hostPage, request, host!);

    const viewers: Page[] = [];
    for (const viewer of [one!, two!]) {
      const page = await swipePage(browser, base, viewer);
      await page.goto(`/es/live/${id}`);
      viewers.push(page);
    }

    for (const page of viewers) {
      const [peer] = await connectedPeers(page);
      expect(peer?.state).toBe('connected');
      expect(peer?.localType).toBe('relay');
      expect(peer?.remoteType).toBe('relay');
      expect(peer?.requestedPolicy).toBe('relay');
      await waitForFrames(page, 0);
    }
    // The host has one connection per viewer, all of them relayed.
    const sending = await connectedPeers(hostPage, 2);
    expect(sending.filter((peer) => peer.state === 'connected')).toHaveLength(2);
    for (const peer of sending) {
      expect(peer.localType).toBe('relay');
      expect(peer.remoteType).toBe('relay');
      expect(peer.requestedPolicy).toBe('relay');
    }
  } finally {
    await leave();
    for (const user of [host!, one!, two!]) await deleteNeoqlickUser(request, user);
  }
});

test('a ninth viewer is refused: a Live holds eight', async ({ browser, request, baseURL }) => {
  test.setTimeout(180_000);
  const base = neoqlickUrl('swipe', baseURL);
  const [host, ...viewers] = await accounts(request, [
    'rth',
    ...Array.from({ length: 9 }, (_, index) => `rtw${index}`),
  ]);
  const sockets: NodeWebSocket[] = [];
  let liveId: string | null = null;
  try {
    // The host starts the Live through the API: it needs no camera for what is checked here (who
    // gets a place), and eight browsers sending video would only test the runner's CPU.
    const started = await request.post(`${API_URL}/swipe/live`, {
      headers: auth(host!),
      data: { title: 'Directo lleno', audience: 'DECK', consent: true, ackScreenshots: true },
    });
    expect(started.ok()).toBeTruthy();
    const { id } = (await started.json()) as { id: string };
    liveId = id;

    // Eight viewers take the eight places: a place is taken when the socket is admitted, with or
    // without media, so plain sockets are enough.
    for (const viewer of viewers.slice(0, 8)) {
      const ticket = await request.post(`${API_URL}/swipe/live/${id}/ticket`, {
        headers: auth(viewer),
      });
      expect(ticket.ok()).toBeTruthy();
      const { ticket: value } = (await ticket.json()) as { ticket: string };
      // Each viewer is a visitor of its own (Nginx's X-Real-IP), so the per-IP cap does not
      // decide this test, only the Live's own limit of eight.
      const address = clientAddress();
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
        socket.on('open', () => socket.send(JSON.stringify({ type: 'auth', ticket: value })));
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

    // The ninth, in a real browser, is told the Live is full.
    const page = await swipePage(browser, base, viewers[8]!);
    await page.goto(`/es/live/${id}`);
    await expect(
      page.getByText('Este directo ha alcanzado el máximo de espectadores.'),
    ).toBeVisible({
      timeout: 30_000,
    });
  } finally {
    for (const socket of sockets) socket.terminate();
    await leave();
    if (liveId) {
      await request.post(`${API_URL}/swipe/live/${liveId}/end`, { headers: auth(host!) });
    }
    for (const user of [host!, ...viewers]) await deleteNeoqlickUser(request, user);
  }
});

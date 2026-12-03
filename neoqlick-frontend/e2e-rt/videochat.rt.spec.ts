import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import {
  API_URL,
  createNeoqlickUser,
  deleteNeoqlickUser,
  neoqlickUrl,
  runTag,
} from '../e2e/helpers';
import {
  RELAY_ONLY,
  bridgeSocket,
  closeBridges,
  connectedPeers,
  framesDecoded,
  installProbe,
  peers,
  received,
  signInWithToken,
  waitForFrames,
  type SocketBridge,
} from './rt';

/*
 * The video chat with two real browsers, a fake camera and a real coturn: the media of a call must
 * cross the relay, and a call must outlive its WebSocket.
 *
 * The video chat does not set `iceTransportPolicy: 'relay'` itself yet, so the probe adds it to the
 * peer connections in the page (see `installProbe`): without it Chromium would connect host to host
 * on the runner and the test would prove nothing about TURN. TODO(#94): once PR #94 (relay-only)
 * is merged, realtime.yml sets E2E_RT_RELAY_ONLY=true, nothing is forced and the tests below
 * assert that the product asks for `relay` by itself.
 *
 * The page connects straight to the API (`ws://localhost:4000/v1/videochat/ws`, the build's
 * VIDEOCHAT_WS_URL) while production goes through `wss://<host>/ws` and Nginx; only the test of a
 * lost network goes through `bridgeSocket`, to cut the connection without a close frame.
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
  bridges.clear();
}

const bridges = new Map<Page, SocketBridge>();

/** A person already signed in (by cookie) who accepts the rules and starts looking for a partner. */
async function person(
  browser: Browser,
  base: string,
  token: string,
  options: { bridged?: boolean } = {},
): Promise<Page> {
  const context = await browser.newContext({
    baseURL: base,
    permissions: ['camera', 'microphone'],
  });
  open.push(context);
  await installProbe(context, { forceRelay: !RELAY_ONLY });
  const bridge = options.bridged
    ? await bridgeSocket(context, {
        match: /\/videochat\/ws/,
        target: API_URL.replace(/^http/, 'ws') + '/videochat/ws',
        origin: new URL(base).origin,
      })
    : null;
  await signInWithToken(context, base, token);
  const page = await context.newPage();
  if (bridge) bridges.set(page, bridge);
  await page.goto('/es/room');
  await page.getByLabel(/Tengo 18 años o más/).check();
  await page.getByLabel(/Consiento que Neoqlick trate datos/).check();
  await page.getByRole('button', { name: 'Entrar' }).click();
  await expect(page.getByRole('button', { name: 'Activar cámara y empezar' })).toBeVisible();
  return page;
}

/** Two people meet: the page shows the partner's video and the chat is open. */
async function pair(
  browser: Browser,
  base: string,
  tokens: [string, string],
  options: { bridged?: boolean } = {},
) {
  const ana = await person(browser, base, tokens[0], options);
  const ben = await person(browser, base, tokens[1], options);
  await ana.getByRole('button', { name: 'Activar cámara y empezar' }).click();
  await ben.getByRole('button', { name: 'Activar cámara y empezar' }).click();
  for (const page of [ana, ben]) {
    await expect(page.getByPlaceholder('Escribe un mensaje…')).toBeEnabled({ timeout: 30_000 });
  }
  return { ana, ben };
}

async function accounts(request: Parameters<typeof createNeoqlickUser>[0], names: string[]) {
  const tag = runTag();
  const users = names.map((name) => ({
    name,
    username: `${name}_${tag}`,
    email: `e2e-rt-${name}-${tag}@neoqlick.test`,
    password: `rt-pass-${tag}-0`,
  }));
  const tokens: string[] = [];
  for (const user of users) tokens.push(await createNeoqlickUser(request, user));
  return { users, tokens: tokens as [string, string] };
}

test('a 1:1 call connects through coturn and plays video on both sides', async ({
  browser,
  request,
  baseURL,
}) => {
  const base = neoqlickUrl('videochat', baseURL);
  const { users, tokens } = await accounts(request, ['rta', 'rtb']);
  try {
    const { ana, ben } = await pair(browser, base, tokens);
    for (const page of [ana, ben]) {
      const [peer] = await connectedPeers(page);
      expect(peer?.state).toBe('connected');
      // The selected pair is relay to relay: the media crosses coturn.
      expect(peer?.localType).toBe('relay');
      expect(peer?.remoteType).toBe('relay');
      // With #94 in, the product itself asks for it (nothing forced by the probe).
      if (RELAY_ONLY) expect(peer?.requestedPolicy).toBe('relay');
      expect(peer?.policy).toBe('relay');
      // ... and video is really decoded, not only negotiated.
      await waitForFrames(page, 0);
    }
  } finally {
    await leave();
    for (const user of users) await deleteNeoqlickUser(request, user);
  }
});

/** A call that loses its WebSocket keeps its media and the room resumes it on a new socket. */
async function resumesAfter(
  browser: Browser,
  request: Parameters<typeof createNeoqlickUser>[0],
  baseURL: string | undefined,
  names: [string, string],
  options: { bridged: boolean },
  kill: (ana: Page) => Promise<void>,
) {
  const base = neoqlickUrl('videochat', baseURL);
  const { users, tokens } = await accounts(request, names);
  try {
    const { ana, ben } = await pair(browser, base, tokens, options);
    await connectedPeers(ana);
    await connectedPeers(ben);
    await waitForFrames(ana, 0);
    await waitForFrames(ben, 0);

    // Without a bridge the probe sees the page's sockets; a bridged page is counted by its bridge.
    const bridge = bridges.get(ana);
    const sockets = async () =>
      bridge ? bridge.opened() : ana.evaluate(() => window.__rt?.sockets.length ?? 0);
    const resumed = async () => (bridge ? bridge.received('resumed') : received(ana, 'resumed'));
    const before = await sockets();
    expect(await resumed()).toBe(0);

    await kill(ana);

    // A new socket takes the kept call back (`resume`) and the server answers `resumed`.
    await expect.poll(sockets, { message: 'a new socket opens' }).toBeGreaterThan(before);
    await expect
      .poll(resumed, { message: 'the server says resumed', timeout: 30_000 })
      .toBeGreaterThan(0);

    // Same call, same media: the peer connection never left `connected` for good, it was not
    // replaced, and video keeps arriving on both sides after the resume.
    for (const page of [ana, ben]) {
      await expect(page.getByPlaceholder('Escribe un mensaje…')).toBeEnabled({ timeout: 30_000 });
      await expect
        .poll(async () => (await peers(page)).map((peer) => peer.state), {
          message: 'the call stays connected',
        })
        .toEqual(['connected']);
      const frames = await framesDecoded(page);
      await waitForFrames(page, frames);
    }
    expect(await ana.evaluate(() => window.__rt?.pcs.length ?? 0)).toBe(1);
  } finally {
    await leave();
    for (const user of users) await deleteNeoqlickUser(request, user);
  }
}

test('a call keeps its media when the WebSocket is closed and the room resumes it', async ({
  browser,
  request,
  baseURL,
}) => {
  await resumesAfter(browser, request, baseURL, ['rtc', 'rtd'], { bridged: false }, (ana) =>
    // The page closes its socket: close code 1005, a close handshake, not a server hang-up.
    ana.evaluate(() => {
      const live = (window.__rt?.sockets ?? []).filter(
        (socket) => socket.readyState === WebSocket.OPEN,
      );
      live.at(-1)?.close();
    }),
  );
});

test('a call keeps its media when the network drops the WebSocket without a close frame', async ({
  browser,
  request,
  baseURL,
}) => {
  await resumesAfter(browser, request, baseURL, ['rte', 'rtf'], { bridged: true }, async (ana) => {
    // The TCP connection to the API dies with no close frame: the API sees an abnormal drop.
    bridges.get(ana)?.drop();
  });
});

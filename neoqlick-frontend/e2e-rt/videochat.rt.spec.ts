import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import {
  API_URL,
  createNeoqlickUser,
  deleteNeoqlickUser,
  neoqlickUrl,
  runTag,
} from '../e2e/helpers';
import {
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
 * The video chat with real browsers, a fake camera and the real media server: each person sends their
 * picture to the server and plays the other's from it, a call must outlive its WebSocket, and a new
 * person gets a new call.
 *
 * Nothing is relayed: the page gives its connection no `turn:` address and does not ask for the
 * relay policy, and the selected path ends on the media server's own ports, never on a relay
 * candidate. A call that went browser to browser, or through coturn, would fail here.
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

/** The media server's own UDP and TCP ports in these tests (`.github/scripts/start-livekit.sh`). */
const MEDIA_PORTS = [7896, 7895];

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
  await installProbe(context);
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
  tokens: string[],
  options: { bridged?: boolean } = {},
) {
  const ana = await person(browser, base, tokens[0]!, options);
  const ben = await person(browser, base, tokens[1]!, options);
  await ana.getByRole('button', { name: 'Activar cámara y empezar' }).click();
  await ben.getByRole('button', { name: 'Activar cámara y empezar' }).click();
  for (const page of [ana, ben]) {
    await expect(page.getByPlaceholder('Escribe un mensaje…')).toBeEnabled({ timeout: 30_000 });
  }
  return { ana, ben };
}

/** Every open connection of the page ends on the media server, with no relay in the way. */
async function expectThroughMediaServer(page: Page) {
  const connected = (await connectedPeers(page)).filter((peer) => peer.state === 'connected');
  expect(connected.length).toBeGreaterThan(0);
  for (const peer of connected) {
    expect(MEDIA_PORTS).toContain(peer.remotePort);
    expect(peer.localType).not.toBe('relay');
    expect(peer.remoteType).not.toBe('relay');
    expect(peer.requestedPolicy).not.toBe('relay');
    expect(peer.relays).toEqual([]);
  }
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
  return { users, tokens };
}

test('a 1:1 call goes through the media server and plays video on both sides', async ({
  browser,
  request,
  baseURL,
}) => {
  const base = neoqlickUrl('videochat', baseURL);
  const { users, tokens } = await accounts(request, ['rta', 'rtb']);
  try {
    const { ana, ben } = await pair(browser, base, tokens);
    for (const page of [ana, ben]) {
      // Video is really decoded, not only negotiated, and the path ends on the media server.
      await waitForFrames(page, 0);
      await expectThroughMediaServer(page);
    }
  } finally {
    await leave();
    for (const user of users) await deleteNeoqlickUser(request, user);
  }
});

test('next gives each person a new call through the media server, and the old one is left', async ({
  browser,
  request,
  baseURL,
}) => {
  test.setTimeout(180_000);
  const base = neoqlickUrl('videochat', baseURL);
  const { users, tokens } = await accounts(request, ['rth', 'rti', 'rtj', 'rtk']);
  try {
    // Two pairs: nobody is matched again with the one they just left, so after Next each of the
    // four finds somebody new.
    const first = await pair(browser, base, tokens.slice(0, 2));
    const second = await pair(browser, base, tokens.slice(2, 4));
    const pages = [first.ana, first.ben, second.ana, second.ben];
    for (const page of pages) await waitForFrames(page, 0);
    const [firstKept, , secondKept] = pages;
    const openBefore = await Promise.all(pages.map(async (page) => (await peers(page)).length));
    const madeBefore = await Promise.all(
      pages.map((page) => page.evaluate(() => window.__rt?.pcs.length ?? 0)),
    );
    await Promise.all(
      [firstKept!, secondKept!].map((page) =>
        page.getByRole('button', { name: 'Siguiente' }).click(),
      ),
    );
    for (const [index, page] of pages.entries()) {
      // A page can still show its old call for a moment, chat open and video playing: what says it is
      // the new call is a new connection to the media server, so wait for that first.
      await expect
        .poll(() => page.evaluate(() => window.__rt?.pcs.length ?? 0), {
          message: 'a new connection for the new call',
          timeout: 45_000,
        })
        .toBeGreaterThan(madeBefore[index]!);
      await expect(page.getByPlaceholder('Escribe un mensaje…')).toBeEnabled({ timeout: 45_000 });
      await waitForFrames(page, 0);
      await expectThroughMediaServer(page);
      // Only the new call is open: the old room was left, not kept next to it.
      await expect
        .poll(async () => (await peers(page)).length, { message: 'the old room is left' })
        .toBe(openBefore[index]);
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
      bridge
        ? bridge.opened()
        : ana.evaluate(
            () =>
              (window.__rt?.sockets ?? []).filter((socket) => /\/videochat\/ws/.test(socket.url))
                .length,
          );
    const resumed = async () => (bridge ? bridge.received('resumed') : received(ana, 'resumed'));
    const pcsBefore = {
      ana: await ana.evaluate(() => window.__rt?.pcs.length ?? 0),
      ben: await ben.evaluate(() => window.__rt?.pcs.length ?? 0),
    };
    const before = await sockets();
    expect(await resumed()).toBe(0);

    await kill(ana);

    // A new socket takes the kept call back (`resume`) and the server answers `resumed`.
    await expect.poll(sockets, { message: 'a new socket opens' }).toBeGreaterThan(before);
    await expect
      .poll(resumed, { message: 'the server says resumed', timeout: 30_000 })
      .toBeGreaterThan(0);

    // Same call, same media: the socket is not the picture. The connections to the media server never
    // left `connected`, none was replaced, and video keeps arriving on both sides after the resume,
    // with no new token asked for.
    for (const page of [ana, ben]) {
      await expect(page.getByPlaceholder('Escribe un mensaje…')).toBeEnabled({ timeout: 30_000 });
      await expect
        .poll(async () => (await peers(page)).every((peer) => peer.state === 'connected'), {
          message: 'the call stays connected',
        })
        .toBe(true);
      const frames = await framesDecoded(page);
      await waitForFrames(page, frames);
      await expectThroughMediaServer(page);
    }
    expect(await ana.evaluate(() => window.__rt?.pcs.length ?? 0)).toBe(pcsBefore.ana);
    expect(await ben.evaluate(() => window.__rt?.pcs.length ?? 0)).toBe(pcsBefore.ben);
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
      // The room's own socket: the media server's signalling is a WebSocket too, and opened later.
      const live = (window.__rt?.sockets ?? []).filter(
        (socket) => socket.readyState === WebSocket.OPEN && /\/videochat\/ws/.test(socket.url),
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

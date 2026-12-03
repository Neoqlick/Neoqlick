import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { createNeoqlickUser, deleteNeoqlickUser, neoqlickUrl, runTag } from '../e2e/helpers';
import {
  connectedPeers,
  framesDecoded,
  installProbe,
  peers,
  received,
  signInWithToken,
  waitForFrames,
} from './rt';

/*
 * The video chat with two real browsers, a fake camera and a real coturn: the media of a call must
 * cross the relay, and a call must outlive its WebSocket.
 *
 * The video chat does not set `iceTransportPolicy: 'relay'` itself yet, so the probe adds it to the
 * peer connections in the page (see `installProbe`): without it Chromium would connect host to host
 * on the runner and the test would prove nothing about TURN.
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
}

/** A person already signed in (by cookie) who accepts the rules and starts looking for a partner. */
async function person(browser: Browser, base: string, token: string): Promise<Page> {
  const context = await browser.newContext({
    baseURL: base,
    permissions: ['camera', 'microphone'],
  });
  open.push(context);
  await installProbe(context, { forceRelay: true });
  await signInWithToken(context, base, token);
  const page = await context.newPage();
  await page.goto('/es/room');
  await page.getByLabel(/Tengo 18 años o más/).check();
  await page.getByLabel(/Consiento que Neoqlick trate datos/).check();
  await page.getByRole('button', { name: 'Entrar' }).click();
  await expect(page.getByRole('button', { name: 'Activar cámara y empezar' })).toBeVisible();
  return page;
}

/** Two people meet: the page shows the partner's video and the chat is open. */
async function pair(browser: Browser, base: string, tokens: [string, string]) {
  const ana = await person(browser, base, tokens[0]);
  const ben = await person(browser, base, tokens[1]);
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
      // The selected pair's local candidate is a relay: the media crosses coturn.
      expect(peer?.localType).toBe('relay');
      // ... and video is really decoded, not only negotiated.
      await waitForFrames(page, 0);
    }
  } finally {
    await leave();
    for (const user of users) await deleteNeoqlickUser(request, user);
  }
});

test('a call keeps its media when the WebSocket drops and the room resumes it', async ({
  browser,
  request,
  baseURL,
}) => {
  const base = neoqlickUrl('videochat', baseURL);
  const { users, tokens } = await accounts(request, ['rtc', 'rtd']);
  try {
    const { ana, ben } = await pair(browser, base, tokens);
    await connectedPeers(ana);
    await connectedPeers(ben);
    await waitForFrames(ana, 0);
    await waitForFrames(ben, 0);

    const sockets = () => ana.evaluate(() => window.__rt?.sockets.length ?? 0);
    const before = await sockets();
    expect(await received(ana, 'resumed')).toBe(0);

    // Kill Ana's socket from the page: the code is 1005, a lost connection, not a server hang-up.
    await ana.evaluate(() => {
      const live = (window.__rt?.sockets ?? []).filter(
        (socket) => socket.readyState === WebSocket.OPEN,
      );
      live.at(-1)?.close();
    });

    // A new socket takes the kept call back (`resume`) and the server answers `resumed`.
    await expect.poll(sockets, { message: 'a new socket opens' }).toBeGreaterThan(before);
    await expect
      .poll(() => received(ana, 'resumed'), { message: 'the server says resumed', timeout: 30_000 })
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
});

import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import {
  accountId,
  API_URL,
  createNeoqlickUser,
  deleteNeoqlickUser,
  neoqlickUrl,
  runTag,
} from '../e2e/helpers';
import {
  connectedPeers,
  installProbe,
  peers,
  received,
  signInWithToken,
  tileFrames,
  type PeerSummary,
} from './rt';

/** The media server's own UDP and TCP ports in these tests (`.github/scripts/start-livekit.sh`). */
const MEDIA_PORTS = [7896, 7895];

/*
 * The group call with three real browsers, a fake camera and the real media server: three mutual
 * contacts join one group, each one sends one picture to the server (not one per person) and plays
 * the other two from it, and when one leaves the other two go on.
 *
 * Nothing in the product is hooked: the probe of `rt.ts` only reads the peer connections the
 * page makes and the tiles it shows. On a failure the test prints, per person in the group, the
 * state of every connection (selected candidate types, remote port, decoded frames), and every
 * page's console errors.
 */
test.use({
  launchOptions: {
    executablePath: process.env.E2E_CHROMIUM_PATH || undefined,
    args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
  },
});

const open: BrowserContext[] = [];
const logs = new Map<string, string[]>();

async function leave() {
  await Promise.all(open.splice(0).map((context) => context.close()));
}

/** A person already signed in (by cookie) in the room, rules accepted, camera not yet started. */
async function person(
  browser: Browser,
  base: string,
  name: string,
  token: string,
  path = '/es/room',
): Promise<Page> {
  const context = await browser.newContext({
    baseURL: base,
    permissions: ['camera', 'microphone'],
  });
  open.push(context);
  await installProbe(context);
  await signInWithToken(context, base, token);
  const page = await context.newPage();
  const lines: string[] = [];
  logs.set(name, lines);
  page.on('console', (message) => {
    if (message.type() === 'error' || message.type() === 'warning') {
      lines.push(`${message.type()}: ${message.text()}`);
    }
  });
  page.on('pageerror', (error) => lines.push(`pageerror: ${error.message}`));
  await page.goto(path);
  const rules = page.getByLabel(/Tengo 18 años o más/);
  const start = page.getByRole('button', { name: 'Activar cámara y empezar' });
  await expect(rules.or(start)).toBeVisible();
  if (await rules.isVisible()) {
    await rules.check();
    await page.getByLabel(/Consiento que Neoqlick trate datos/).check();
    await page.getByRole('button', { name: 'Entrar' }).click();
    await expect(start).toBeVisible();
  }
  return page;
}

const startCamera = (page: Page) =>
  page.getByRole('button', { name: 'Activar cámara y empezar' }).click();

/**
 * The server says the person is signed in and searching. The "Parar" button shows as soon as the
 * camera is given, before the socket: an invitation sent then would find them offline.
 */
const expectSearching = (page: Page) =>
  expect
    .poll(() => received(page, 'waiting'), { message: 'searching', timeout: 30_000 })
    .toBeGreaterThan(0);

/** Two people meet once and like each other: from then on they are mutual contacts. */
async function befriend(
  browser: Browser,
  base: string,
  first: { name: string; token: string },
  second: { name: string; token: string },
) {
  const a = await person(browser, base, first.name, first.token);
  const b = await person(browser, base, second.name, second.token);
  await startCamera(a);
  await startCamera(b);
  for (const page of [a, b]) {
    await expect(page.getByPlaceholder('Escribe un mensaje…')).toBeEnabled({ timeout: 30_000 });
  }
  for (const page of [a, b]) await page.getByRole('button', { name: 'Me gusta' }).click();
  for (const page of [a, b]) await expect(page.getByText(/ya sois contactos/)).toBeVisible();
  // Out of the queue cleanly, so the next meeting does not find a kept call.
  for (const page of [a, b]) await page.getByRole('button', { name: 'Parar' }).click();
  await leave();
}

/** The state of every open connection of a page, for the message of a failure. */
async function dump(page: Page): Promise<string> {
  const states = await page.evaluate(() =>
    (window.__rt?.pcs ?? []).map((pc) => ({
      connection: pc.connectionState,
      ice: pc.iceConnectionState,
      gathering: pc.iceGatheringState,
      signaling: pc.signalingState,
    })),
  );
  const summaries = await peers(page).catch(() => [] as PeerSummary[]);
  return JSON.stringify({ links: states, selected: summaries });
}

/**
 * The page is connected to the media server, alone (no link to the other people), with no relay in
 * the way, and the tiles of `others` people play moving video.
 */
async function expectGroupMedia(page: Page, others: number): Promise<number[]> {
  const connected = (await connectedPeers(page)).filter((peer) => peer.state === 'connected');
  for (const peer of connected) {
    expect(MEDIA_PORTS).toContain(peer.remotePort);
    expect(peer.localType).not.toBe('relay');
    expect(peer.requestedPolicy).not.toBe('relay');
    expect(peer.relays).toEqual([]);
  }
  // However many people there are, the page sends to one server: its connections do not grow with
  // the group (the client uses one to send and one to receive at most).
  expect((await peers(page)).length).toBeLessThanOrEqual(2);
  await expect
    .poll(async () => (await tileFrames(page)).filter((frames) => frames > 0).length, {
      message: `${others} tiles with video`,
      timeout: 60_000,
    })
    .toBe(others);
  return tileFrames(page);
}

/** Every tile of the others has played more frames than before: the video keeps moving. */
async function expectMoving(page: Page, before: number[]) {
  await expect
    .poll(
      async () => {
        const now = await tileFrames(page);
        return now.length === before.length && now.every((frames, i) => frames > before[i]!);
      },
      { message: 'every tile keeps playing new frames', timeout: 30_000 },
    )
    .toBe(true);
}

test('three mutual contacts join a group call, see each other through the media server, and go on when one leaves', async ({
  browser,
  request,
  baseURL,
}) => {
  test.setTimeout(240_000);
  const base = neoqlickUrl('videochat', baseURL);
  const tag = runTag();
  const users = ['rga', 'rgb', 'rgc'].map((name) => ({
    name,
    username: `${name}_${tag}`,
    email: `e2e-rt-${name}-${tag}@neoqlick.test`,
    password: `rt-pass-${tag}-0`,
  }));
  const tokens: string[] = [];
  for (const user of users) tokens.push(await createNeoqlickUser(request, user));
  const [ana, ben, cleo] = users.map((user, i) => ({ name: user.name, token: tokens[i]! }));
  const pages: Record<string, Page> = {};
  try {
    await befriend(browser, base, ana!, ben!);
    await befriend(browser, base, ana!, cleo!);
    await befriend(browser, base, ben!, cleo!);

    const benId = await accountId(request, ben!.token);
    const contacts = await request.get(`${API_URL}/videochat/contacts`, {
      headers: { Authorization: `Bearer ${ana!.token}` },
    });
    expect(contacts.ok()).toBeTruthy();
    const items = ((await contacts.json()) as { items: { contactId: string }[] }).items;
    expect(items.map((item) => item.contactId)).toContain(benId);

    // Ben is in the room first (searching alone), then Ana opens the group with him.
    pages.ben = await person(browser, base, 'ben', ben!.token);
    await startCamera(pages.ben);
    await expectSearching(pages.ben);
    pages.ana = await person(browser, base, 'ana', ana!.token, `/es/room?group=${benId}`);
    await startCamera(pages.ana);
    await pages.ben.getByRole('button', { name: 'Unirme' }).click();
    for (const page of [pages.ana, pages.ben]) {
      await expect(page.getByText('Llamada de grupo · 2 de 4')).toBeVisible({ timeout: 30_000 });
    }
    // The first pair sees each other before the third person comes in.
    await expectGroupMedia(pages.ana, 1);
    await expectGroupMedia(pages.ben, 1);

    // Cleo is in the room (searching alone, as nobody else is), and Ana invites her.
    pages.cleo = await person(browser, base, 'cleo', cleo!.token);
    await startCamera(pages.cleo);
    await expectSearching(pages.cleo);
    await pages.ana.getByRole('button', { name: 'Invitar' }).click();
    await pages.ana
      .getByRole('region', { name: 'Invitar' })
      .getByRole('button', { name: 'Invitar' })
      .click();
    await pages.cleo.getByRole('button', { name: 'Unirme' }).click();

    for (const page of Object.values(pages)) {
      await expect(page.getByText('Llamada de grupo · 3 de 4')).toBeVisible({ timeout: 30_000 });
    }
    // Every person sends to the server once and sees both others.
    const frames: Record<string, number[]> = {};
    for (const [name, page] of Object.entries(pages))
      frames[name] = await expectGroupMedia(page, 2);
    for (const [name, page] of Object.entries(pages)) await expectMoving(page, frames[name]!);

    // Cleo leaves: the other two keep their connection and their video.
    await pages.cleo.getByRole('button', { name: 'Salir del grupo' }).click();
    for (const page of [pages.ana, pages.ben]) {
      await expect(page.getByText('Llamada de grupo · 2 de 4')).toBeVisible({ timeout: 30_000 });
      await expect
        .poll(async () => (await tileFrames(page)).length, { message: "Cleo's tile is gone" })
        .toBe(1);
      const before = await expectGroupMedia(page, 1);
      await expectMoving(page, before);
    }
  } catch (error) {
    for (const [name, page] of Object.entries(pages)) {
      console.log(`[group] ${name}: ${await dump(page).catch((e) => `no dump: ${String(e)}`)}`);
    }
    // Also of the calls that made them contacts, when it failed there.
    for (const [name, lines] of logs) {
      console.log(`[group] ${name} console: ${JSON.stringify(lines)}`);
    }
    throw error;
  } finally {
    await leave();
    for (const user of users) await deleteNeoqlickUser(request, user);
  }
});

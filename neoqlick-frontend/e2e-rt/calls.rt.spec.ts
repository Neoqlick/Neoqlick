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
import { bothWrite, matchUp } from '../e2e/match-up';
import {
  closeBridges,
  connectedPeers,
  installProbe,
  onboardSwipe,
  signInWithToken,
  waitForFrames,
} from './rt';

/*
 * A video call between two people who matched, with fake cameras and a real LiveKit: one calls
 * from the chat, the other accepts from the ring, each sees the other's moving picture through the
 * media server (and nothing else), and hanging up ends it for both.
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
test.afterEach(async () => {
  await Promise.all(open.splice(0).map((context) => context.close()));
  closeBridges();
});

type Account = { name: string; username: string; email: string; password: string; token: string };

async function account(request: APIRequestContext, name: string): Promise<Account> {
  const tag = runTag();
  const user = {
    name,
    username: `${name}_${tag}`,
    email: `e2e-rt-call-${name}-${tag}@neoqlick.test`,
    password: `rt-pass-${tag}-0`,
  };
  const token = await createNeoqlickUser(request, user);
  await onboardSwipe(request, token);
  return { ...user, token };
}

async function pageOf(browser: Browser, base: string, who: Account): Promise<Page> {
  const context = await browser.newContext({
    baseURL: base,
    permissions: ['camera', 'microphone'],
    locale: 'es-ES',
  });
  open.push(context);
  await installProbe(context);
  await signInWithToken(context, base, who.token);
  return context.newPage();
}

test('two matched people call, see each other through the media server, and hang up', async ({
  browser,
  request,
  baseURL,
}) => {
  const base = neoqlickUrl('swipe', baseURL);
  const [ana, bea] = [await account(request, 'rta'), await account(request, 'rtb')];
  try {
    const matchId = await matchUp(request, ana, bea);
    await bothWrite(request, matchId, ana, bea);
    const caller = await pageOf(browser, base, ana);
    const callee = await pageOf(browser, base, bea);

    await callee.goto('/es/matches');
    await caller.goto(`/es/matches/${matchId}`);
    await caller.getByRole('link', { name: `Videollamada con ${bea.username}` }).click();

    const ring = callee.getByRole('alertdialog');
    await expect(ring).toContainText(`${ana.username} te llama`, { timeout: 30_000 });
    await ring.getByRole('button', { name: 'Aceptar' }).click();
    await expect(callee).toHaveURL(new RegExp(`/es/matches/${matchId}/call$`));

    // Each side's picture of the other moves, and each page talks to the media server only.
    for (const page of [caller, callee]) {
      await waitForFrames(page, 0);
      const connected = (await connectedPeers(page)).filter((peer) => peer.state === 'connected');
      expect(connected).toHaveLength(1);
      expect(MEDIA_PORTS).toContain(connected[0]!.remotePort);
      await expect(page.getByRole('button', { name: 'Colgar' })).toBeVisible();
      // Nothing is over the picture but the name and the small self view.
      await expect(page.getByText('Nadie graba')).toHaveCount(0);
    }

    // The callee hangs up: the caller is told it ended, and both leave for the chat.
    await callee.getByRole('button', { name: 'Colgar' }).click();
    await expect(callee).toHaveURL(new RegExp(`/es/matches/${matchId}$`));
    await expect(caller.getByText('La llamada ha terminado.')).toBeVisible({ timeout: 30_000 });

    // A call that is over is over: the API has none open for either of them.
    for (const who of [ana, bea]) {
      const current = await request.get(`${API_URL}/calls/current?app=SWIPE`, {
        headers: { Authorization: `Bearer ${who.token}` },
      });
      expect(((await current.json()) as { call: unknown }).call).toBeNull();
    }
  } finally {
    await deleteNeoqlickUser(request, ana);
    await deleteNeoqlickUser(request, bea);
  }
});

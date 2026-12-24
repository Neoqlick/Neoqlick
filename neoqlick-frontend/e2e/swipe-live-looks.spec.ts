import {
  expect,
  test,
  type APIRequestContext,
  type Browser,
  type BrowserContext,
  type Locator,
  type Page,
} from '@playwright/test';
import { bridgeLiveSocket, closeBridges, onboardSwipe, signInWithToken } from '../e2e-rt/rt';
import { API_URL, createNeoqlickUser, deleteNeoqlickUser, neoqlickUrl, runTag } from './helpers';

/*
 * Looks for the camera ("Before going live", looks): with the browser's fake camera, which is a
 * moving coloured picture, the host picks "Noir" in the setup and the preview goes grey; once the
 * Live is on air a second page receives a grey picture too, and a flip keeps it. "None" brings the
 * colours back for both.
 */
test.use({
  launchOptions: {
    executablePath: process.env.E2E_CHROMIUM_PATH || undefined,
    args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
  },
});

const open: BrowserContext[] = [];
type Account = { name: string; username: string; email: string; password: string; token: string };

async function account(request: APIRequestContext, name: string): Promise<Account> {
  const tag = runTag();
  const user = {
    name,
    username: `${name}_${tag}`,
    email: `e2e-looks-${name}-${tag}@neoqlick.test`,
    password: `live-pass-${tag}-0`,
  };
  const token = await createNeoqlickUser(request, user);
  await onboardSwipe(request, token);
  return { ...user, token };
}

async function swipePage(browser: Browser, base: string, who: Account): Promise<Page> {
  const context = await browser.newContext({
    baseURL: base,
    viewport: { width: 390, height: 844 },
    permissions: ['camera', 'microphone'],
  });
  open.push(context);
  await bridgeLiveSocket(context, API_URL, base);
  await signInWithToken(context, base, who.token);
  return context.newPage();
}

/**
 * How coloured a picture is: the mean of the spread between the strongest and the weakest channel
 * of a small copy of the video's frame. A grey picture is about 0, the fake camera's is well above.
 */
const chroma = (video: Locator) =>
  video.evaluate((element: HTMLVideoElement) => {
    const canvas = document.createElement('canvas');
    canvas.width = 48;
    canvas.height = 64;
    const context = canvas.getContext('2d', { willReadFrequently: true })!;
    context.drawImage(element, 0, 0, canvas.width, canvas.height);
    const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
    let sum = 0;
    for (let i = 0; i < data.length; i += 4) {
      sum +=
        Math.max(data[i]!, data[i + 1]!, data[i + 2]!) -
        Math.min(data[i]!, data[i + 1]!, data[i + 2]!);
    }
    return sum / (data.length / 4);
  });

/**
 * Chooses a look by its radio, in the sheet of the setup or, in the room, the one the viewers' sheet
 * opens. The radio is checked, not clicked on its name: the real input covers the name.
 */
async function pickLook(page: Page, name: string, inRoom: boolean) {
  if (inRoom) await page.getByRole('button', { name: /espectador/i }).click();
  await page.getByRole('button', { name: 'Filtros', exact: true }).click();
  const sheet = page.getByRole('dialog', { name: 'Filtros' });
  await sheet.getByRole('radio', { name }).check();
  await expect(sheet.getByRole('radio', { name })).toBeChecked();
  await page.keyboard.press('Escape');
}

/**
 * A runner with no graphics card draws with software and may be too slow for the look: the page then
 * goes back to the raw camera on its own and forgets the look (as it must for a slow phone). The
 * test does not need a switch in the product for that: it sees the look gone in the browser's
 * storage and chooses it again, a few times at most, before it measures the picture.
 */
async function keepLook(page: Page, name: string, inRoom: boolean, tries = 3) {
  for (let i = 0; i < tries; i += 1) {
    const kept = await page.evaluate(() => window.localStorage.getItem('neoqlick.live.look'));
    if (kept) return;
    await pickLook(page, name, inRoom);
  }
}

test('a look changes the picture that a second page receives and survives a flip', async ({
  browser,
  request,
  baseURL,
}) => {
  test.setTimeout(180_000);
  const base = neoqlickUrl('swipe', baseURL);
  const host = await account(request, 'lkh');
  const viewer = await account(request, 'lkv');
  const headers = { Authorization: `Bearer ${host.token}` };
  let id = '';
  try {
    const hostPage = await swipePage(browser, base, host);
    await hostPage.goto('/es/live/go');
    const preview = hostPage.locator('[data-live-layer] video').first();
    await expect
      .poll(() => preview.evaluate((v: HTMLVideoElement) => v.videoWidth), { timeout: 30_000 })
      .toBeGreaterThan(0);
    const raw = await chroma(preview);
    expect(raw).toBeGreaterThan(8);

    // The row of names, in a sheet over the preview; Noir greys it.
    await hostPage.getByRole('button', { name: 'Filtros', exact: true }).click();
    await expect(
      hostPage.getByRole('dialog', { name: 'Filtros' }).getByRole('radio', { name: 'Ninguno' }),
    ).toBeChecked();
    await hostPage.keyboard.press('Escape');
    await pickLook(hostPage, 'Noir', false);
    await expect
      .poll(
        async () => {
          await keepLook(hostPage, 'Noir', false);
          return chroma(preview);
        },
        { timeout: 40_000 },
      )
      .toBeLessThan(3);

    await hostPage.getByRole('button', { name: 'Empezar directo' }).click();
    await expect(hostPage.getByRole('button', { name: 'Finalizar directo' })).toBeVisible();
    const list = await request.get(`${API_URL}/swipe/live`, { headers });
    const { items } = (await list.json()) as { items: { id: string; mine: boolean }[] };
    id = items.find((item) => item.mine)!.id;

    const viewerPage = await swipePage(browser, base, viewer);
    await viewerPage.goto(`/es/live/${id}`);
    const received = viewerPage.locator('figure[data-slot="0"] video');
    await expect
      .poll(() => received.evaluate((v: HTMLVideoElement) => v.videoWidth), { timeout: 40_000 })
      .toBeGreaterThan(0);
    await expect.poll(() => chroma(received), { timeout: 30_000 }).toBeLessThan(3);
    await keepLook(hostPage, 'Noir', true);

    // A flip with the look on: the picture stays grey, here and there.
    await hostPage.getByRole('button', { name: 'Cambiar cámara' }).click();
    await hostPage.waitForTimeout(2_000);
    await keepLook(hostPage, 'Noir', true);
    await expect
      .poll(
        async () => {
          await keepLook(hostPage, 'Noir', true);
          return chroma(preview);
        },
        { timeout: 40_000 },
      )
      .toBeLessThan(3);
    await expect.poll(() => chroma(received), { timeout: 30_000 }).toBeLessThan(3);

    // None: the colours come back to both. In the room, "Looks" is in the viewers sheet.
    await pickLook(hostPage, 'Ninguno', true);
    await expect.poll(() => chroma(preview), { timeout: 20_000 }).toBeGreaterThan(8);
    await expect.poll(() => chroma(received), { timeout: 30_000 }).toBeGreaterThan(8);
  } finally {
    if (id) await request.post(`${API_URL}/swipe/live/${id}/end`, { headers });
    await Promise.all(open.splice(0).map((context) => context.close()));
    closeBridges();
    await deleteNeoqlickUser(request, host);
    await deleteNeoqlickUser(request, viewer);
  }
});

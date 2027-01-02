import {
  expect,
  test,
  type APIRequestContext,
  type Browser,
  type BrowserContext,
  type Page,
} from '@playwright/test';
import {
  bridgeLiveSocket,
  closeBridges,
  onboardSwipe,
  signInWithToken,
  type SocketBridge,
} from '../e2e-rt/rt';
import { API_URL, createNeoqlickUser, deleteNeoqlickUser, neoqlickUrl, runTag } from './helpers';
import { testPng } from './images';
import { behindTheLayer, ONLY_NIGHT } from './night-layer';

/*
 * A Live on screen ("The Live room on screen" in "Swipe Live (Directos)" of the architecture): a
 * host with a fake camera and a viewer, at the sizes of three phones, a phone on its side and a
 * desktop. The video fills a phone and keeps 9:16 on a wide screen, nothing of the site shows
 * around it, no control covers another, and commenting, hearts, the pin, comments off, reporting and
 * ending work between a host and a viewer.
 *
 * SHOTS=<folder> also saves a picture of every size.
 */
test.use({
  launchOptions: {
    executablePath: process.env.E2E_CHROMIUM_PATH || undefined,
    args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
  },
});

const PHONES = [
  { width: 360, height: 640 },
  { width: 390, height: 844 },
  { width: 430, height: 932 },
];
const WIDE = [
  { width: 844, height: 390 },
  { width: 1280, height: 800 },
];
const SIZES = [...PHONES, ...WIDE];
type Size = (typeof SIZES)[number];

const open: BrowserContext[] = [];
/** The bridge of each page's chat socket: a test can cut it, as a lost network does. */
const chats = new WeakMap<Page, SocketBridge>();
type Account = { name: string; username: string; email: string; password: string; token: string };

async function account(request: APIRequestContext, name: string): Promise<Account> {
  const tag = runTag();
  const user = {
    name,
    username: `${name}_${tag}`,
    email: `e2e-live-${name}-${tag}@neoqlick.test`,
    password: `live-pass-${tag}-0`,
  };
  const token = await createNeoqlickUser(request, user);
  await onboardSwipe(request, token);
  return { ...user, token };
}

/** Two people with a photo each who like each other: a match, and its id for the first of them. */
async function matchUp(request: APIRequestContext, first: Account, second: Account) {
  const photos: string[] = [];
  const seed = Math.floor(Math.random() * 1_000_000);
  for (const [index, who] of [first, second].entries()) {
    const headers = { Authorization: `Bearer ${who.token}` };
    const profile = await request.patch(`${API_URL}/swipe/profile`, { headers, data: {} });
    expect(profile.ok(), await profile.text()).toBe(true);
    const sent = await request.post(`${API_URL}/swipe/photos`, {
      headers,
      multipart: {
        file: {
          name: 'photo.png',
          mimeType: 'image/png',
          buffer: testPng(seed + index, 720, 1280),
        },
      },
    });
    expect(sent.ok(), await sent.text()).toBe(true);
    photos.push(((await sent.json()) as { id: string }).id);
  }
  for (const [who, photoId] of [
    [first, photos[1]!],
    [second, photos[0]!],
  ] as const) {
    const vote = await request.post(`${API_URL}/swipe/votes`, {
      headers: { Authorization: `Bearer ${who.token}` },
      data: { photoId, like: true },
    });
    expect(vote.ok(), await vote.text()).toBe(true);
  }
  const listed = await request.get(`${API_URL}/swipe/matches`, {
    headers: { Authorization: `Bearer ${first.token}` },
  });
  const body = (await listed.json()) as { items?: { id: string }[] } | { id: string }[];
  return (Array.isArray(body) ? body : body.items!)[0]!.id;
}

async function swipePage(browser: Browser, base: string, who: Account, size: Size): Promise<Page> {
  const context = await browser.newContext({
    baseURL: base,
    viewport: size,
    permissions: ['camera', 'microphone'],
  });
  open.push(context);
  const bridge = await bridgeLiveSocket(context, API_URL, base);
  await signInWithToken(context, base, who.token);
  const page = await context.newPage();
  chats.set(page, bridge);
  return page;
}

async function shot(page: Page, name: string, size: Size) {
  if (!process.env.SHOTS) return;
  await page.screenshot({
    path: `${process.env.SHOTS}/${name}-${size.width}x${size.height}.png`,
  });
}

/** Another size, and the frames the page takes to settle in it (the list goes back to its end). */
async function resize(page: Page, size: Size) {
  await page.setViewportSize(size);
  await settle(page);
}

const settle = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 0)));
      }),
  );

const layer = (page: Page) => page.locator('[data-live-layer]');

/** Pressing start is the declaration: its whole sentence is in sight with the button. */
async function declarationInSight(page: Page, bottom: number, at: string) {
  const [sentence, start, sheet] = await Promise.all([
    page.getByText('Al empezar confirmas que tienes 18 años o más').boundingBox(),
    page.getByRole('button', { name: 'Empezar directo' }).boundingBox(),
    page.locator('[data-live-layer] form').boundingBox(),
  ]);
  expect(sentence!.y, at).toBeGreaterThanOrEqual(sheet!.y);
  expect(sentence!.y + sentence!.height, at).toBeLessThanOrEqual(start!.y);
  expect(start!.y + start!.height, at).toBeLessThanOrEqual(bottom + 0.5);
}

/** What must hold at every size: nothing of the site, no scroll, the frame's shape, no overlap. */
async function checkLayout(page: Page, size: Size, what: string, atLeast = 5) {
  const at = `${what} at ${size.width}x${size.height}`;
  await expect(layer(page)).toBeVisible();
  // The header, the tab bar and the footer are behind the layer, and out of the reading order.
  await expect(page.getByRole('banner'), at).toHaveCount(0);
  await expect(page.getByRole('contentinfo'), at).toHaveCount(0);
  await expect(page.getByRole('navigation'), at).toHaveCount(0);

  const found = await page.evaluate(() => {
    window.scrollTo(0, 400);
    const root = document.querySelector('[data-live-layer]')!;
    const box = (element: Element) => {
      const { left, top, width, height } = element.getBoundingClientRect();
      return { left, top, width, height };
    };
    // A control inside a part that scrolls by itself (the sheet of the settings) is cut by it.
    const cut = (element: Element) => {
      const b = box(element);
      const scroller = element.closest('form');
      if (!scroller || !root.contains(scroller)) return b;
      const s = box(scroller);
      const top = Math.max(b.top, s.top);
      return { ...b, top, height: Math.min(b.top + b.height, s.top + s.height) - top };
    };
    // The host's comments are buttons too, rows of a list that scrolls by itself: they are checked
    // for their height below, and are not "over" the list they are in.
    const rows = [...root.querySelectorAll('ul button')].map((element) => box(element));
    const controls = [...root.querySelectorAll('button, a[href], input')]
      .filter((element) => !element.closest('ul'))
      // A tick or a radio is reached by its whole row.
      .map((element) =>
        element.matches('input[type="checkbox"], input[type="radio"]')
          ? element.closest('label')!
          : element,
      )
      .map((element) => ({
        name: element.getAttribute('aria-label') ?? element.textContent?.trim() ?? element.tagName,
        full: box(element),
        ...cut(element),
      }))
      .filter((control) => control.width > 0 && control.height > 0);
    const list = root.querySelector('ul');
    const side = [...root.querySelectorAll('button')]
      .filter((button) => !button.closest('ul'))
      .map((button) => cut(button));
    const edges = [
      [4, 4],
      [innerWidth - 4, 4],
      [4, innerHeight - 4],
      [innerWidth - 4, innerHeight - 4],
      [innerWidth / 2, innerHeight - 4],
    ] as const;
    return {
      scrolled: [window.scrollX, window.scrollY],
      covers: edges.every(([x, y]) => root.contains(document.elementFromPoint(x, y))),
      frame: box(root.querySelector('[data-live-frame]')!),
      video: box(root.querySelector('video')!),
      controls,
      rows,
      list: list ? box(list) : null,
      side,
    };
  });

  expect(found.scrolled, `${at}: the page does not scroll`).toEqual([0, 0]);
  expect(found.covers, `${at}: the layer covers the screen`).toBe(true);
  expect(found.video, `${at}: the video is as big as its frame`).toEqual(found.frame);
  if (PHONES.includes(size)) {
    expect(found.frame, `${at}: the video covers the screen`).toEqual({
      left: 0,
      top: 0,
      ...size,
    });
  } else {
    expect(found.frame.width / found.frame.height, `${at}: 9:16`).toBeCloseTo(9 / 16, 2);
    expect(found.frame.top, at).toBeGreaterThanOrEqual(0);
    expect(found.frame.top + found.frame.height, at).toBeLessThanOrEqual(size.height + 0.5);
    // In the centre; on a phone on its side, a little to the left, for the column beside it.
    const off = size.width / 2 - (found.frame.left + found.frame.width / 2);
    if (size.height > 480) expect(Math.abs(off), `${at}: in the centre`).toBeLessThan(2);
    else {
      expect(off, `${at}: not right of the centre`).toBeGreaterThan(-2);
      expect(size.width - found.frame.left - found.frame.width, at).toBeGreaterThanOrEqual(320);
    }
  }

  type Box = { left: number; top: number; width: number; height: number };
  const overlap = (a: Box, b: Box) =>
    Math.min(a.left + a.width, b.left + b.width) - Math.max(a.left, b.left) > 0.5 &&
    Math.min(a.top + a.height, b.top + b.height) - Math.max(a.top, b.top) > 0.5;
  const { controls } = found;
  expect(controls.length, at).toBeGreaterThanOrEqual(atLeast);
  for (const [index, one] of controls.entries()) {
    expect(one.full.height, `${at}: "${one.name}" is 44 px high`).toBeGreaterThanOrEqual(43.5);
    expect(one.full.width, `${at}: "${one.name}" is 44 px wide`).toBeGreaterThanOrEqual(43.5);
    expect(one.left, `${at}: "${one.name}" is on screen`).toBeGreaterThanOrEqual(0);
    expect(one.left + one.width, `${at}: "${one.name}" is on screen`).toBeLessThanOrEqual(
      size.width + 0.5,
    );
    expect(one.top, `${at}: "${one.name}" is on screen`).toBeGreaterThanOrEqual(0);
    expect(one.top + one.height, `${at}: "${one.name}" is on screen`).toBeLessThanOrEqual(
      size.height + 0.5,
    );
    for (const other of controls.slice(index + 1)) {
      expect(overlap(one, other), `${at}: "${one.name}" over "${other.name}"`).toBe(false);
    }
  }
  for (const row of found.rows) {
    expect(row.height, `${at}: a comment of the host is 44 px high`).toBeGreaterThanOrEqual(43.5);
  }
  if (found.list) {
    for (const button of found.side) {
      expect(overlap(button, found.list), `${at}: a button over the comments`).toBe(false);
    }
    if (PHONES.includes(size)) {
      expect(found.list.height, `${at}: the comments take a third`).toBeLessThanOrEqual(
        size.height * 0.35 + 1,
      );
    }
  }
}

/** The tile of a place: 0 is the host, 1 to 3 the guests. A page has one tile with no guests. */
const tileOf = (page: Page, slot: number) => page.locator(`figure[data-slot="${slot}"]`);

/**
 * The picture of a place is really moving: it has a size, the time of the video advances, and the
 * dark tile with an initial is gone. A page has several videos once there are guests (and a preview
 * of its own, in a sheet), so a place is always asked for by its tile.
 */
async function moving(page: Page, slot: number) {
  const video = tileOf(page, slot).locator('video');
  await expect
    .poll(() => video.evaluate((v: HTMLVideoElement) => v.videoWidth), { timeout: 40_000 })
    .toBeGreaterThan(0);
  const before = await video.evaluate((v: HTMLVideoElement) => v.currentTime);
  await expect
    .poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime), { timeout: 20_000 })
    .toBeGreaterThan(before);
  await expect(tileOf(page, slot).locator('[data-dark]')).toHaveCount(0);
}

/** The host's picture of the page is playing something. */
const playing = (page: Page) => moving(page, 0);

test('a Live is vertical and full screen for its host and its viewer, at every size', async ({
  browser,
  request,
  baseURL,
}) => {
  test.setTimeout(240_000);
  const base = neoqlickUrl('swipe', baseURL);
  const host = await account(request, 'lvh');
  const viewer = await account(request, 'lvv');
  const mate = await account(request, 'lvm');
  const victim = await account(request, 'lvz');
  try {
    const hostPage = await swipePage(browser, base, host, SIZES[0]!);

    await test.step('before going live, the preview fills the screen and all is reachable', async () => {
      await hostPage.goto('/es/live/go');
      await playing(hostPage);
      for (const size of SIZES) {
        await resize(hostPage, size);
        // Turn the camera, close, the title and start: nothing else is asked.
        await checkLayout(hostPage, size, 'the setup', 4);
        await declarationInSight(hostPage, size.height, `${size.width}x${size.height}`);
        await shot(hostPage, 'setup', size);
        expect(await behindTheLayer(hostPage), 'behind the setup').toEqual(ONLY_NIGHT);
      }
      // With the keyboard open on the smallest phone (Chromium has none: the visible viewport is
      // told it is shorter, as the browser does), every field and the button are still reached.
      await resize(hostPage, SIZES[0]!);
      await setKeyboard(hostPage, 260);
      // Starting is one tap once the camera is there: the title never disables it.
      const start = hostPage.getByRole('button', { name: 'Empezar directo' });
      await expect(start).toBeEnabled();
      await declarationInSight(hostPage, 640 - 260, 'with the keyboard open');
      for (const control of [
        hostPage.getByLabel('Título (opcional)'),
        hostPage.getByText('Al empezar confirmas que tienes 18 años o más'),
        start,
      ]) {
        await control.scrollIntoViewIfNeeded();
        const at = (await control.boundingBox())!;
        expect(at.y).toBeGreaterThanOrEqual(0);
        expect(at.y + at.height).toBeLessThanOrEqual(640 - 260 + 1);
      }
      await shot(hostPage, 'setup-keyboard', SIZES[0]!);
      await setKeyboard(hostPage, 0);
    });

    await test.step('a horizontal camera is shown whole on a wide screen', async () => {
      await resize(hostPage, WIDE[1]!);
      await hostPage.evaluate(async () => {
        const canvas = document.createElement('canvas');
        canvas.width = 640;
        canvas.height = 360;
        const context = canvas.getContext('2d')!;
        const timer = setInterval(() => {
          context.fillStyle = context.fillStyle === '#ffffff' ? '#0099ff' : '#ffffff';
          context.fillRect(0, 0, 640, 360);
        }, 50);
        const video = document.querySelector('video')!;
        const own = video.srcObject;
        Object.assign(window, {
          backToCamera: async () => {
            clearInterval(timer);
            video.srcObject = own;
            await video.play();
          },
        });
        video.srcObject = canvas.captureStream(20);
        await video.play();
      });
      const video = hostPage.locator('video');
      await expect(video).toHaveAttribute('data-fit', 'contain');
      await expect(video).toHaveCSS('object-fit', 'contain');
      await shot(hostPage, 'setup-horizontal', WIDE[1]!);
      await hostPage.evaluate(() =>
        (window as unknown as { backToCamera: () => Promise<void> }).backToCamera(),
      );
      await expect(video).toHaveAttribute('data-fit', 'cover');
      // The host sees the front camera as in a mirror.
      await expect(video).toHaveCSS('transform', 'matrix(-1, 0, 0, 1, 0, 0)');
      await resize(hostPage, PHONES[0]!);
    });

    await test.step('the host goes live', async () => {
      await hostPage.getByLabel('Título (opcional)').fill('Charla de noche con un título largo');
      await expect(
        hostPage.getByText('Al empezar confirmas que tienes 18 años o más'),
      ).toBeVisible();
      await expect(hostPage.getByText('se graban en tu archivo privado')).toBeVisible();
      await expect(hostPage.locator('input[type="checkbox"], input[type="radio"]')).toHaveCount(0);
      await hostPage.getByRole('button', { name: 'Empezar directo' }).click();
      await expect(hostPage.getByRole('button', { name: 'Finalizar directo' })).toBeVisible();
      await expect(layer(hostPage)).toBeFocused();
      // This job has no recorder, as when it is down: the host is told, and nobody reads "Recorded".
      await expect(hostPage.getByText('No se graba ahora mismo')).toBeVisible({ timeout: 40_000 });
      await expect(hostPage.getByText('Grabado', { exact: true })).toHaveCount(0);
    });

    const list = await request.get(`${API_URL}/swipe/live`, {
      headers: { Authorization: `Bearer ${host.token}` },
    });
    const { items } = (await list.json()) as { items: { id: string; mine: boolean }[] };
    const id = items.find((item) => item.mine)!.id;

    const viewerPage = await swipePage(browser, base, viewer, SIZES[0]!);
    await viewerPage.goto(`/es/live/${id}`);
    await playing(viewerPage);
    await expect(viewerPage.getByText('Conectando con el directo…')).toBeHidden();

    const hearts = (page: Page) => page.locator('[data-live-hearts] span');
    const pinned = (page: Page) => page.locator('[data-live-pin]');
    // The picture, between the top bar and the comments, away from every control.
    const PICTURE = { x: 150, y: 250 };

    await test.step('the host sees who joined, and a newcomer never sees themselves', async () => {
      await expect(hostPage.getByText(viewer.username + ' se ha unido')).toBeAttached();
      await expect(viewerPage.getByText('se ha unido')).toHaveCount(0);
    });

    // The room takes 5 comments in 10 seconds from one person, and the next step sends five.
    let fiveSentAt = 0;
    await test.step('comments reach the other side', async () => {
      const box = viewerPage.getByLabel('Escribe un comentario…');
      for (const text of [
        'Hola, ¿qué tal la noche?',
        'Desde Sevilla, un saludo a todas las personas que están viendo este directo',
        'Qué bien se ve',
        'Otro comentario más',
        'Y el último',
      ]) {
        await box.fill(text);
        await viewerPage.getByRole('button', { name: 'Enviar', exact: true }).click();
        await expect(hostPage.getByText(text)).toBeVisible();
      }
      fiveSentAt = Date.now();
      // The newest is in sight without scrolling, on both sides.
      await expect(viewerPage.getByText('Y el último')).toBeInViewport();
      await expect(hostPage.getByText('Y el último')).toBeInViewport();
    });

    await test.step('a tap on a control or on a comment is not a heart', async () => {
      await viewerPage.getByRole('button', { name: 'Silenciar' }).click();
      await viewerPage.getByRole('button', { name: 'Silenciar' }).click();
      await viewerPage.getByText('Qué bien se ve').click();
      await viewerPage.waitForTimeout(1_200);
      await expect(hearts(viewerPage)).toHaveCount(0);
      await expect(hearts(hostPage)).toHaveCount(0);
    });

    await test.step('a tap on the picture is a heart: at once for its sender, once, and for the host', async () => {
      await viewerPage.mouse.click(PICTURE.x, PICTURE.y);
      await expect(hearts(viewerPage)).toHaveCount(1);
      await expect(hearts(hostPage).first()).toBeVisible();
      // The room sends nobody their own heart back, so the sender's stays one.
      await viewerPage.waitForTimeout(1_000);
      expect(await hearts(viewerPage).count()).toBeLessThanOrEqual(1);
      // The host sends none: a tap on their own picture draws nothing.
      await expect(hearts(hostPage)).toHaveCount(0);
      await hostPage.mouse.click(PICTURE.x, PICTURE.y);
      await hostPage.waitForTimeout(1_000);
      await expect(hearts(hostPage)).toHaveCount(0);
      await expect(hearts(viewerPage)).toHaveCount(0);
      // The button beside the comment box is the same heart.
      await viewerPage.getByRole('button', { name: 'Enviar un corazón' }).click();
      await expect(hearts(hostPage).first()).toBeVisible();
    });

    await test.step('with one picture and no line, the foot is the comment box and nothing else', async () => {
      for (const page of [hostPage, viewerPage]) {
        const heights = await page.evaluate(() => {
          const input = document.querySelector('input[maxlength]')!;
          const compose = input.closest('form, div')!;
          const foot = compose.parentElement!;
          return {
            foot: foot.getBoundingClientRect().height,
            compose: compose.getBoundingClientRect().height,
            slotRoom: [...foot.querySelectorAll('[aria-live]')].map(
              (slot) => slot.getBoundingClientRect().height,
            ),
          };
        });
        // No row of the live region and no gap around it: as the Live was before guests.
        expect(heights.foot).toBeCloseTo(heights.compose, 0);
        for (const room of heights.slotRoom) expect(room).toBe(0);
      }
    });

    await test.step('the host pins a comment for everybody, on one line under the title', async () => {
      await hostPage.getByRole('button', { name: /Qué bien se ve/ }).click();
      await shot(hostPage, 'host-pin-button', PHONES[0]!);
      await hostPage.getByRole('button', { name: 'Fijar', exact: true }).click();
      for (const page of [hostPage, viewerPage]) {
        await expect(pinned(page)).toContainText('Qué bien se ve');
        const line = (await pinned(page).boundingBox())!;
        // One line, whole on screen, under the title.
        expect(line.height).toBeLessThan(70);
        expect(line.x).toBeGreaterThanOrEqual(0);
        expect(line.x + line.width).toBeLessThanOrEqual(360);
      }
      // Only the host has a button on it.
      await expect(pinned(viewerPage).getByRole('button')).toHaveCount(0);
      await expect(viewerPage.getByRole('button', { name: 'Fijar' })).toHaveCount(0);
      await expect(pinned(hostPage).getByRole('button', { name: 'Dejar de fijar' })).toBeVisible();
    });

    await test.step('every size, both sides', async () => {
      for (const size of SIZES) {
        for (const [who, page] of [
          ['host', hostPage],
          ['viewer', viewerPage],
        ] as const) {
          await resize(page, size);
          await checkLayout(page, size, who);
          await shot(page, who, size);
        }
      }
      await resize(hostPage, PHONES[1]!);
      await resize(viewerPage, PHONES[1]!);
    });

    await test.step('the keyboard lifts the comment box and leaves the video alone', async () => {
      for (const [who, page] of [
        ['host', hostPage],
        ['viewer', viewerPage],
      ] as const) {
        await resize(page, PHONES[0]!);
        await setKeyboard(page, 260);
        await expect
          .poll(async () => {
            const at = (await page.getByLabel('Escribe un comentario…').boundingBox())!;
            return at.y + at.height;
          })
          .toBeLessThanOrEqual(640 - 260 + 1);
        // The same checks as without it: the video still covers the screen, nothing overlaps.
        await checkLayout(page, PHONES[0]!, `${who} with the keyboard open`);
        await expect(page.getByText('Y el último')).toBeInViewport({ ratio: 0.9 });
        await shot(page, `${who}-keyboard`, PHONES[0]!);
        await setKeyboard(page, 0);
        await resize(page, PHONES[1]!);
      }
    });

    await test.step('everything reads over a white video', async () => {
      for (const page of [hostPage, viewerPage]) {
        await resize(page, PHONES[0]!);
        for (const { name, contrast } of await contrastOverWhite(page)) {
          expect(contrast, `"${name}" over a white video`).toBeGreaterThanOrEqual(4.5);
        }
        await resize(page, PHONES[1]!);
      }
    });

    await test.step('the host unpins, and the pin goes for everybody', async () => {
      await pinned(hostPage).getByRole('button', { name: 'Dejar de fijar' }).click();
      await expect(pinned(hostPage)).toHaveCount(0);
      await expect(pinned(viewerPage)).toHaveCount(0);
    });

    await test.step('the host turns comments off and on: one short line takes the place of the box', async () => {
      const off = hostPage.getByRole('button', { name: 'Desactivar comentarios' });
      await expect(off).toHaveAttribute('aria-pressed', 'false');
      await off.click();
      await expect(off).toHaveAttribute('aria-pressed', 'true');
      for (const page of [hostPage, viewerPage]) {
        await expect(page.getByText('Los comentarios están desactivados')).toBeVisible();
        await expect(page.getByLabel('Escribe un comentario…')).toHaveCount(0);
      }
      // The comments already there, and the hearts, go on.
      await expect(viewerPage.getByText('Y el último')).toBeVisible();
      await expect(viewerPage.getByRole('button', { name: 'Enviar un corazón' })).toBeVisible();
      await shot(viewerPage, 'viewer-comments-off', PHONES[1]!);
      await off.click();
      await expect(off).toHaveAttribute('aria-pressed', 'false');
      for (const page of [hostPage, viewerPage]) {
        await expect(page.getByLabel('Escribe un comentario…')).toBeVisible();
      }
    });

    await test.step('a comment with a word the host hides shows to its author and not to the host', async () => {
      const added = await request.post(`${API_URL}/swipe/hidden-words`, {
        headers: { Authorization: `Bearer ${host.token}` },
        data: { words: ['palabra secreta'] },
      });
      expect(added.ok()).toBe(true);
      const box = viewerPage.getByLabel('Escribe un comentario…');
      const send = viewerPage.getByRole('button', { name: 'Enviar', exact: true });
      const hidden = 'Aquí va una Palabra Secreta, con mayúsculas';
      // The five comments of before are out of the room's 10 seconds.
      await viewerPage.waitForTimeout(Math.max(0, fiveSentAt + 10_500 - Date.now()));
      await box.fill(hidden);
      await send.click();
      await expect(viewerPage.getByText(hidden)).toBeVisible();
      // Comments of one author keep their order: when the next one is on the host's screen, the
      // hidden one would have been before it.
      await box.fill('Este sí lo ve todo el mundo');
      await send.click();
      await expect(hostPage.getByText('Este sí lo ve todo el mundo')).toBeVisible();
      await expect(hostPage.getByText(hidden)).toHaveCount(0);
      await expect(viewerPage.getByText(hidden)).toBeVisible();
    });

    await test.step('the host sees who watches', async () => {
      const button = hostPage.getByRole('button', { name: 'Espectadores (1)' });
      await button.click();
      const sheet = hostPage.getByRole('dialog', { name: 'Espectadores (1)' });
      await expect(sheet.getByText(viewer.username)).toBeVisible();
      // One "…" button per person: the removals are under it.
      const blockButton = sheet.getByRole('button', {
        name: new RegExp(`^Expulsar y bloquear a ${viewer.username}`),
      });
      await expect(blockButton).toHaveCount(0);
      await sheet
        .getByRole('button', { name: new RegExp(`^Opciones de ${viewer.username}`) })
        .click();
      await expect(blockButton).toBeVisible();
      await shot(hostPage, 'host-viewers', PHONES[1]!);
      // The first Escape closes the options and leaves the sheet; the second closes the sheet.
      await hostPage.keyboard.press('Escape');
      await expect(blockButton).toHaveCount(0);
      await expect(sheet).toBeVisible();
      await hostPage.keyboard.press('Escape');
      await expect(sheet).toBeHidden();
      await expect(button).toBeFocused();
    });

    // The viewer has a match, who is not in the room: the Live is shared to them.
    const matchId = await matchUp(request, mate, viewer);
    const matePage = await swipePage(browser, base, mate, SIZES[0]!);

    await test.step('the viewer shares the Live to a match, whose chat shows its card', async () => {
      await matePage.goto(`/es/matches/${matchId}`);
      await expect(matePage.getByRole('heading', { name: viewer.username })).toBeVisible();
      await viewerPage.getByRole('button', { name: 'Más', exact: true }).click();
      const more = viewerPage.getByRole('dialog', { name: 'Más' });
      await expect(more.getByRole('button')).toHaveCount(3);
      await more.getByRole('button', { name: 'Compartir' }).click();
      const sheet = viewerPage.getByRole('dialog', { name: 'Compartir' });
      const send = sheet.getByRole('button', { name: `Enviar a ${mate.username}` });
      await shot(viewerPage, 'viewer-share', PHONES[1]!);
      await send.click();
      // "Sent" is the server's answer: the share is in the chat when it shows.
      await expect(
        sheet.getByRole('button', { name: `Enviado a ${mate.username}` }),
      ).toBeDisabled();
      await viewerPage.keyboard.press('Escape');
      await expect(sheet).toBeHidden();
      await expect(viewerPage.getByRole('button', { name: 'Más', exact: true })).toBeFocused();
      // The chat that was already open learns of it by itself, with the Live's host and title.
      const card = matePage.getByRole('link', { name: `Directo de ${host.username}, ver` });
      await expect(card).toBeVisible({ timeout: 20_000 });
      await expect(card).toContainText('Charla de noche con un título largo');
      await expect(card).toHaveAttribute('href', `/es/live/${id}`);
    });

    await test.step('the viewer reports from a sheet', async () => {
      await viewerPage.getByRole('button', { name: 'Más', exact: true }).click();
      await viewerPage
        .getByRole('dialog', { name: 'Más' })
        .getByRole('button', { name: 'Denunciar' })
        .click();
      const sheet = viewerPage.getByRole('dialog', { name: 'Denunciar directo' });
      await expect(sheet.getByLabel('Bloquear también a esta persona')).toBeVisible();
      await shot(viewerPage, 'viewer-report', PHONES[1]!);
      await sheet.getByRole('radio').last().check();
      await sheet.locator('form button[type="submit"]').click();
      await expect(sheet.getByText('Denuncia enviada.')).toBeVisible();
      await sheet.getByRole('button', { name: 'Cerrar' }).click();
      await expect(sheet).toBeHidden();
      // The Live went on behind it.
      await expect(layer(viewerPage)).toBeVisible();
    });

    // A person who asks, and a moderator who removes them: two more pages in the room. The asker
    // is new, so that the comments of the viewer above and what is asked here are not counted on
    // one socket (5 in 10 seconds are allowed for both together).
    const victimPage = await swipePage(browser, base, victim, SIZES[0]!);
    await victimPage.goto(`/es/live/${id}`);
    await playing(victimPage);
    const modPage = await swipePage(browser, base, mate, SIZES[0]!);
    await modPage.goto(`/es/live/${id}`);
    await playing(modPage);
    const peopleButton = (page: Page) => page.getByRole('button', { name: /^Espectadores \(/ });
    const live = (page: Page) => page.locator('[data-live-question]');

    await test.step('a question goes from a viewer to the host, to the screen of everybody, and ends', async () => {
      const ask = async (words: string) => {
        await victimPage.getByRole('button', { name: 'Hacer una pregunta' }).click();
        const sheet = victimPage.getByRole('dialog', { name: 'Hacer una pregunta' });
        await expect(sheet.getByRole('textbox')).toBeFocused();
        await sheet.getByRole('textbox').fill(words);
        await sheet.getByRole('button', { name: 'Enviar', exact: true }).click();
        // Said when the room had no objection; the sheet goes with it.
        await expect(victimPage.getByText('Pregunta enviada').last()).toBeVisible();
        await expect(sheet).toBeHidden();
      };
      await ask('¿Desde qué ciudad nos hablas?');
      // Only the host gets it: the dot has its name and nobody else's page shows it.
      await expect(peopleButton(hostPage)).toHaveAttribute('aria-label', /1 pregunta/);
      await expect(live(viewerPage)).toHaveCount(0);
      await peopleButton(hostPage).click();
      const sheet = hostPage.getByRole('dialog', { name: /^Espectadores \(/ });
      await sheet
        .getByRole('button', { name: `Mostrar la pregunta de ${victim.username}` })
        .click();
      for (const page of [hostPage, viewerPage, victimPage]) {
        await expect(live(page)).toContainText('¿Desde qué ciudad nos hablas?');
      }
      await shot(hostPage, 'host-question', PHONES[0]!);
      await hostPage.keyboard.press('Escape');
      await expect(sheet).toBeHidden();
      await live(hostPage).getByRole('button', { name: 'Hecho' }).click();
      for (const page of [hostPage, viewerPage, victimPage])
        await expect(live(page)).toHaveCount(0);
      await expect(peopleButton(hostPage)).not.toHaveAttribute('aria-label', /pregunta/);
    });

    await test.step('the host names a moderator, who sees who watches and removes a viewer', async () => {
      await peopleButton(hostPage).click();
      const sheet = hostPage.getByRole('dialog', { name: /^Espectadores \(/ });
      await sheet.getByRole('button', { name: `Opciones de ${mate.username}` }).click();
      await sheet.getByRole('button', { name: `Hacer a ${mate.username} moderador` }).click();
      await expect(modPage.getByText('Ahora eres moderador')).toBeVisible();
      await sheet.getByRole('button', { name: `Opciones de ${mate.username}` }).click();
      await expect(
        sheet.getByRole('button', { name: `Quitar a ${mate.username} como moderador` }),
      ).toBeVisible();
      await hostPage.keyboard.press('Escape');
      await expect(
        sheet.getByRole('button', { name: `Quitar a ${mate.username} como moderador` }),
      ).toHaveCount(0);
      await expect(sheet).toBeVisible();
      await hostPage.keyboard.press('Escape');
      await expect(sheet).toBeHidden();
      // At most five buttons for a moderator, and the viewers sheet is one of them.
      const buttons = await modPage.locator('[data-live-controls] button').count();
      expect(buttons).toBeLessThanOrEqual(5);
      await expect(peopleButton(modPage)).toBeVisible();
      // The viewer's comment is a button for the moderator, with two buttons under it.
      await viewerPage.getByLabel('Escribe un comentario…').fill('Un comentario para moderar');
      await viewerPage.getByRole('button', { name: 'Enviar', exact: true }).click();
      await modPage.getByRole('button', { name: /Un comentario para moderar/ }).click();
      await expect(modPage.getByRole('button', { name: 'Denunciar', exact: true })).toBeVisible();
      await expect(modPage.getByRole('button', { name: 'Expulsar', exact: true })).toBeVisible();
      await shot(modPage, 'moderator-comment', PHONES[0]!);

      // A question on screen goes with the person who asked it when a moderator removes them.
      await victimPage.getByRole('button', { name: 'Hacer una pregunta' }).click();
      const asking = victimPage.getByRole('dialog', { name: 'Hacer una pregunta' });
      await asking.getByRole('textbox').fill('¿Hasta cuándo sigues?');
      await asking.getByRole('button', { name: 'Enviar', exact: true }).click();
      await expect(asking).toBeHidden();
      await peopleButton(hostPage).click();
      await sheet
        .getByRole('button', { name: `Mostrar la pregunta de ${victim.username}` })
        .click();
      await expect(live(modPage)).toContainText('¿Hasta cuándo sigues?');
      await hostPage.keyboard.press('Escape');
      await expect(sheet).toBeHidden();

      await peopleButton(modPage).click();
      const list = modPage.getByRole('dialog', { name: /^Espectadores \(/ });
      // The moderator cannot remove another moderator, and has no block.
      await expect(list.getByRole('button', { name: `Expulsar a ${mate.username}` })).toHaveCount(
        0,
      );
      await expect(list.getByRole('button', { name: /bloquear/i })).toHaveCount(0);
      await list.getByRole('button', { name: `Expulsar a ${victim.username}` }).click();
      await expect(victimPage.getByText('Te han expulsado de este directo.')).toBeVisible();
      for (const page of [hostPage, viewerPage, modPage]) await expect(live(page)).toHaveCount(0);
      await modPage.keyboard.press('Escape');
      await expect(list).toBeHidden();
    });

    await test.step('Escape never ends the Live; the question does', async () => {
      await hostPage.keyboard.press('Escape');
      await expect(layer(hostPage)).toBeVisible();
      await hostPage.getByRole('button', { name: 'Finalizar directo' }).click();
      const sheet = hostPage.getByRole('dialog', { name: '¿Finalizar tu directo?' });
      await expect(sheet.getByRole('button', { name: 'Seguir en directo' })).toBeFocused();
      await shot(hostPage, 'host-end', PHONES[1]!);
      await hostPage.keyboard.press('Escape');
      await expect(sheet).toBeHidden();
      await expect(layer(viewerPage)).toBeVisible();
      const still = await request.get(`${API_URL}/swipe/live/${id}`, {
        headers: { Authorization: `Bearer ${viewer.token}` },
      });
      expect(still.status()).toBe(200);

      await hostPage.getByRole('button', { name: 'Finalizar directo' }).click();
      await sheet.getByRole('button', { name: 'Finalizar directo' }).click();
      await expect(
        hostPage.getByRole('heading', { name: 'Tu directo ha terminado' }),
      ).toBeFocused();
      await expect(
        viewerPage.getByRole('heading', { name: 'Este directo ha terminado.' }),
      ).toBeFocused();
      // The summary comes in under the ordinary page: the length, and "Hecho" in place of the way back.
      await expect(hostPage.getByRole('link', { name: 'Hecho' })).toBeVisible({ timeout: 20_000 });
      await expect(hostPage.getByRole('status').getByText('Duración')).toBeVisible();
      // Opened later by its host, the same page; the heading is the title of the page.
      const later = await hostPage.context().newPage();
      await later.goto(`/es/live/${id}`);
      await expect(later.getByRole('heading', { name: 'Tu directo ha terminado' })).toBeVisible();
      await expect(later.getByRole('status').getByText('Duración')).toBeVisible();
      await later.close();
      // The page that takes its place has the site around it again, and scrolls.
      await expect(hostPage.getByRole('banner')).toBeVisible();
      await expect(viewerPage.getByRole('banner')).toBeVisible();
      expect(await hostPage.evaluate(() => document.documentElement.style.overflow)).toBe('');
    });

    await test.step('the card in the chat says "Directo terminado" once the Live ended, with no link', async () => {
      // The open chat takes it from its next read: the page is neither reloaded nor scrolled.
      await expect(matePage.getByText('Directo terminado')).toBeVisible({ timeout: 20_000 });
      await expect(matePage.getByRole('link', { name: /Directo de .*, ver/ })).toHaveCount(0);
      await shot(matePage, 'chat-share-ended', PHONES[0]!);
    });
  } finally {
    await Promise.all(open.splice(0).map((context) => context.close()));
    closeBridges();
    await deleteNeoqlickUser(request, host);
    await deleteNeoqlickUser(request, viewer);
    await deleteNeoqlickUser(request, mate);
    await deleteNeoqlickUser(request, victim);
  }
});

test('a Live with no title starts with one tap and draws no empty line anywhere', async ({
  browser,
  request,
  baseURL,
}) => {
  test.setTimeout(120_000);
  const base = neoqlickUrl('swipe', baseURL);
  const host = await account(request, 'lvn');
  const viewer = await account(request, 'lvw');
  const headers = { Authorization: `Bearer ${host.token}` };
  let id = '';
  try {
    const hostPage = await swipePage(browser, base, host, PHONES[0]!);
    await hostPage.goto('/es/live/go');
    await playing(hostPage);
    // One tap: no title typed, no tick, nothing else asked.
    await hostPage.getByRole('button', { name: 'Empezar directo' }).click();
    await expect(hostPage.getByRole('button', { name: 'Finalizar directo' })).toBeVisible();
    // The room has no heading to draw, and is named by its host.
    await expect(hostPage.locator('[data-live-layer] h1')).toHaveCount(0);
    await expect(layer(hostPage)).toHaveAccessibleName(host.username);

    const list = await request.get(`${API_URL}/swipe/live`, { headers });
    const { items } = (await list.json()) as { items: { id: string; mine: boolean }[] };
    id = items.find((item) => item.mine)!.id;

    const viewerPage = await swipePage(browser, base, viewer, PHONES[0]!);
    await viewerPage.goto('/es/live');
    // The card shows the host and LIVE, and no empty paragraph.
    const card = viewerPage.locator(`a[href$="/live/${id}"]`);
    await expect(card).toContainText(host.username);
    await expect(card.locator('p')).toHaveCount(0);

    await card.click();
    await playing(viewerPage);
    await expect(viewerPage.locator('[data-live-layer] h1')).toHaveCount(0);
    await expect(layer(viewerPage)).toHaveAccessibleName(host.username);
    await shot(viewerPage, 'viewer-no-title', PHONES[0]!);
  } finally {
    if (id) await request.post(`${API_URL}/swipe/live/${id}/end`, { headers });
    await Promise.all(open.splice(0).map((context) => context.close()));
    closeBridges();
    await deleteNeoqlickUser(request, host);
    await deleteNeoqlickUser(request, viewer);
  }
});

test('a practice is seen by nobody, and "Go live" puts the same picture on air for everybody', async ({
  browser,
  request,
  baseURL,
}) => {
  test.setTimeout(180_000);
  const base = neoqlickUrl('swipe', baseURL);
  const host = await account(request, 'lvp');
  const viewer = await account(request, 'lvq');
  const headers = { Authorization: `Bearer ${host.token}` };
  let id = '';
  let viewerPage!: Page;
  try {
    const hostPage = await swipePage(browser, base, host, PHONES[0]!);
    await hostPage.goto('/es/live/go');
    await playing(hostPage);

    await test.step('the setup has turn camera, "More" and close, and "More" holds the practice', async () => {
      const row = hostPage.locator('[data-live-layer] h1').locator('..');
      await expect(row.getByRole('button')).toHaveCount(2);
      await expect(row.getByRole('button', { name: 'Más' })).toBeVisible();
      await hostPage.getByRole('button', { name: 'Más' }).click();
      const sheet = hostPage.getByRole('dialog', { name: 'Más' });
      await expect(sheet.getByRole('button', { name: 'Ensayo' })).toBeVisible();
      await hostPage.keyboard.press('Escape');
      await expect(sheet).toBeHidden();
      await expect(hostPage.getByRole('button', { name: 'Más' })).toBeFocused();
    });

    // The picture of the preview: the practice and the Live must keep this very element.
    await hostPage.locator('video').evaluate((video: HTMLVideoElement) => {
      Object.assign(video, { e2eMark: true });
    });

    await test.step('a practice says that nobody can see it, and has three buttons in its column and the close on top', async () => {
      await hostPage.getByRole('button', { name: 'Más' }).click();
      await hostPage
        .getByRole('dialog', { name: 'Más' })
        .getByRole('button', { name: 'Ensayo' })
        .click();
      // The browser's fake microphone beeps between silences and the machine may be slow: the line
      // may already say one of its other two things.
      await expect(hostPage.locator('[data-live-top] output')).toHaveText(
        /^(Nadie puede verte|Conexión débil|Sin sonido)$/,
      );
      await expect(hostPage.locator('[data-live-controls] button')).toHaveCount(3);
      // The close button on top is the one way out, and the red one is not there.
      await expect(hostPage.getByRole('button', { name: 'Terminar el ensayo' })).toBeVisible();
      await expect(hostPage.getByRole('button', { name: 'Finalizar directo' })).toHaveCount(0);
      // No LIVE, no viewers, no comment box.
      await expect(
        hostPage.locator('[data-live-top]').getByText('DIRECTO', { exact: true }),
      ).toHaveCount(0);
      await expect(hostPage.getByLabel('Escribe un comentario…')).toHaveCount(0);
      await expect(hostPage.getByRole('button', { name: 'Emitir en directo' })).toBeVisible();
      await checkLayout(hostPage, PHONES[0]!, 'the practice', 5);
      await shot(hostPage, 'practice', PHONES[0]!);
    });

    await test.step('a second page cannot see the practice', async () => {
      viewerPage = await swipePage(browser, base, viewer, PHONES[0]!);
      await viewerPage.goto('/es/live');
      await expect(viewerPage.getByText(host.username)).toHaveCount(0);
      const list = await request.get(`${API_URL}/swipe/live`, {
        headers: { Authorization: `Bearer ${viewer.token}` },
      });
      expect(((await list.json()) as { items: unknown[] }).items).toHaveLength(0);
    });

    await test.step('"Go live" is one tap: the sentence goes, and the picture is the same one', async () => {
      // The track and the time of the picture, the instant before the tap.
      await hostPage
        .locator('video')
        .first()
        .evaluate((video: HTMLVideoElement) => {
          Object.assign(window, {
            e2eTrack: (video.srcObject as MediaStream).getVideoTracks()[0]!.id,
            e2eTime: video.currentTime,
          });
        });
      await hostPage.getByRole('button', { name: 'Emitir en directo' }).click();
      await expect(hostPage.getByRole('button', { name: 'Finalizar directo' })).toBeVisible();
      await expect(hostPage.getByText('Nadie puede verte')).toHaveCount(0);
      await expect(hostPage.getByLabel('Escribe un comentario…')).toBeVisible();
      await expect(hostPage.getByRole('button', { name: 'Terminar el ensayo' })).toHaveCount(0);
      // The focus is in the room, not lost with the button that went.
      await expect(layer(hostPage)).toBeFocused();
      // The same element, the same track, and a picture that was never restarted.
      const same = await hostPage
        .locator('video')
        .first()
        .evaluate((video: HTMLVideoElement) => ({
          element: (video as unknown as { e2eMark?: boolean }).e2eMark === true,
          track: (video.srcObject as MediaStream).getVideoTracks()[0]!.id,
          advanced: video.currentTime >= (window as unknown as { e2eTime: number }).e2eTime,
        }));
      expect(same.element).toBe(true);
      expect(same.track).toBe(
        await hostPage.evaluate(() => (window as unknown as { e2eTrack: string }).e2eTrack),
      );
      expect(same.advanced).toBe(true);
      await playing(hostPage);
    });

    await test.step('the second page sees it now', async () => {
      const list = await request.get(`${API_URL}/swipe/live`, { headers });
      id = ((await list.json()) as { items: { id: string; mine: boolean }[] }).items.find(
        (item) => item.mine,
      )!.id;
      await viewerPage.goto('/es/live');
      const card = viewerPage.locator(`a[href$="/live/${id}"]`);
      await expect(card).toContainText(host.username);
      await card.click();
      await playing(viewerPage);
    });
  } finally {
    if (id) await request.post(`${API_URL}/swipe/live/${id}/end`, { headers });
    await Promise.all(open.splice(0).map((context) => context.close()));
    closeBridges();
    await deleteNeoqlickUser(request, host);
    await deleteNeoqlickUser(request, viewer);
  }
});

test('guests go on camera next to the host, are drawn in tiles at every size, and go off when the host says', async ({
  browser,
  request,
  baseURL,
}) => {
  test.setTimeout(360_000);
  const base = neoqlickUrl('swipe', baseURL);
  const host = await account(request, 'lgh');
  const first = await account(request, 'lga');
  const second = await account(request, 'lgb');
  const watcher = await account(request, 'lgw');
  const headers = { Authorization: `Bearer ${host.token}` };
  let id = '';
  try {
    const hostPage = await swipePage(browser, base, host, SIZES[1]!);
    await hostPage.goto('/es/live/go');
    await playing(hostPage);
    await hostPage.getByRole('button', { name: 'Empezar directo' }).click();
    await expect(hostPage.getByRole('button', { name: 'Finalizar directo' })).toBeVisible();
    const list = await request.get(`${API_URL}/swipe/live`, { headers });
    const { items } = (await list.json()) as { items: { id: string; mine: boolean }[] };
    id = items.find((item) => item.mine)!.id;

    const watcherPage = await swipePage(browser, base, watcher, SIZES[1]!);
    await watcherPage.goto(`/es/live/${id}`);
    await playing(watcherPage);

    const tile = tileOf;
    const tileMoves = moving;

    /** Asks from a new page, the host accepts, the guest reads the preview and goes on. */
    async function joins(who: Account, size: Size) {
      const page = await swipePage(browser, base, who, size);
      await page.goto(`/es/live/${id}`);
      await playing(page);
      // Nothing is asked until the viewer does: no camera, no sheet.
      await expect(page.getByRole('button', { name: 'Emitir en directo' })).toHaveCount(0);
      await page.getByRole('button', { name: 'Pedir unirme' }).click();
      await expect(page.getByRole('button', { name: 'Pedir unirme' })).toHaveAttribute(
        'aria-pressed',
        'true',
      );
      await expect(hostPage.getByText(who.username + ' quiere unirse')).toBeVisible();
      await hostPage.getByRole('button', { name: 'Aceptar', exact: true }).click();
      const go = page.getByRole('button', { name: 'Emitir en directo' });
      await expect(go).toBeEnabled({ timeout: 30_000 });
      await go.click();
      return page;
    }

    const onePage = await joins(first, SIZES[1]!);
    const twoPage = await joins(second, SIZES[1]!);

    await test.step('everybody sees the host and the two guests, each in a tile', async () => {
      for (const page of [hostPage, watcherPage, onePage, twoPage]) {
        await expect(page.locator('figure[data-slot]')).toHaveCount(3);
        await tileMoves(page, 0);
        await tileMoves(page, 1);
        await tileMoves(page, 2);
      }
      await expect(tile(watcherPage, 1)).toHaveAccessibleName(first.username);
      await expect(tile(watcherPage, 2)).toHaveAccessibleName(second.username);
      // A guest has no button over their own picture but the ones the section allows.
      await expect(onePage.getByRole('button', { name: 'Volver a mirar' })).toBeVisible();
      await expect(watcherPage.getByRole('button', { name: 'Pedir unirme' })).toBeVisible();
    });

    await test.step('every size draws 2, 3 and 4 pictures with nothing over a control', async () => {
      for (const size of SIZES) {
        for (const [who, page] of [
          ['host', hostPage],
          ['viewer', watcherPage],
          ['guest', onePage],
        ] as const) {
          await resize(page, size);
          const at = `${who} at ${size.width}x${size.height}`;
          const tiles = await page.evaluate(() => {
            const root = document.querySelector('[data-live-layer]')!;
            const frame = root.querySelector('[data-live-frame]')!.getBoundingClientRect();
            return {
              scrolled: [window.scrollX, window.scrollY],
              frame: { left: frame.left, top: frame.top, width: frame.width, height: frame.height },
              tiles: [...root.querySelectorAll('figure[data-slot]')].map((element) => {
                const r = element.getBoundingClientRect();
                return { left: r.left, top: r.top, width: r.width, height: r.height };
              }),
            };
          });
          expect(tiles.scrolled, `${at}: no scroll`).toEqual([0, 0]);
          expect(tiles.tiles, at).toHaveLength(3);
          for (const [index, one] of tiles.tiles.entries()) {
            expect(one.width, at).toBeGreaterThan(80);
            expect(one.height, at).toBeGreaterThan(80);
            expect(one.left, at).toBeGreaterThanOrEqual(tiles.frame.left - 0.5);
            expect(one.left + one.width, at).toBeLessThanOrEqual(
              tiles.frame.left + tiles.frame.width + 0.5,
            );
            expect(one.top, at).toBeGreaterThanOrEqual(tiles.frame.top - 0.5);
            expect(one.top + one.height, at).toBeLessThanOrEqual(
              tiles.frame.top + tiles.frame.height + 0.5,
            );
            for (const other of tiles.tiles.slice(index + 1)) {
              const apart =
                one.left + one.width <= other.left + 0.5 ||
                other.left + other.width <= one.left + 0.5 ||
                one.top + one.height <= other.top + 0.5 ||
                other.top + other.height <= one.top + 0.5;
              expect(apart, `${at}: tiles do not overlap`).toBe(true);
            }
          }
          // The division of the place: the host on the left at full height with the guests one above
          // the other on a phone held upright; the host across the top with the guests under it on a
          // wide screen.
          const [first, second, third] = tiles.tiles as [Rect, Rect, Rect];
          if (PHONES.includes(size)) {
            expect(first.left, at).toBeCloseTo(tiles.frame.left, 0);
            expect(first.height, at).toBeCloseTo(tiles.frame.height, 0);
            expect(second.left, at).toBeGreaterThanOrEqual(first.left + first.width);
            expect(third.left, at).toBeCloseTo(second.left, 0);
            expect(third.top, at).toBeGreaterThan(second.top);
            // The pictures have a place of their own: nothing but a name is over them.
            await nothingOverPictures(page, at);
          } else {
            expect(first.width, at).toBeCloseTo(tiles.frame.width, 0);
            expect(second.top, at).toBeGreaterThanOrEqual(first.top + first.height);
            expect(third.left, at).toBeGreaterThanOrEqual(second.left + second.width);
          }
          // The controls: 44 px, on screen, none over another.
          await checkControls(page, size, at, who === 'guest' ? 6 : 3);
          if (who === 'host') await tapEveryGuest(page, size, at);
          await shot(page, `guests-${who}`, size);
        }
      }
      await resize(hostPage, SIZES[1]!);
    });

    await test.step('a comment, ten comments and a request do not move a picture', async () => {
      const asker = await account(request, 'lgq');
      try {
        let sentAt = 0;
        for (const [index, size] of PHONES.entries()) {
          for (const page of [hostPage, watcherPage, onePage]) await resize(page, size);
          const before = await tileBoxes([hostPage, watcherPage, onePage]);
          // Two people write five each: more than five in ten seconds from one is refused as spam.
          await hostPage.waitForTimeout(Math.max(0, sentAt + 11_000 - Date.now()));
          for (let n = 1; n <= 10; n += 1) {
            const writer = n <= 5 ? watcherPage : twoPage;
            const text = `Comentario ${'abc'[index]}${n} con unas cuantas palabras para llenar la tira`;
            await writer.getByLabel('Escribe un comentario…').fill(text);
            await writer.getByRole('button', { name: 'Enviar', exact: true }).click();
            await expect(hostPage.getByText(text)).toBeAttached();
          }
          sentAt = Date.now();
          // A request: the host's line is over the strip and the pictures stay.
          const askerPage = await swipePage(browser, base, asker, size);
          await askerPage.goto(`/es/live/${id}`);
          await playing(askerPage);
          await askerPage.getByRole('button', { name: 'Pedir unirme' }).click();
          await expect(hostPage.getByText(asker.username + ' quiere unirse')).toBeVisible();
          expect(
            await tileBoxes([hostPage, watcherPage, onePage]),
            `at ${size.width}x${size.height}`,
          ).toEqual(before);
          await nothingOverPictures(
            hostPage,
            `the host with a request at ${size.width}x${size.height}`,
          );
          // The line of the request is in sight, whole, and is not over a picture.
          await expect(
            hostPage.getByRole('button', { name: 'Aceptar', exact: true }),
          ).toBeInViewport({ ratio: 1 });
          await askerPage.context().close();
          await expect(hostPage.getByText(asker.username + ' quiere unirse')).toBeHidden();
        }
      } finally {
        await deleteNeoqlickUser(request, asker);
      }
      await resize(hostPage, SIZES[1]!);
      await resize(watcherPage, SIZES[1]!);
      await resize(onePage, SIZES[1]!);
    });

    await test.step('a guest who loses the network and comes back keeps the place and the picture', async () => {
      // The chat is cut as a lost network does, and the browser is offline while the page recovers.
      await onePage.context().setOffline(true);
      chats.get(onePage)!.drop();
      await expect(onePage.getByText('Reconectando…')).toBeVisible({ timeout: 40_000 });
      await onePage.context().setOffline(false);
      await expect(onePage.getByText('Reconectando…')).toBeHidden({ timeout: 60_000 });
      // Still on camera: the ticket of the recovery said so, so the turn was not ended.
      await expect(onePage.getByRole('button', { name: 'Volver a mirar' })).toBeVisible();
      for (const page of [hostPage, watcherPage, twoPage]) {
        await expect(page.locator('figure[data-slot]')).toHaveCount(3, { timeout: 60_000 });
        await moving(page, 1);
      }
      await moving(onePage, 1);
    });

    await test.step('a third guest makes four pictures, two by two', async () => {
      const third = await account(request, 'lgc');
      try {
        const threePage = await joins(third, SIZES[1]!);
        await expect(hostPage.locator('figure[data-slot]')).toHaveCount(4);
        for (const size of [SIZES[0]!, WIDE[0]!, WIDE[1]!]) {
          await resize(hostPage, size);
          const boxes = await hostPage.locator('figure[data-slot]').evaluateAll((all) =>
            all.map((element) => {
              const r = element.getBoundingClientRect();
              return { left: r.left, top: r.top, width: r.width, height: r.height };
            }),
          );
          expect(new Set(boxes.map((box) => Math.round(box.left))).size, 'two columns').toBe(2);
          expect(new Set(boxes.map((box) => Math.round(box.top))).size, 'two rows').toBe(2);
          await shot(hostPage, 'guests-four', size);
        }
        await resize(hostPage, SIZES[1]!);
        await threePage.getByRole('button', { name: 'Volver a mirar' }).click();
        await expect(hostPage.locator('figure[data-slot]')).toHaveCount(3);
      } finally {
        await deleteNeoqlickUser(request, third);
      }
    });

    await test.step('the host takes a guest off camera: the picture goes for everybody and the guest is a viewer again', async () => {
      await tile(hostPage, 1).click();
      await hostPage.getByRole('button', { name: 'Quitar de cámara' }).click();
      for (const page of [hostPage, watcherPage, twoPage]) {
        await expect(page.locator('figure[data-slot]')).toHaveCount(2);
        await expect(tile(page, 1)).toHaveCount(0);
      }
      // The guest is a viewer again, as anybody else: the host and the guest who stays are drawn, there
      // are no controls of a guest, and they may ask.
      await expect(onePage.locator('figure[data-slot]')).toHaveCount(2);
      await expect(tile(onePage, 1)).toHaveCount(0);
      await expect(onePage.getByRole('button', { name: 'Volver a mirar' })).toHaveCount(0);
      await expect(onePage.getByRole('button', { name: 'Pedir unirme' })).toBeVisible();
      // The one who stays is still drawn and heard, and the host's picture goes on.
      await tileMoves(watcherPage, 0);
      await tileMoves(watcherPage, 2);
    });
  } finally {
    if (id) await request.post(`${API_URL}/swipe/live/${id}/end`, { headers });
    await Promise.all(open.splice(0).map((context) => context.close()));
    closeBridges();
    for (const user of [host, first, second, watcher]) await deleteNeoqlickUser(request, user);
  }
});

type Rect = { left: number; top: number; width: number; height: number };

/** The boxes of the tiles of each page, rounded: what must not change when the strip does. */
async function tileBoxes(pages: Page[]) {
  return Promise.all(
    pages.map((page) =>
      page.locator('figure[data-slot]').evaluateAll((all) =>
        all.map((element) => {
          const r = element.getBoundingClientRect();
          return [r.left, r.top, r.width, r.height].map(Math.round);
        }),
      ),
    ),
  );
}

/**
 * On a phone held upright with guests the pictures have a place of their own: the top bar, the row
 * of buttons, the comments and the box are all outside it, and no shade is drawn over it.
 */
async function nothingOverPictures(page: Page, at: string) {
  const found = await page.evaluate(() => {
    const root = document.querySelector('[data-live-layer]')!;
    const frame = root.querySelector('[data-live-frame]')!.getBoundingClientRect();
    const over = (element: Element) => {
      const r = element.getBoundingClientRect();
      return (
        r.width > 0 &&
        r.height > 0 &&
        Math.min(r.right, frame.right) - Math.max(r.left, frame.left) > 0.5 &&
        Math.min(r.bottom, frame.bottom) - Math.max(r.top, frame.top) > 0.5
      );
    };
    const chrome = root.querySelector('[data-live-top]')!.parentElement!;
    return {
      stage: root.getAttribute('data-stage'),
      covering: [
        ...root.querySelectorAll(
          '[data-live-top], [data-live-controls], [data-live-pin], ul, input, output, [data-live-top] *, [data-live-controls] *',
        ),
      ]
        .filter((element) => over(element))
        .map((element) => element.getAttribute('aria-label') ?? element.tagName),
      shade: [
        getComputedStyle(chrome, '::before').content,
        getComputedStyle(chrome, '::after').content,
      ],
    };
  });
  expect(found.stage, at).toBe('many');
  expect(found.covering, `${at}: nothing is over a picture`).toEqual([]);
  expect(found.shade, `${at}: no shade`).toEqual(['none', 'none']);
}

/** The host taps each guest's tile and gets "Off camera", whole, then it goes. */
async function tapEveryGuest(page: Page, size: Size, at: string) {
  for (const slot of [1, 2]) {
    const tile = page.locator(`figure[data-slot="${slot}"]`);
    await tile.click();
    const off = tile.getByRole('button', { name: 'Quitar de cámara' });
    await expect(off, `${at}: tap on tile ${slot}`).toBeVisible();
    const [button, around] = await Promise.all([off.boundingBox(), tile.boundingBox()]);
    expect(button!.height, `${at}: no taller than a target`).toBeLessThanOrEqual(48);
    const cut = await off.evaluate((element) => element.scrollWidth > element.clientWidth + 1);
    expect(cut, `${at}: the words are not cut`).toBe(false);
    expect(button!.x, at).toBeGreaterThanOrEqual(around!.x - 0.5);
    expect(button!.x + button!.width, at).toBeLessThanOrEqual(around!.x + around!.width + 0.5);
    expect(button!.y + button!.height, at).toBeLessThanOrEqual(size.height + 0.5);
    // The name is not beside it: the button is in its place.
    await expect(tile.getByRole('button', { name: /^lg[ab]_/ })).toHaveCount(0);
    await tile.click();
    await expect(off).toBeHidden();
  }
}

/** Every control of the layer is 44 px, on screen, and none is over another. */
async function checkControls(page: Page, size: Size, at: string, atLeast: number) {
  const controls = await page.evaluate(() =>
    [
      ...document.querySelectorAll(
        '[data-live-layer] button, [data-live-layer] a[href], [data-live-layer] input',
      ),
    ]
      .filter(
        (element) =>
          !element.closest('ul') &&
          !element.closest('dialog') &&
          // The name pill reaches 44 px with a hit area drawn around it.
          !element.matches('[class*="pill"]'),
      )
      .map((element) => {
        const { left, top, width, height } = element.getBoundingClientRect();
        return {
          name:
            element.getAttribute('aria-label') ?? element.textContent?.trim() ?? element.tagName,
          left,
          top,
          width,
          height,
        };
      })
      .filter((control) => control.width > 0 && control.height > 0),
  );
  expect(controls.length, at).toBeGreaterThanOrEqual(atLeast);
  for (const [index, one] of controls.entries()) {
    expect(one.height, `${at}: "${one.name}" is 44 px high`).toBeGreaterThanOrEqual(43.5);
    expect(one.left, `${at}: "${one.name}" is on screen`).toBeGreaterThanOrEqual(0);
    expect(one.left + one.width, at).toBeLessThanOrEqual(size.width + 0.5);
    expect(one.top, at).toBeGreaterThanOrEqual(0);
    expect(one.top + one.height, at).toBeLessThanOrEqual(size.height + 0.5);
    for (const other of controls.slice(index + 1)) {
      const apart =
        one.left + one.width <= other.left + 0.5 ||
        other.left + other.width <= one.left + 0.5 ||
        one.top + one.height <= other.top + 0.5 ||
        other.top + other.height <= one.top + 0.5;
      expect(apart, `${at}: "${one.name}" over "${other.name}"`).toBe(true);
    }
  }
}

/**
 * The keyboard of a phone, which a desktop browser does not have: the visible viewport gets shorter
 * by `px` while the layout stays, and says so with a `resize`, as Safari and Chrome do.
 */
async function setKeyboard(page: Page, px: number) {
  await page.evaluate((covered) => {
    const viewport = window.visualViewport!;
    Object.defineProperty(viewport, 'height', {
      configurable: true,
      get: () => window.innerHeight - covered,
    });
    viewport.dispatchEvent(new Event('resize'));
  }, px);
  await settle(page);
}

/**
 * The contrast of each text over the video against the lightest pixel of what is behind it, with a
 * white picture in the place of the video.
 */
async function contrastOverWhite(page: Page): Promise<{ name: string; contrast: number }[]> {
  const texts = await page.evaluate(() => {
    const root = document.querySelector('[data-live-layer]')!;
    const list = root.querySelector('ul')!.getBoundingClientRect();
    return (
      [
        ...root.querySelectorAll(
          'h1, li, li strong, input, [class*="hostName"], [class*="viewerPill"], [class*="pinText"]',
        ),
      ]
        .map((element) => {
          const { left, top, width, height } = element.getBoundingClientRect();
          const side = element.matches('input') ? 16 : 8;
          const cutTop = element.closest('ul') ? Math.max(top, list.top) : top;
          return {
            name: `${element.tagName} ${element.textContent?.slice(0, 20)}`,
            color: getComputedStyle(element).color,
            // Inside its own ground: the round corners are not behind the text.
            box: {
              x: left + side,
              y: cutTop + 4,
              width: width - 2 * side,
              height: top + height - cutTop - 8,
            },
          };
        })
        // A line that has scrolled out but for a sliver has no whole pixel to look at.
        .filter(({ box }) => box.width >= 1 && box.height >= 1)
    );
  });
  const style = await page.addStyleTag({
    content: `[data-live-frame] { background: #fff !important; } [data-live-frame] * { display: none !important; }
      [data-live-layer] * { color: transparent !important; text-shadow: none !important; }
      [data-live-layer] ::placeholder { color: transparent !important; }`,
  });
  const picture = (await page.screenshot({ animations: 'disabled' })).toString('base64');
  await style.evaluate((element: HTMLStyleElement) => element.remove());

  const blank = await page.context().newPage();
  const result = await blank.evaluate(
    async ({ source, items }) => {
      const image = new Image();
      image.src = `data:image/png;base64,${source}`;
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = image.width;
      canvas.height = image.height;
      const context = canvas.getContext('2d')!;
      context.drawImage(image, 0, 0);
      const light = ([r, g, b]: number[]) => {
        const part = (value: number) => {
          const c = value / 255;
          return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
        };
        return 0.2126 * part(r!) + 0.7152 * part(g!) + 0.0722 * part(b!);
      };
      return items.map(({ name, color, box }) => {
        const { data } = context.getImageData(box.x, box.y, box.width, box.height);
        let behind = 0;
        for (let i = 0; i < data.length; i += 4) {
          behind = Math.max(behind, light([data[i]!, data[i + 1]!, data[i + 2]!]));
        }
        const text = light(color.match(/[\d.]+/g)!.map(Number));
        return { name, contrast: (text + 0.05) / (behind + 0.05) };
      });
    },
    { source: picture, items: texts },
  );
  await blank.close();
  expect(result.length).toBeGreaterThan(6);
  return result;
}

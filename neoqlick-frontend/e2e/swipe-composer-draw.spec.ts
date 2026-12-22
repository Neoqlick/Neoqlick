import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { inShareOptions } from './composer-share';
import { testPng, uniquePng } from './images';
import { sql } from './osm';
import {
  API_URL,
  adminHeaders,
  chooseFile,
  createNeoqlickUser,
  deleteNeoqlickUser,
  neoqlickUrl,
  runTag,
  signIn,
} from './helpers';

/*
 * Drawing over a Flash: pen, marker, highlighter and eraser with a mouse and with a finger, undo,
 * the meter, leaving with strokes, and what the published picture and the sent overlay show. The
 * page is in Spanish; the strings are those of the composer's messages.
 */
test.use({
  launchOptions: { executablePath: process.env.E2E_CHROMIUM_PATH || undefined },
});

const SCREENS = [
  { name: '360', width: 360, height: 740 },
  { name: '390', width: 390, height: 844 },
  { name: 'desktop', width: 1280, height: 800 },
] as const;

const SHARE = { name: 'Compartir', exact: true } as const;

async function newUser(request: Parameters<typeof createNeoqlickUser>[0]) {
  const tag = runTag();
  const user = {
    name: 'draw',
    username: `drw_${tag}`,
    nickname: `drw_${tag}`,
    email: `e2e-composer-draw-${tag}@neoqlick.test`,
    password: `swipe-pass-${tag}-0`,
  };
  await createNeoqlickUser(request, user);
  return user;
}

async function enter(page: Page, user: { email: string; password: string }, base: string) {
  await signIn(page, user, '/es/swipe/deck');
  await page.goto('/es/create');
  await page.getByLabel(/Tengo 18 años o más/).check();
  await page.getByLabel(/Consiento que Neoqlick trate datos/).check();
  await page.getByRole('button', { name: 'Entrar' }).click();
  await expect(page.getByLabel(/Tengo 18 años o más/)).toBeHidden();
  await page.goto(`${base}/es/create`);
}

async function openEditor(page: Page, picture: number | Buffer) {
  await page.goto('/es/create');
  await chooseFile(page, {
    name: 'a.png',
    mimeType: 'image/png',
    buffer: typeof picture === 'number' ? testPng(picture, 720, 1280) : picture,
  });
  await expect(page.getByRole('button', { name: 'Dibujar' })).toBeVisible({ timeout: 15_000 });
}

const stage = (page: Page) => page.locator('dialog[open] div[class$="_stage"]');
const live = (page: Page) => page.locator('dialog[open] output[aria-live]');
const meterText = (page: Page) =>
  page.locator('dialog[open] meter').evaluate((m) => m.getAttribute('aria-valuetext'));

/** A point of the frame as fractions, in page coordinates. */
async function at(page: Page, fx: number, fy: number) {
  const box = (await stage(page).boundingBox())!;
  return { x: box.x + box.width * fx, y: box.y + box.height * fy };
}

/** A stroke with the mouse through these fractions of the frame. */
async function mouseStroke(page: Page, path: [number, number][]) {
  const first = await at(page, ...path[0]!);
  await page.mouse.move(first.x, first.y);
  await page.mouse.down();
  for (const [fx, fy] of path.slice(1)) {
    const next = await at(page, fx, fy);
    await page.mouse.move(next.x, next.y, { steps: 6 });
  }
  await page.mouse.up();
}

/** A stroke with a finger: real touch events from the browser's own input, not synthetic ones. */
async function fingerStroke(context: BrowserContext, page: Page, path: [number, number][]) {
  const cdp = await context.newCDPSession(page);
  const points = await Promise.all(path.map(([fx, fy]) => at(page, fx, fy)));
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', point?: { x: number; y: number }) =>
    cdp.send('Input.dispatchTouchEvent', {
      type,
      touchPoints: point ? [{ x: point.x, y: point.y }] : [],
    });
  await touch('touchStart', points[0]);
  for (const point of points.slice(1)) await touch('touchMove', point);
  await touch('touchEnd');
  await cdp.detach();
}

/** How many pixels of the drawing canvas have any ink. */
const ink = (page: Page) =>
  page.locator('dialog[open] canvas[class*="drawing"]').evaluate((element) => {
    const canvas = element as HTMLCanvasElement;
    const data = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data;
    let count = 0;
    for (let index = 3; index < data.length; index += 4) if (data[index]! > 0) count += 1;
    return count;
  });

async function pick(page: Page, name: string) {
  await page.getByRole('button', { name, exact: true }).click();
}

async function startDrawing(page: Page) {
  await page.getByRole('button', { name: 'Dibujar' }).click();
  await expect(page.getByRole('button', { name: 'Rotulador', exact: true })).toBeVisible();
}

/** A zigzag of horizontal passes down a band of the frame: a lot of ground in one stroke. */
function zigzag(from: number, to: number, passes: number): [number, number][] {
  const path: [number, number][] = [];
  for (let pass = 0; pass < passes; pass += 1) {
    const y = from + ((to - from) * pass) / (passes - 1);
    path.push(pass % 2 === 0 ? [0.04, y] : [0.96, y]);
    path.push(pass % 2 === 0 ? [0.96, y] : [0.04, y]);
  }
  return path;
}

/** A small picture of what the viewer shows, to tell two Flashes apart without a fixed colour. */
async function viewerPixels(page: Page): Promise<number[]> {
  const image = page.locator('img[class*="image"]');
  await expect(image).toBeVisible({ timeout: 20_000 });
  await expect
    .poll(() =>
      image.evaluate((element: HTMLImageElement) => element.complete && element.naturalWidth),
    )
    .toBeGreaterThan(0);
  return image.evaluate((element: HTMLImageElement) => {
    const canvas = document.createElement('canvas');
    canvas.width = 54;
    canvas.height = 96;
    const context = canvas.getContext('2d')!;
    context.drawImage(element, 0, 0, 54, 96);
    const data = context.getImageData(0, 0, 54, 96).data;
    const out: number[] = [];
    for (let at = 0; at < data.length; at += 4) out.push(data[at]! + data[at + 1]! + data[at + 2]!);
    return out;
  });
}

const differing = (a: number[], b: number[]) =>
  a.filter((value, position) => Math.abs(value - b[position]!) > 90).length;

/** Remembers what the upload carried, with the overlay as a data address, across the page change. */
async function recordUploads(page: Page) {
  await page.addInitScript(() => {
    const send = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.send = function (body) {
      if (body instanceof FormData) {
        const keys = [...body.keys()];
        const overlay = body.get('overlay');
        const sent = JSON.parse(sessionStorage.getItem('flashPosts') ?? '[]') as unknown[];
        sent.push(keys);
        sessionStorage.setItem('flashPosts', JSON.stringify(sent));
        if (overlay instanceof Blob) {
          const reader = new FileReader();
          reader.onload = () => sessionStorage.setItem('flashOverlay', String(reader.result));
          reader.readAsDataURL(overlay);
        }
      }
      return send.call(this, body);
    };
  });
}

const uploadsSent = async (page: Page) =>
  JSON.parse(
    (await page.evaluate(() => sessionStorage.getItem('flashPosts'))) ?? '[]',
  ) as string[][];

/** The sent overlay as a grid of alpha values, 108 by 192 (a tenth of its size). */
async function sentOverlay(page: Page): Promise<number[][]> {
  await expect
    .poll(() => page.evaluate(() => sessionStorage.getItem('flashOverlay') !== null))
    .toBe(true);
  return page.evaluate(async () => {
    const address = sessionStorage.getItem('flashOverlay')!;
    const image = new Image();
    image.src = address;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext('2d')!;
    context.drawImage(image, 0, 0);
    const rows: number[][] = [];
    for (let y = 0; y < 192; y += 1) {
      const row: number[] = [];
      for (let x = 0; x < 108; x += 1) {
        row.push(context.getImageData(x * 10 + 5, y * 10 + 5, 1, 1).data[3]!);
      }
      rows.push(row);
    }
    return rows;
  });
}

for (const screen of SCREENS) {
  test(`${screen.name}: a drawing with the mouse is undone, drawn again, published and seen in the viewer`, async ({
    browser,
    request,
    baseURL,
  }) => {
    test.setTimeout(180_000);
    const base = neoqlickUrl('swipe', baseURL);
    const user = await newUser(request);
    const context = await browser.newContext({
      baseURL: base,
      viewport: { width: screen.width, height: screen.height },
    });
    try {
      const page = await context.newPage();
      await recordUploads(page);
      await enter(page, user, base);

      // The same photo twice: first with nothing on it, then with a drawing.
      await openEditor(page, 3);
      await page.getByRole('button', { name: 'Siguiente' }).click();
      await page.getByRole('button', SHARE).click();
      await expect(page).toHaveURL(/\/es\/flash\/[0-9a-f-]{36}$/, { timeout: 60_000 });
      const plain = await viewerPixels(page);
      expect((await uploadsSent(page)).flat()).not.toContain('overlay');

      await openEditor(page, 3);
      await startDrawing(page);
      await pick(page, 'Rotulador');
      await pick(page, 'Grueso');
      await mouseStroke(page, [
        [0.1, 0.3],
        [0.5, 0.4],
        [0.9, 0.3],
      ]);
      await expect.poll(() => ink(page)).toBeGreaterThan(500);
      await expect(live(page)).toHaveText('Trazo añadido.');

      // Undo takes the stroke away, and the picture is clean again.
      await page.getByRole('button', { name: 'Deshacer' }).click();
      await expect.poll(() => ink(page)).toBe(0);
      await expect(page.getByRole('button', { name: 'Deshacer' })).toBeDisabled();

      await mouseStroke(page, [
        [0.1, 0.3],
        [0.5, 0.4],
        [0.9, 0.3],
      ]);
      await mouseStroke(page, [
        [0.2, 0.6],
        [0.8, 0.65],
      ]);
      await expect.poll(() => ink(page)).toBeGreaterThan(500);
      await page.getByRole('button', { name: 'Hecho' }).click();

      await page.getByRole('button', { name: 'Siguiente' }).click();
      // A drawing has no text of its own: nothing fills the description.
      await inShareOptions(page, async () => {
        await expect(page.getByLabel(/Describe tu Flash/)).toHaveValue('');
      });
      await page.getByRole('button', SHARE).click();
      await expect(page).toHaveURL(/\/es\/flash\/[0-9a-f-]{36}$/, { timeout: 60_000 });
      const sent = await uploadsSent(page);
      expect(sent).toHaveLength(2);
      // The overlay went, and no texts: only text boxes make them.
      expect(sent[1]).toContain('overlay');
      expect(sent[1]).not.toContain('texts');

      const drawn = await viewerPixels(page);
      // Two thick strokes of 36 px of the 1080 frame change a tenth of the picture or so; the same
      // photo without them changes none.
      expect(differing(plain, drawn)).toBeGreaterThan(80);
    } finally {
      await context.close();
      await deleteNeoqlickUser(request, user);
    }
  });
}

test('a drawing with a finger (real touch events) is made, undone and published', async ({
  browser,
  request,
  baseURL,
}) => {
  test.setTimeout(150_000);
  const base = neoqlickUrl('swipe', baseURL);
  const user = await newUser(request);
  const context = await browser.newContext({
    baseURL: base,
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });
  try {
    const page = await context.newPage();
    await recordUploads(page);
    await enter(page, user, base);
    await openEditor(page, 7);
    await startDrawing(page);
    // The frame takes no scroll or zoom of its own under a finger while drawing.
    await expect(stage(page)).toHaveCSS('touch-action', 'none');
    await pick(page, 'Rotulador');
    await pick(page, 'Grueso');
    await fingerStroke(context, page, [
      [0.15, 0.25],
      [0.4, 0.35],
      [0.7, 0.3],
      [0.85, 0.5],
    ]);
    await expect.poll(() => ink(page)).toBeGreaterThan(500);
    await expect(live(page)).toHaveText('Trazo añadido.');
    const one = await ink(page);

    await fingerStroke(context, page, [
      [0.2, 0.7],
      [0.8, 0.72],
    ]);
    await expect.poll(() => ink(page)).toBeGreaterThan(one);
    await page.getByRole('button', { name: 'Deshacer' }).click();
    await expect.poll(() => ink(page)).toBe(one);
    await page.getByRole('button', { name: 'Hecho' }).click();

    await page.getByRole('button', { name: 'Siguiente' }).click();
    await page.getByRole('button', SHARE).click();
    await expect(page).toHaveURL(/\/es\/flash\/[0-9a-f-]{36}$/, { timeout: 60_000 });
    expect((await uploadsSent(page))[0]).toContain('overlay');
  } finally {
    await context.close();
    await deleteNeoqlickUser(request, user);
  }
});

test('the highlighter does not count until it is drawn twice, and a stroke that goes over blocks Next until it is undone', async ({
  browser,
  request,
  baseURL,
}) => {
  test.setTimeout(150_000);
  const base = neoqlickUrl('swipe', baseURL);
  const user = await newUser(request);
  const context = await browser.newContext({
    baseURL: base,
    viewport: { width: 390, height: 844 },
  });
  try {
    const page = await context.newPage();
    let posts = 0;
    page.on('request', (one) => {
      if (one.method() === 'POST' && one.url().endsWith('/api/flash')) posts += 1;
    });
    await enter(page, user, base);
    await openEditor(page, 5);
    await startDrawing(page);
    const next = page.getByRole('button', { name: 'Siguiente' });
    const over = page.locator('dialog[open] output[data-kind="over"]');

    // One pass of the highlighter over half the frame is 40 % opaque: the API counts from 50 %.
    await pick(page, 'Marcador');
    await pick(page, 'Grueso');
    const band = zigzag(0.1, 0.62, 22);
    await mouseStroke(page, band);
    await expect.poll(() => meterText(page), { timeout: 10_000 }).toBe('0 %');
    // Painted twice it is 64 % opaque in the overlap, and that is covered: past the website's limit.
    await mouseStroke(page, band);
    await expect(over).toContainText('Cubres demasiado', { timeout: 10_000 });
    expect(Number.parseInt((await meterText(page))!, 10)).toBeGreaterThan(100);
    await page.getByRole('button', { name: 'Hecho' }).click();
    await expect(next).toHaveAttribute('aria-disabled', 'true');
    await next.click({ force: true });
    // Still in the editor, and nothing was sent.
    await expect(page.getByRole('button', { name: 'Dibujar' })).toBeVisible();
    expect(posts).toBe(0);

    // At the limit the pen starts nothing and says why; the eraser still works.
    await startDrawing(page);
    await pick(page, 'Bolígrafo');
    const before = await ink(page);
    await mouseStroke(page, [
      [0.3, 0.8],
      [0.7, 0.85],
    ]);
    await expect(live(page)).toContainText('No queda espacio para dibujar');
    expect(await ink(page)).toBe(before);
    await pick(page, 'Goma');
    await pick(page, 'Grueso');
    await mouseStroke(page, zigzag(0.1, 0.62, 22));
    await expect(live(page)).toHaveText('Borrado.');
    await expect.poll(() => ink(page)).toBeLessThan(before / 10);
    await expect(over).toBeHidden({ timeout: 10_000 });

    // Undo steps the erasing back, then the second pass, and the rest is allowed again.
    await page.getByRole('button', { name: 'Deshacer' }).click();
    await expect(over).toContainText('Cubres demasiado', { timeout: 10_000 });
    await page.getByRole('button', { name: 'Deshacer' }).click();
    await expect(over).toBeHidden({ timeout: 10_000 });
    await page.getByRole('button', { name: 'Hecho' }).click();
    await expect(next).not.toHaveAttribute('aria-disabled', 'true');
    await next.click();
    await page.getByRole('button', SHARE).click();
    await expect(page).toHaveURL(/\/es\/flash\/[0-9a-f-]{36}$/, { timeout: 60_000 });
    expect(posts).toBe(1);
  } finally {
    await context.close();
    await deleteNeoqlickUser(request, user);
  }
});

test('the drawing is under the text, and the eraser takes away the drawing and never the text', async ({
  browser,
  request,
  baseURL,
}) => {
  test.setTimeout(150_000);
  const base = neoqlickUrl('swipe', baseURL);
  const user = await newUser(request);
  const context = await browser.newContext({
    baseURL: base,
    viewport: { width: 390, height: 844 },
  });
  try {
    const page = await context.newPage();
    await recordUploads(page);
    await enter(page, user, base);
    await openEditor(page, 8);
    await page.getByRole('button', { name: 'Añadir texto' }).click();
    const layer = page.getByRole('region', { name: 'Editar texto', exact: true });
    await layer.getByRole('textbox', { name: 'Texto', exact: true }).fill('HOLA');
    await layer.getByRole('button', { name: 'Hecho' }).click();
    await expect(layer).toBeHidden();

    await startDrawing(page);
    // The text cannot be reached while drawing: a press on it draws.
    await pick(page, 'Rotulador');
    await pick(page, 'Grueso');
    await page.getByRole('button', { name: 'Coral', exact: true }).click();
    // A band across the frame at the height of the text (the text sits at 0.42).
    await mouseStroke(page, [
      [0.05, 0.42],
      [0.95, 0.42],
    ]);
    await expect.poll(() => ink(page)).toBeGreaterThan(500);
    // The eraser over the left part, and over the middle where the text is.
    await pick(page, 'Goma');
    await pick(page, 'Grueso');
    await mouseStroke(page, [
      [0.04, 0.42],
      [0.3, 0.42],
    ]);
    await mouseStroke(page, [
      [0.36, 0.42],
      [0.64, 0.42],
    ]);
    await page.getByRole('button', { name: 'Hecho' }).click();
    await page.getByRole('button', { name: 'Siguiente' }).click();
    await page.getByRole('button', SHARE).click();
    await expect(page).toHaveURL(/\/es\/flash\/[0-9a-f-]{36}$/, { timeout: 60_000 });

    const grid = await sentOverlay(page);
    // Rows 80 to 84 are the band of the stroke (y 0.42 of 192 rows is 80.6); columns are tenths of 1080.
    const row = 80;
    const cells = (from: number, to: number) => grid[row]!.slice(from, to);
    // Where the eraser went and nothing else is: transparent.
    expect(cells(6, 28).every((alpha) => alpha === 0)).toBe(true);
    // Where the stroke was left alone, to the right of the eraser: ink.
    expect(cells(76, 100).every((alpha) => alpha >= 250)).toBe(true);
    // In the middle the eraser also went over the text: the drawing is gone there and the text,
    // white, is still on the overlay, so some of its cells are covered and the cells around are not.
    const centre = grid.slice(74, 90).flatMap((cellsOfRow) => cellsOfRow.slice(38, 70));
    const covered = centre.filter((alpha) => alpha >= 128).length;
    expect(covered).toBeGreaterThan(10);
    expect(covered).toBeLessThan(centre.length * 0.7);
  } finally {
    await context.close();
    await deleteNeoqlickUser(request, user);
  }
});

test('a drawing erased to nothing is sent as a transparent overlay and the API accepts it', async ({
  browser,
  request,
  baseURL,
}) => {
  test.setTimeout(150_000);
  const base = neoqlickUrl('swipe', baseURL);
  const user = await newUser(request);
  const context = await browser.newContext({
    baseURL: base,
    viewport: { width: 390, height: 844 },
  });
  try {
    const page = await context.newPage();
    await recordUploads(page);
    await enter(page, user, base);
    await openEditor(page, 9);
    await startDrawing(page);
    await pick(page, 'Rotulador');
    await pick(page, 'Grueso');
    const path: [number, number][] = [
      [0.15, 0.3],
      [0.5, 0.4],
      [0.85, 0.3],
    ];
    await mouseStroke(page, path);
    await expect.poll(() => ink(page)).toBeGreaterThan(500);
    // The widest eraser over the same path takes all of it.
    await pick(page, 'Goma');
    await pick(page, 'Grueso');
    await mouseStroke(page, path);
    await expect.poll(() => ink(page)).toBe(0);
    await page.getByRole('button', { name: 'Hecho' }).click();

    await page.getByRole('button', { name: 'Siguiente' }).click();
    await page.getByRole('button', SHARE).click();
    await expect(page).toHaveURL(/\/es\/flash\/[0-9a-f-]{36}$/, { timeout: 60_000 });

    expect((await uploadsSent(page))[0]).toContain('overlay');
    const grid = await sentOverlay(page);
    expect(grid.flat().every((alpha) => alpha === 0)).toBe(true);
  } finally {
    await context.close();
    await deleteNeoqlickUser(request, user);
  }
});

test('leaving with strokes asks first, and keeping on keeps the strokes', async ({
  browser,
  request,
  baseURL,
}) => {
  test.setTimeout(120_000);
  const base = neoqlickUrl('swipe', baseURL);
  const user = await newUser(request);
  const context = await browser.newContext({
    baseURL: base,
    viewport: { width: 360, height: 740 },
  });
  try {
    const page = await context.newPage();
    await enter(page, user, base);
    await openEditor(page, 6);
    await startDrawing(page);
    await mouseStroke(page, [
      [0.2, 0.3],
      [0.7, 0.5],
    ]);
    await expect.poll(() => ink(page)).toBeGreaterThan(100);
    // Escape closes drawing mode first and keeps the strokes: it never closes the composer from there.
    await page.keyboard.press('Escape');
    await expect(page.getByRole('button', { name: 'Rotulador', exact: true })).toBeHidden();
    await expect(page.getByRole('dialog', { name: '¿Descartar este Flash?' })).toBeHidden();
    const before = await ink(page);
    expect(before).toBeGreaterThan(100);

    await page.getByRole('button', { name: 'Cerrar', exact: true }).first().click();
    const question = page.getByRole('dialog', { name: '¿Descartar este Flash?' });
    await expect(question).toBeVisible();
    await question.getByRole('button', { name: 'Seguir editando' }).click();
    await expect(question).toBeHidden();
    expect(await ink(page)).toBe(before);

    // Retake asks too, when the strokes are the only edit.
    await page.getByRole('button', { name: 'Repetir' }).click();
    await expect(question).toBeVisible();
    await question.getByRole('button', { name: 'Descartar' }).click();
    await expect(page.getByRole('button', { name: 'Galería' })).toBeVisible();
  } finally {
    await context.close();
    await deleteNeoqlickUser(request, user);
  }
});

test('a drawing on an image that was removed from Swipe is refused, and the strokes stay', async ({
  browser,
  request,
  baseURL,
}) => {
  test.setTimeout(180_000);
  const base = neoqlickUrl('swipe', baseURL);
  const user = await newUser(request);
  let blocked = '';
  const picture = uniquePng();
  const context = await browser.newContext({
    baseURL: base,
    viewport: { width: 390, height: 844 },
  });
  try {
    const page = await context.newPage();
    await enter(page, user, base);
    await openEditor(page, picture);
    await page.getByRole('button', { name: 'Siguiente' }).click();
    await page.getByRole('button', SHARE).click();
    await expect(page).toHaveURL(/\/es\/flash\/[0-9a-f-]{36}$/, { timeout: 60_000 });
    const id = new URL(page.url()).pathname.split('/').pop()!;
    blocked = sql(`select hash from swipe_flashes where id = '${id}'`);
    expect(blocked).toMatch(/^[0-9a-f]{16}$/);
    const removed = await request.post(`${API_URL}/admin/swipe/flashes/${id}/remove`, {
      headers: await adminHeaders(),
      data: { reason: 'e2e: blocked picture', blockImage: true },
    });
    expect(removed.status()).toBe(204);

    await openEditor(page, picture);
    await startDrawing(page);
    await pick(page, 'Rotulador');
    await mouseStroke(page, [
      [0.2, 0.3],
      [0.8, 0.5],
    ]);
    await page.getByRole('button', { name: 'Hecho' }).click();
    const before = await ink(page);
    await page.getByRole('button', { name: 'Siguiente' }).click();
    await page.getByRole('button', SHARE).click();
    await expect(page.locator('[role=alert]:not(#__next-route-announcer__)')).toContainText(
      'Esta imagen se retiró de Swipe',
      { timeout: 30_000 },
    );
    await expect(page).not.toHaveURL(/\/es\/flash\//);

    // Back to the editor: the drawing is as it was.
    await page.goBack();
    await expect.poll(() => ink(page)).toBe(before);
  } finally {
    await context.close();
    if (blocked) {
      await request.delete(`${API_URL}/admin/swipe/blocked-hashes/${blocked}`, {
        headers: await adminHeaders(),
      });
    }
    await deleteNeoqlickUser(request, user);
  }
});

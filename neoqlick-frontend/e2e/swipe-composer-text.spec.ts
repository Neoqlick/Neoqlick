import { expect, test, type Page } from '@playwright/test';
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
 * Text, emoji and time over a Flash: add, move, delete, the meter, leaving with edits, and what the
 * published picture shows. The page is in Spanish; the strings are those of the composer's messages.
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
    name: 'text',
    username: `txt_${tag}`,
    nickname: `txt_${tag}`,
    email: `e2e-composer-text-${tag}@neoqlick.test`,
    password: `swipe-pass-${tag}-0`,
  };
  await createNeoqlickUser(request, user);
  return user;
}

/** Signs in, accepts the adult gate and opens the editor with a photo from the gallery. */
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
  await expect(page.getByRole('button', { name: 'Añadir texto' })).toBeVisible({ timeout: 15_000 });
}

const elements = (page: Page) => page.locator('dialog[open] [data-element-id]');

async function addText(page: Page, text: string) {
  await page.getByRole('button', { name: 'Añadir texto' }).click();
  const layer = page.getByRole('region', { name: 'Editar texto', exact: true });
  await layer.getByRole('textbox', { name: 'Texto', exact: true }).fill(text);
  await layer.getByRole('button', { name: 'Hecho' }).click();
  await expect(layer).toBeHidden();
}

async function addEmoji(page: Page) {
  await page.getByRole('button', { name: 'Añadir una pegatina' }).click();
  const tray = page.getByRole('region', { name: 'Pegatinas', exact: true });
  // The first fieldset holds the categories, the second the emoji of the one open.
  await tray.locator('fieldset').nth(1).locator('button').first().click();
  await expect(tray).toBeHidden();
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
  a.filter((value, at) => Math.abs(value - b[at]!) > 90).length;

for (const screen of SCREENS) {
  test(`${screen.name}: a text and an emoji are published and the viewer shows them`, async ({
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
      // The upload is an XHR with a FormData and the page is replaced when it is done: each page
      // writes what the upload carried into sessionStorage, which outlives the replacement.
      await page.addInitScript(() => {
        const send = XMLHttpRequest.prototype.send;
        XMLHttpRequest.prototype.send = function (body) {
          if (body instanceof FormData) {
            const sent = JSON.parse(sessionStorage.getItem('flashPosts') ?? '[]') as unknown[];
            sent.push(
              [...body.entries()].map(([key, value]) => ({
                key,
                file: value instanceof File ? value.name : null,
                type: value instanceof File ? value.type : 'text',
                text: typeof value === 'string' ? value : null,
              })),
            );
            sessionStorage.setItem('flashPosts', JSON.stringify(sent));
          }
          return send.call(this, body);
        };
      });
      type Part = { key: string; file: string | null; type: string; text: string | null };
      const posts = async () =>
        JSON.parse(
          (await page.evaluate(() => sessionStorage.getItem('flashPosts'))) ?? '[]',
        ) as Part[][];
      await enter(page, user, base);

      // The same photo twice: first with nothing on it, then with a text and an emoji.
      await openEditor(page, 3);
      await page.getByRole('button', { name: 'Siguiente' }).click();
      await page.getByRole('button', SHARE).click();
      await expect(page).toHaveURL(/\/es\/flash\/[0-9a-f-]{36}$/, { timeout: 60_000 });
      const plain = await viewerPixels(page);
      // The first one is the plain shape: no overlay and no texts.
      expect((await posts()).flat().map((part) => part.key)).not.toContain('overlay');
      expect((await posts()).flat().map((part) => part.key)).not.toContain('texts');

      await openEditor(page, 3);
      await addText(page, 'Hola Neoqlick');
      await expect(elements(page)).toHaveCount(1);
      await addEmoji(page);
      await expect(elements(page)).toHaveCount(2);
      await page.getByRole('button', { name: 'Siguiente' }).click();
      // The description is filled from the text, until the person writes their own.
      await inShareOptions(page, async () => {
        await expect(page.getByLabel(/Describe tu Flash/)).toHaveValue('Hola Neoqlick');
      });
      await page.getByRole('button', SHARE).click();
      await expect(page).toHaveURL(/\/es\/flash\/[0-9a-f-]{36}$/, { timeout: 60_000 });
      const sent = await posts();
      expect(sent).toHaveLength(2);
      // The second photo went with the overlay as a PNG and the texts as one JSON array.
      expect(sent[1]).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ key: 'overlay', file: 'overlay.png', type: 'image/png' }),
          expect.objectContaining({ key: 'texts', text: '["Hola Neoqlick"]' }),
        ]),
      );

      const drawn = await viewerPixels(page);
      // A text of 64 px and an emoji of 128 px on a 1080 px frame change a few hundredths of the
      // picture, and the same photo without them changes none.
      expect(differing(plain, drawn)).toBeGreaterThan(15);
      // The text sits a little above the middle: the change is there.
      const band = (pixels: number[]) => pixels.slice(54 * 34, 54 * 52);
      expect(differing(band(plain), band(drawn))).toBeGreaterThan(8);
    } finally {
      await context.close();
      await deleteNeoqlickUser(request, user);
    }
  });
}

test('an element is moved with the keyboard, dragged to the trash, and undo brings it back', async ({
  browser,
  request,
  baseURL,
}) => {
  test.setTimeout(120_000);
  const base = neoqlickUrl('swipe', baseURL);
  const user = await newUser(request);
  const context = await browser.newContext({
    baseURL: base,
    viewport: { width: 390, height: 844 },
  });
  try {
    const page = await context.newPage();
    await enter(page, user, base);
    await openEditor(page, 4);
    await addText(page, 'Mover');
    const item = elements(page).first();
    // The focus is on the new element: arrows move it a hundredth of the frame.
    await expect(item).toBeFocused();
    const left = () => item.evaluate((element) => (element as HTMLElement).style.left);
    const before = await left();
    for (let press = 0; press < 5; press += 1) await page.keyboard.press('ArrowRight');
    expect(await left()).not.toBe(before);
    // Several presses in a row are one step: one undo is back where it began.
    await page.getByRole('button', { name: 'Deshacer' }).click();
    expect(await left()).toBe(before);

    // Scaled down to the least, the element is still as easy to grab: 44 px across on the screen.
    await item.focus();
    for (let press = 0; press < 16; press += 1) await page.keyboard.press('-');
    const tiny = (await item.boundingBox())!;
    expect(tiny.width).toBeLessThan(44);
    const centre = { x: tiny.x + tiny.width / 2, y: tiny.y + tiny.height / 2 };
    const grabbed = (dx: number, dy: number) =>
      page.evaluate(
        ([x, y]) => Boolean(document.elementFromPoint(x!, y!)?.closest('[data-element-id]')),
        [centre.x + dx, centre.y + dy],
      );
    expect(await grabbed(20, 0)).toBe(true);
    expect(await grabbed(0, 20)).toBe(true);
    expect(await grabbed(-20, 0)).toBe(true);
    expect(await grabbed(32, 0)).toBe(false);
    await page.getByRole('button', { name: 'Deshacer' }).click();
    await expect
      .poll(() => item.evaluate((element) => element.style.transform))
      .toContain('scale(1)');

    // Dragged onto the trash circle: gone, and undo puts it back.
    const box = (await item.boundingBox())!;
    const stage = (await page.locator('dialog[open] [class*="stage"]').boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(stage.x + stage.width / 2, stage.y + stage.height * 0.5, { steps: 6 });
    await page.mouse.move(stage.x + stage.width / 2, stage.y + stage.height * 0.9, { steps: 8 });
    await expect(page.locator('dialog[open] [data-over="true"]')).toBeVisible();
    await page.mouse.up();
    await expect(elements(page)).toHaveCount(0);
    await page.getByRole('button', { name: 'Deshacer' }).click();
    await expect(elements(page)).toHaveCount(1);

    // The Delete key removes the selected element too.
    await elements(page).first().focus();
    await page.keyboard.press('Delete');
    await expect(elements(page)).toHaveCount(0);
  } finally {
    await context.close();
    await deleteNeoqlickUser(request, user);
  }
});

test('the meter stops a Flash that covers too much, and publishing goes on once it is undone', async ({
  browser,
  request,
  baseURL,
}) => {
  test.setTimeout(120_000);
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

    // A long text on a solid background covers about two fifths of the frame.
    await page.getByRole('button', { name: 'Añadir texto' }).click();
    const layer = page.getByRole('region', { name: 'Editar texto', exact: true });
    await layer.getByRole('textbox', { name: 'Texto', exact: true }).fill('M'.repeat(200));
    await layer.getByRole('button', { name: 'Sólido' }).click();
    await layer.getByRole('button', { name: 'Hecho' }).click();

    const next = page.getByRole('button', { name: 'Siguiente' });
    await expect(page.locator('dialog[open] output[data-kind="over"]')).toContainText(
      'Cubres demasiado',
      { timeout: 10_000 },
    );
    await expect(next).toHaveAttribute('aria-disabled', 'true');
    // The button says it is not available (aria-disabled), so the click is forced past that check.
    await next.click({ force: true });
    // Still in the editor: no share step, and nothing was sent.
    await expect(page.getByRole('button', { name: 'Añadir texto' })).toBeVisible();
    expect(posts).toBe(0);
    await expect(page.getByRole('region', { name: 'Editar texto', exact: true })).toBeHidden();

    await page.getByRole('button', { name: 'Deshacer' }).click();
    await expect(page.locator('dialog[open] output[data-kind="over"]')).toBeHidden();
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

test('leaving with a text asks first, and keeping on keeps the text', async ({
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
    await addText(page, 'No lo pierdas');
    await page.getByRole('button', { name: 'Cerrar', exact: true }).first().click();
    const question = page.getByRole('dialog', { name: '¿Descartar este Flash?' });
    await expect(question).toBeVisible();
    await question.getByRole('button', { name: 'Seguir editando' }).click();
    await expect(question).toBeHidden();
    await expect(elements(page)).toHaveCount(1);

    // The same with Retake, and a text typed but not yet confirmed is kept by Escape.
    await page.getByRole('button', { name: 'Repetir' }).click();
    await expect(question).toBeVisible();
    await question.getByRole('button', { name: 'Seguir editando' }).click();
    await page.getByRole('button', { name: 'Añadir texto' }).click();
    await page.getByRole('textbox', { name: 'Texto', exact: true }).fill('Con Escape');
    await page.keyboard.press('Escape');
    await expect(elements(page)).toHaveCount(2);
  } finally {
    await context.close();
    await deleteNeoqlickUser(request, user);
  }
});

test('a text on an image that was removed from Swipe is refused, and the edits stay', async ({
  browser,
  request,
  baseURL,
}) => {
  test.setTimeout(180_000);
  const base = neoqlickUrl('swipe', baseURL);
  const user = await newUser(request);
  // The block outlives the Flash and the account, and a perceptual hash also refuses pictures that
  // look alike: the test lifts it again, so no later spec meets it.
  let blocked = '';
  // A removed image stays blocked: the picture is one no other spec or run has, and the block is
  // lifted again at the end.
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

    // A moderator removes it and blocks the picture: the fingerprint is of the source, before any crop.
    const removed = await request.post(`${API_URL}/admin/swipe/flashes/${id}/remove`, {
      headers: await adminHeaders(),
      data: { reason: 'e2e: blocked picture', blockImage: true },
    });
    expect(removed.status()).toBe(204);

    // The same photo with a text and an emoji drawn over it is the same picture to the API.
    await openEditor(page, picture);
    await addText(page, 'Otra vez');
    await addEmoji(page);
    await page.getByRole('button', { name: 'Siguiente' }).click();
    await page.getByRole('button', SHARE).click();
    await expect(page.locator('[role=alert]:not(#__next-route-announcer__)')).toContainText(
      'Esta imagen se retiró de Swipe',
      { timeout: 30_000 },
    );
    await expect(page).not.toHaveURL(/\/es\/flash\//);

    // Back to the editor: both elements are still there.
    await page.goBack();
    await expect(elements(page)).toHaveCount(2);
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

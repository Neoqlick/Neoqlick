import { expect, test, type Page } from '@playwright/test';
import { testPng } from './images';
import {
  chooseFile,
  createNeoqlickUser,
  deleteNeoqlickUser,
  neoqlickUrl,
  runTag,
  signIn,
} from './helpers';

/*
 * The drawing tools on phones, in the seven languages: the page never scrolls sideways, every
 * control is at least 44 px and none is cut off (unless a row that scrolls on purpose holds it), and
 * the tools never cover the frame that is drawn on. The names of the controls change with the
 * language, so they are found by where they are.
 */
test.use({
  launchOptions: { executablePath: process.env.E2E_CHROMIUM_PATH || undefined },
});

const LOCALES = ['en', 'es', 'fr', 'de', 'it', 'pt', 'pt-br'] as const;
const SCREENS = [
  { name: '360', width: 360, height: 740 },
  { name: '390', width: 390, height: 844 },
  { name: 'landscape-640', width: 640, height: 360 },
] as const;

async function measure(page: Page) {
  return page.evaluate(() => {
    const layer = document.querySelector('dialog[open]');
    const panel = layer?.querySelector<HTMLElement>('[class*="drawTools"]');
    const stage = layer?.querySelector<HTMLElement>('div[class$="_stage"]');
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const controls = [...(panel?.querySelectorAll<HTMLElement>('button') ?? [])].map((element) => {
      const box = element.getBoundingClientRect();
      let scrollsX = false;
      for (let at = element.parentElement; at && at !== layer; at = at.parentElement) {
        const style = getComputedStyle(at);
        if (/(auto|scroll)/.test(style.overflowX) && at.scrollWidth > at.clientWidth) {
          scrollsX = true;
        }
      }
      return {
        label: element.getAttribute('aria-label') || element.textContent?.trim() || 'button',
        width: Math.round(box.width),
        height: Math.round(box.height),
        outside:
          (!scrollsX && (box.left < -0.5 || box.right > vw + 0.5)) ||
          box.top < -0.5 ||
          box.bottom > vh + 0.5,
      };
    });
    const hint = panel?.querySelector('p:not(.visually-hidden)');
    return {
      sideways: document.documentElement.scrollWidth - vw,
      controls,
      hintWraps: hint
        ? hint.getBoundingClientRect().height > parseFloat(getComputedStyle(hint).lineHeight) * 1.6
        : null,
      // How much of the frame the tools cover (both sides must overlap: beside it is not on it).
      overlap:
        panel && stage
          ? (() => {
              const a = stage.getBoundingClientRect();
              const b = panel.getBoundingClientRect();
              const across = Math.min(a.right, b.right) - Math.max(a.left, b.left);
              const down = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
              return across > 0 && down > 0 ? across * down : 0;
            })()
          : null,
    };
  });
}

test('the drawing tools fit the phone in every language', async ({ browser, request, baseURL }) => {
  test.setTimeout(900_000);
  const base = neoqlickUrl('swipe', baseURL);
  const tag = runTag();
  const user = {
    name: 'drawlay',
    username: `dl_${tag}`,
    nickname: `dl_${tag}`,
    email: `e2e-composer-draw-layout-${tag}@neoqlick.test`,
    password: `swipe-pass-${tag}-0`,
  };
  await createNeoqlickUser(request, user);
  const problems: string[] = [];
  const context = await browser.newContext({ baseURL: base });
  try {
    const page = await context.newPage();
    await signIn(page, user, '/es/swipe/deck');
    await page.goto('/es/create');
    await page.getByLabel(/Tengo 18 años o más/).check();
    await page.getByLabel(/Consiento que Neoqlick trate datos/).check();
    await page.getByRole('button', { name: 'Entrar' }).click();
    await expect(page.getByLabel(/Tengo 18 años o más/)).toBeHidden();

    for (const screen of SCREENS) {
      await page.setViewportSize({ width: screen.width, height: screen.height });
      for (const locale of LOCALES) {
        const where = `${locale} ${screen.name}`;
        await page.goto(`/${locale}/create`);
        await chooseFile(page, {
          name: 'a.png',
          mimeType: 'image/png',
          buffer: testPng(13, 720, 1280),
        });
        const tools = page.locator('dialog[open] [class*="toolsBar"] button');
        await expect(tools.first()).toBeVisible({ timeout: 15_000 });
        // Draw is the fourth of the editor's tools: Text, Sticker, Adjust, Draw, Undo.
        await tools.nth(3).click();
        await expect(page.locator('dialog[open] [class*="drawTools"]')).toBeVisible();
        await page.waitForTimeout(200);
        const result = await measure(page);
        if (result.sideways > 0) problems.push(`${where}: scrolls sideways by ${result.sideways}`);
        expect(result.controls.length, `${where}: controls found`).toBe(4 + 12 + 3 + 2);
        for (const control of result.controls) {
          if (control.height < 43.5 || control.width < 43.5) {
            problems.push(`${where}: "${control.label}" is ${control.width}x${control.height}`);
          }
          if (control.outside) problems.push(`${where}: "${control.label}" is cut off`);
        }
        if (result.hintWraps) problems.push(`${where}: the hint wraps`);
        if (result.overlap !== null && result.overlap > 1) {
          problems.push(`${where}: the tools cover ${Math.round(result.overlap)} px² of the frame`);
        }
      }
    }
    expect(problems).toEqual([]);
  } finally {
    await context.close();
    await deleteNeoqlickUser(request, user);
  }
});

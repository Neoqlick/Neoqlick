import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { testPng } from './images';
import {
  createNeoqlickUser,
  deleteNeoqlickUser,
  neoqlickUrl,
  runTag,
  signIn,
  chooseFile,
} from './helpers';

/*
 * The composer on phones in the seven languages: the page never scrolls sideways and no control is
 * cut off by the screen. With E2E_SHOTS_DIR set, every screen is also saved as a picture and the
 * sizes of the controls as a JSON file, for a person to look at.
 */
test.use({
  launchOptions: {
    executablePath: process.env.E2E_CHROMIUM_PATH || undefined,
    args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
  },
  permissions: ['camera'],
});

const LOCALES = ['en', 'es', 'fr', 'de', 'it', 'pt', 'pt-br'] as const;
const SCREENS = [
  { name: '360', width: 360, height: 740 },
  { name: '390', width: 390, height: 844 },
  { name: '430', width: 430, height: 932 },
  { name: 'landscape-844', width: 844, height: 390 },
  { name: 'landscape-640', width: 640, height: 360 },
] as const;

type Finding = {
  locale: string;
  screen: string;
  step: string;
  label: string;
  width: number;
  height: number;
  lines: number;
  outside: boolean;
  box: { left: number; top: number; right: number; bottom: number };
};

/** Every visible control of the composer: its size, whether its text wraps, whether the screen cuts it. */
async function measure(page: Page) {
  return page.evaluate(() => {
    const layer = document.querySelector('dialog[open]');
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const items = [
      ...(layer?.querySelectorAll<HTMLElement>('button, a[href], input:not([type=hidden])') ?? []),
    ].filter((element) => {
      const box = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      return (
        box.width > 0 &&
        box.height > 0 &&
        style.visibility !== 'hidden' &&
        !element.closest('[aria-hidden=true]:not(video)') &&
        !element.classList.contains('visually-hidden')
      );
    });
    const frameBox = (
      layer?.querySelector('canvas')?.parentElement ?? layer?.querySelector('video')
    )?.getBoundingClientRect();
    const row = layer?.querySelector<HTMLElement>('fieldset');
    // A button whose label changes with its state (Crop, Done) is no toggle: no aria-pressed.
    const pressedPills = [...(layer?.querySelectorAll('button[aria-pressed]') ?? [])]
      .filter((element) => !element.closest('fieldset') && !element.getAttribute('aria-label'))
      .map((element) => element.textContent?.trim() ?? '');
    return {
      vh,
      pressedPills,
      frame: frameBox
        ? { top: frameBox.top, bottom: frameBox.bottom, left: frameBox.left, right: frameBox.right }
        : null,
      strip: row
        ? {
            scrolls: row.scrollWidth > row.clientWidth + 1,
            fadeEnd: row.dataset.fadeEnd,
            fadeStart: row.dataset.fadeStart,
          }
        : null,
      sideways: document.documentElement.scrollWidth - vw,
      bodySideways: document.body.scrollWidth - vw,
      controls: items.map((element) => {
        const box = element.getBoundingClientRect();
        // Lines of text only: an icon beside the words sits at its own height.
        const tops = new Set<number>();
        const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          if (!node.textContent?.trim()) continue;
          const range = document.createRange();
          range.selectNodeContents(node);
          for (const rect of range.getClientRects()) tops.add(Math.round(rect.top));
        }
        const lines = tops.size;
        return {
          label:
            element.getAttribute('aria-label') ||
            element.textContent?.trim().slice(0, 40) ||
            element.tagName,
          width: Math.round(box.width),
          height: Math.round(box.height),
          box: { left: box.left, top: box.top, right: box.right, bottom: box.bottom },
          lines,
          // Cut off by the screen, unless a parent that scrolls on purpose (the filter row sideways,
          // the cropper up and down) is what hides the rest. The share step's controls are never
          // excused: what must be read before publishing is not behind a scroll.
          outside: (() => {
            const left = box.left < -0.5 || box.right > vw + 0.5;
            const up = box.top < -0.5 || box.bottom > vh + 0.5;
            let scrollsX = false;
            let scrollsY = false;
            for (let at = element.parentElement; at; at = at.parentElement) {
              const style = getComputedStyle(at);
              if (/(auto|scroll)/.test(style.overflowX) && at.scrollWidth > at.clientWidth) {
                scrollsX = true;
              }
              if (/(auto|scroll)/.test(style.overflowY) && at.scrollHeight > at.clientHeight) {
                if (at.querySelector('button[aria-haspopup=dialog]')) return true;
                scrollsY = true;
              }
              if (at === layer) break;
            }
            return (left && !scrollsX) || (up && !scrollsY);
          })(),
        };
      }),
    };
  });
}

test('the three screens fit the phone in every language: no sideways scroll, nothing cut off', async ({
  browser,
  request,
  baseURL,
}) => {
  test.setTimeout(600_000);
  const base = neoqlickUrl('swipe', baseURL);
  const tag = runTag();
  const user = {
    name: 'layout',
    username: `lay_${tag}`,
    nickname: `lay_${tag}`,
    email: `e2e-composer-layout-${tag}@neoqlick.test`,
    password: `swipe-pass-${tag}-0`,
  };
  await createNeoqlickUser(request, user);
  const shots = process.env.E2E_SHOTS_DIR;
  if (shots) mkdirSync(shots, { recursive: true });
  const findings: Finding[] = [];
  const problems: string[] = [];
  const context = await browser.newContext({ baseURL: base, permissions: ['camera'] });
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
        const note = async (step: string) => {
          const result = await measure(page);
          for (const control of result.controls) {
            findings.push({ locale, screen: screen.name, step, ...control });
          }
          if (result.sideways > 0 || result.bodySideways > 0) {
            problems.push(
              `${locale} ${screen.name} ${step}: scrolls sideways by ${result.sideways}`,
            );
          }
          const where = `${locale} ${screen.name} ${step}`;
          for (const label of result.pressedPills) {
            problems.push(`${where}: "${label}" has aria-pressed besides its changing label`);
          }
          // The gallery is one line wherever it sits.
          for (const control of result.controls) {
            if (/^(Gallery|Galería|Galerie|Galleria|Galeria)$/.test(control.label)) {
              if (control.lines !== 1) problems.push(`${where}: the gallery button wraps`);
            }
          }
          // The strip says which end has more filters when it scrolls.
          if (result.strip?.scrolls) {
            const fades = result.strip.fadeEnd === 'true' || result.strip.fadeStart === 'true';
            if (!fades) problems.push(`${where}: the filter row scrolls with no fade`);
          }
          // On its side the frame keeps at least 40 % of the height and no control sits on it.
          if (screen.name.startsWith('landscape') && result.frame) {
            const { frame } = result;
            if (frame.bottom - frame.top < result.vh * 0.4) {
              problems.push(
                `${where}: the frame is only ${Math.round(frame.bottom - frame.top)} px`,
              );
            }
            // The shutter and the bar of the camera are laid over a live picture on purpose.
            if (step !== '1-camera') {
              for (const control of result.controls) {
                const b = control.box;
                const over =
                  b.left < frame.right - 1 &&
                  b.right > frame.left + 1 &&
                  b.top < frame.bottom - 1 &&
                  b.bottom > frame.top + 1;
                if (over) {
                  problems.push(`${where}: "${control.label}" sits on the frame`);
                }
              }
            }
          }
          for (const control of result.controls) {
            if (control.outside) {
              problems.push(`${locale} ${screen.name} ${step}: "${control.label}" is cut off`);
            }
          }
          if (shots) {
            await page.screenshot({ path: join(shots, `${screen.name}-${locale}-${step}.png`) });
          }
        };
        await page.goto(`/${locale}/create`);
        await expect(page.locator('dialog[open] video')).toBeVisible();
        await page.waitForTimeout(800);
        await note('1-camera');

        await chooseFile(page, {
          name: 'a.png',
          mimeType: 'image/png',
          buffer: testPng(11, 720, 1280),
        });
        await expect(page.locator('dialog[open] canvas, dialog[open] img').first()).toBeVisible({
          timeout: 15_000,
        });
        await page.waitForTimeout(500);
        await note('2-editor');

        // The next button is the last one of the editor's top or bottom bar.
        await page
          .locator('dialog[open] button', {
            hasText: /^(Next|Siguiente|Suivant|Weiter|Avanti|Seguinte|Próximo)$/,
          })
          .click();
        await expect(
          page.locator('dialog[open] button[aria-haspopup=dialog]').first(),
        ).toBeVisible();
        await page.waitForTimeout(300);
        await note('3-share');
      }
    }
    if (shots) writeFileSync(join(shots, 'controls.json'), JSON.stringify(findings, null, 1));
    expect(problems).toEqual([]);
  } finally {
    await context.close();
    await deleteNeoqlickUser(request, user);
  }
});

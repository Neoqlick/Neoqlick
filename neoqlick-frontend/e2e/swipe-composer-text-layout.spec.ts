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
 * The text layer, the sticker tray and the Adjust panel on phones, in the seven languages: the page
 * never scrolls sideways, every control is at least 44 px and none is cut off by the screen (unless a
 * row that scrolls on purpose holds it). The language of each screen changes the words, so the
 * controls are found by where they are, not by their names.
 */
const LOCALES = ['en', 'es', 'fr', 'de', 'it', 'pt', 'pt-br'] as const;
const SCREENS = [
  { name: '360', width: 360, height: 740 },
  { name: '390', width: 390, height: 844 },
  { name: 'landscape-640', width: 640, height: 360 },
] as const;

type Measured = {
  label: string;
  button: boolean;
  width: number;
  height: number;
  outside: boolean;
};

/** Every visible control that can be reached (not inert) in the open composer. */
async function measure(page: Page): Promise<{ sideways: number; controls: Measured[] }> {
  return page.evaluate(() => {
    const layer = document.querySelector('dialog[open]');
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const controls = [
      ...(layer?.querySelectorAll<HTMLElement>('button, textarea, input:not([type=hidden])') ?? []),
    ]
      .filter((element) => {
        const box = element.getBoundingClientRect();
        return (
          box.width > 0 &&
          box.height > 0 &&
          !element.closest('[inert]') &&
          !element.closest('[aria-hidden=true]') &&
          !element.classList.contains('visually-hidden') &&
          !(element instanceof HTMLInputElement && element.type === 'range')
        );
      })
      .map((element) => {
        const box = element.getBoundingClientRect();
        let scrollsX = false;
        let scrollsY = false;
        for (let at = element.parentElement; at && at !== layer; at = at.parentElement) {
          const style = getComputedStyle(at);
          if (/(auto|scroll)/.test(style.overflowX) && at.scrollWidth > at.clientWidth) {
            scrollsX = true;
          }
          if (/(auto|scroll)/.test(style.overflowY) && at.scrollHeight > at.clientHeight) {
            scrollsY = true;
          }
        }
        const sideways = box.left < -0.5 || box.right > vw + 0.5;
        const vertical = box.top < -0.5 || box.bottom > vh + 0.5;
        return {
          button: element instanceof HTMLButtonElement,
          label:
            element.getAttribute('aria-label') ||
            element.textContent?.trim().slice(0, 30) ||
            element.tagName,
          width: Math.round(box.width),
          height: Math.round(box.height),
          outside: (sideways && !scrollsX) || (vertical && !scrollsY),
        };
      });
    return { sideways: document.documentElement.scrollWidth - vw, controls };
  });
}

test('the text layer, the tray and Adjust fit the phone in every language', async ({
  browser,
  request,
  baseURL,
}) => {
  test.setTimeout(900_000);
  const base = neoqlickUrl('swipe', baseURL);
  const tag = runTag();
  const user = {
    name: 'textlay',
    username: `tl_${tag}`,
    nickname: `tl_${tag}`,
    email: `e2e-composer-text-layout-${tag}@neoqlick.test`,
    password: `swipe-pass-${tag}-0`,
  };
  await createNeoqlickUser(request, user);
  const problems: string[] = [];
  const context = await browser.newContext({ baseURL: base });
  try {
    const page = await context.newPage();
    // A control that is not there fails in seconds, not at the end of the test's fifteen minutes.
    page.setDefaultTimeout(20_000);
    await signIn(page, user, '/es/swipe/deck');
    await page.goto('/es/create');
    await page.getByLabel(/Tengo 18 años o más/).check();
    await page.getByLabel(/Consiento que Neoqlick trate datos/).check();
    await page.getByRole('button', { name: 'Entrar' }).click();
    await expect(page.getByLabel(/Tengo 18 años o más/)).toBeHidden();

    const tools = page.locator('dialog[open] [class*="toolsBar"] button');
    const check = async (where: string) => {
      const result = await measure(page);
      if (result.sideways > 0) problems.push(`${where}: scrolls sideways by ${result.sideways}`);
      expect(result.controls.length, `${where}: controls found`).toBeGreaterThan(2);
      for (const control of result.controls) {
        // The text box itself grows with what is typed; the buttons are the targets.
        if (control.button && (control.height < 43.5 || control.width < 43.5)) {
          problems.push(`${where}: "${control.label}" is ${control.width}x${control.height}`);
        }
        if (control.outside) problems.push(`${where}: "${control.label}" is cut off`);
      }
    };

    for (const screen of SCREENS) {
      await page.setViewportSize({ width: screen.width, height: screen.height });
      for (const locale of LOCALES) {
        const where = `${locale} ${screen.name}`;
        await page.goto(`/${locale}/create`);
        await chooseFile(page, {
          name: 'a.png',
          mimeType: 'image/png',
          buffer: testPng(12, 720, 1280),
        });
        await expect(tools.first()).toBeVisible({ timeout: 15_000 });
        await page.waitForTimeout(300);
        await check(`${where} editor`);

        // The text layer, with a text typed: the tools above the keyboard's room.
        await tools.nth(0).click();
        await page.locator('dialog[open] textarea').fill('Neoqlick');
        await page.waitForTimeout(150);
        await check(`${where} text layer`);
        await page.keyboard.press('Escape');
        await expect(page.locator('dialog[open] textarea')).toBeHidden();

        // The tray: on the faces, on the time and on what asks (the chips are the ones pressed or not).
        const tray = page.locator('dialog[open] section[class*="tray"]');
        const row = tray.locator('fieldset').first().locator('button');
        const tabs = tray.locator('fieldset').first().locator('button[aria-pressed]');
        await tools.nth(1).click();
        await expect(tray).toBeVisible();
        await check(`${where} tray`);
        await tabs.nth(-2).click();
        await check(`${where} tray time`);
        await tabs.last().click();
        await check(`${where} tray ask`);

        // Location, the row's first button: its own sheet, with one long word typed.
        await row.first().click();
        const search = page.locator('dialog[open] input[type="search"]');
        await search.fill('Neoqlick'.repeat(5));
        await expect(tray.getByRole('button', { name: /NeoqlickNeoqlick/ })).toBeVisible();
        await check(`${where} location`);
        await tray.locator('button').first().click();
        await expect(search).toBeHidden();
        await tools.nth(1).click();
        await tabs.first().click();
        await page
          .locator('dialog[open] section[class*="tray"] fieldset')
          .nth(1)
          .locator('button')
          .first()
          .click();
        await expect(page.locator('dialog[open] section[class*="tray"]')).toBeHidden();

        // Adjust, for the new emoji (it is selected).
        await tools.nth(2).click();
        await expect(page.locator('dialog[open] section[class*="tray"]')).toBeVisible();
        await check(`${where} adjust`);
      }
    }
    expect(problems).toEqual([]);
  } finally {
    await context.close();
    await deleteNeoqlickUser(request, user);
  }
});

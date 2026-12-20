import { expect, request as pwRequest, test, type Locator, type Page } from '@playwright/test';
import de from '../src/messages/de.json';
import en from '../src/messages/en.json';
import es from '../src/messages/es.json';
import fr from '../src/messages/fr.json';
import it from '../src/messages/it.json';
import pt from '../src/messages/pt.json';
import { routing } from '../src/i18n/routing';
import ptBr from '../src/messages/pt-br.json';
import {
  accountUrl,
  createNeoqlickUser,
  deleteNeoqlickUser,
  neoqlickUrl,
  runTag,
  type NeoqlickUser,
} from './helpers';

const SIGN_OUT: Record<string, string> = {
  es: es.App.logout,
  en: en.App.logout,
  de: de.App.logout,
  fr: fr.App.logout,
  it: it.App.logout,
  pt: pt.App.logout,
  'pt-br': ptBr.App.logout,
};

const ALL_APPS: Record<string, string> = {
  es: es.AppSwitcher.all,
  en: en.AppSwitcher.all,
  de: de.AppSwitcher.all,
  fr: fr.AppSwitcher.all,
  it: it.AppSwitcher.all,
  pt: pt.AppSwitcher.all,
  'pt-br': ptBr.AppSwitcher.all,
};

const LANGUAGE_LABEL: Record<string, string> = {
  es: es.LocaleSwitcher.label,
  en: en.LocaleSwitcher.label,
  de: de.LocaleSwitcher.label,
  fr: fr.LocaleSwitcher.label,
  it: it.LocaleSwitcher.label,
  pt: pt.LocaleSwitcher.label,
  'pt-br': ptBr.LocaleSwitcher.label,
};

const HOME_LABEL: Record<string, string> = {
  es: es.Common.homeLabel,
  en: en.Common.homeLabel,
  de: de.Common.homeLabel,
  fr: fr.Common.homeLabel,
  it: it.Common.homeLabel,
  pt: pt.Common.homeLabel,
  'pt-br': ptBr.Common.homeLabel,
};

/*
 * The headers on a phone (360 and 390 px wide): every menu a header opens lies inside the screen,
 * and the header is one row, with no label broken over two lines. It started from the portal's
 * "Neoqlick apps" panel, anchored to a button in the middle of the header, running off the left
 * edge. Checked on the portal in its seven languages (German is the longest), on the account host
 * and on each app's host.
 */
test.use({
  isMobile: true,
  hasTouch: true,
  launchOptions: { executablePath: process.env.E2E_CHROMIUM_PATH || undefined },
});

const SIZES = [
  { width: 360, height: 780 },
  { width: 390, height: 844 },
];

/**
 * The box of a menu lies fully inside the screen, across and down. A drawer slides in, so the box
 * is read until it settles (a menu that never gets inside fails after the timeout).
 */
async function expectInside(page: Page, menu: Locator, view: { width: number; height: number }) {
  await expect(menu).toBeVisible();
  await expect
    .poll(
      async () => {
        const box = await menu.boundingBox();
        return (
          box !== null &&
          box.x >= 0 &&
          box.x + box.width <= view.width &&
          box.y >= 0 &&
          box.y + box.height <= view.height
        );
      },
      { message: 'the open menu lies inside the screen' },
    )
    .toBe(true);
  // Nothing of the page scrolls sideways either.
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
    view.width,
  );
}

/**
 * The apps panel opens right under its button (not under the whole bar, a screen away), and
 * opening it, which puts the focus on its first link, does not scroll the page.
 */
async function expectBelow(page: Page, panel: Locator, button: Locator) {
  const [panelBox, buttonBox] = [await panel.boundingBox(), await button.boundingBox()];
  const bottom = buttonBox!.y + buttonBox!.height;
  expect(panelBox!.y).toBeGreaterThanOrEqual(bottom - 1);
  expect(panelBox!.y).toBeLessThanOrEqual(bottom + 24);
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
}

/** Fonts first: a label measured in the fallback face wraps differently. */
async function open(page: Page, url: string) {
  await page.goto(url);
  await page.evaluate(() => document.fonts.ready);
}

/** How many lines of text an element's content takes: 1 when nothing wraps. */
function lines(target: Locator) {
  return target.evaluate((element) => {
    const tops = new Set<number>();
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!node.textContent?.trim()) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      for (const rect of range.getClientRects()) {
        if (rect.width > 0) tops.add(Math.round(rect.top));
      }
    }
    return tops.size;
  });
}

/** The header is one row: its labels do not wrap and its height is a button and its padding. */
async function expectOneRow(header: Locator, labels: Locator[], maxHeight?: number) {
  for (const label of labels) expect(await lines(label), 'a label wraps').toBe(1);
  const box = await header.boundingBox();
  if (maxHeight !== undefined) expect(box!.height).toBeLessThanOrEqual(maxHeight);
}

const PORTAL = [
  { locale: 'es', switcher: 'Apps de Neoqlick' },
  { locale: 'en', switcher: 'Neoqlick apps' },
  { locale: 'de', switcher: 'Neoqlick-Apps' },
  { locale: 'fr', switcher: 'Applis Neoqlick' },
  { locale: 'it', switcher: 'App di Neoqlick' },
  { locale: 'pt', switcher: 'Apps da Neoqlick' },
  { locale: 'pt-br', switcher: 'Apps da Neoqlick' },
];

// Just above the short label's breakpoint (30rem) and mid-width: the full label must still fit.
const WIDER = [
  { width: 481, height: 800 },
  { width: 600, height: 800 },
];

for (const size of [...SIZES, ...WIDER]) {
  test.describe(`${size.width} px`, () => {
    test.use({ viewport: size });

    for (const { locale, switcher } of PORTAL) {
      test(`portal in ${locale}: one row, the apps panel and the language menu fit`, async ({
        page,
        baseURL,
      }) => {
        await open(page, `${neoqlickUrl('', baseURL)}/${locale}`);
        const header = page.getByRole('banner');
        const button = header.getByRole('button', { name: switcher });
        await expectOneRow(
          header,
          [button, header.locator('a[href*="account"]'), header.locator('summary')],
          76,
        );

        await button.click();
        const panel = button.locator('xpath=following-sibling::div');
        await expectInside(page, panel, size);
        await expectBelow(page, panel, button);
        // Escape still closes it and gives the focus back to the button.
        await page.keyboard.press('Escape');
        await expect(panel).toBeHidden();
        await expect(button).toBeFocused();

        await header.locator('summary').click();
        await expectInside(page, header.locator('details ul'), size);
      });
    }

    test.describe('the account host', () => {
      // One account per width, deleted afterwards.
      const user: NeoqlickUser = {
        name: 'Mobile',
        email: '',
        password: '',
      };
      let token = '';
      test.beforeAll(async () => {
        const tag = runTag();
        user.name = `Mobile ${tag}`;
        user.email = `e2e-mobile-${size.width}-${tag}@neoqlick.test`;
        user.password = `mobile-pass-${tag}-0`;
        const api = await pwRequest.newContext();
        token = await createNeoqlickUser(api, user);
        await api.dispose();
      });
      test.afterAll(async () => {
        const api = await pwRequest.newContext();
        await deleteNeoqlickUser(api, user);
        await api.dispose();
      });

      for (const { locale, switcher } of PORTAL) {
        test(`the account host in ${locale}: a one-row bar, and a menu with the apps, the languages and signing out`, async ({
          page,
          context,
        }) => {
          await context.addCookies([
            { name: 'cq_at', value: token, url: accountUrl(), httpOnly: true },
          ]);
          await open(page, accountUrl(`/${locale}`));
          const bar = page.locator('aside');
          const menu = bar.locator('button[aria-haspopup="dialog"]');
          // The bar is one row: the logo (with its small label) and the menu button, centred on
          // each other; the apps, the language and signing out are not in it.
          await expect(menu).toBeVisible();
          await expect(bar.getByRole('button', { name: switcher })).toBeHidden();
          await expect(bar.locator('summary')).toBeHidden();
          const signOutLabel = SIGN_OUT[locale]!;
          await expect(bar.getByRole('button', { name: signOutLabel })).toBeHidden();
          const brand = bar.getByRole('link', { name: HOME_LABEL[locale] }).locator('xpath=..');
          const [brandBox, menuBox] = [await brand.boundingBox(), await menu.boundingBox()];
          expect(
            Math.abs(brandBox!.y + brandBox!.height / 2 - (menuBox!.y + menuBox!.height / 2)),
            'the logo and the menu button share one row',
          ).toBeLessThanOrEqual(4);
          expect(menuBox!.width).toBeGreaterThanOrEqual(43.5);
          expect(menuBox!.height).toBeGreaterThanOrEqual(43.5);
          expect(menuBox!.x + menuBox!.width).toBeLessThanOrEqual(size.width - 8);
          // The tab row is the second and last: the whole bar is two rows tall.
          const tabs = bar.getByRole('navigation').last();
          const tabsBox = await tabs.boundingBox();
          expect(tabsBox!.y).toBeGreaterThanOrEqual(menuBox!.y + menuBox!.height - 1);
          expect((await bar.boundingBox())!.height).toBeLessThanOrEqual(140);
          expect(
            await page.evaluate(() => document.documentElement.scrollWidth),
          ).toBeLessThanOrEqual(size.width);

          // The last tab, focused by keyboard, is scrolled fully into the tab row, with its ring.
          const last = tabs.getByRole('link').last();
          await last.focus();
          await expect
            .poll(async () => {
              const [row, tab] = [await tabs.boundingBox(), await last.boundingBox()];
              return tab!.x >= row!.x && tab!.x + tab!.width <= row!.x + row!.width - 8;
            })
            .toBe(true);

          // Tabbing through the whole row: each tab is brought in clear of the fade at the right.
          const links = tabs.getByRole('link');
          const count = await links.count();
          await links.first().focus();
          for (let at = 1; at < count; at++) {
            await page.keyboard.press('Tab');
            await expect(links.nth(at)).toBeFocused();
            await expect
              .poll(
                async () => {
                  const [row, tab] = [await tabs.boundingBox(), await links.nth(at).boundingBox()];
                  const room = at === count - 1 ? 8 : 40;
                  return tab!.x >= row!.x && tab!.x + tab!.width <= row!.x + row!.width - room + 1;
                },
                { message: `tab ${at} is clear of the fade` },
              )
              .toBe(true);
          }
          await links.first().focus();

          // The menu: the apps, every language and signing out, inside the screen and 44 px high,
          // and Escape closes it and gives the focus back to the button.
          await menu.click();
          const drawer = page.getByRole('dialog');
          await expectInside(page, drawer, size);
          await expect(drawer.getByRole('link', { name: ALL_APPS[locale]! })).toBeVisible();
          const languages = drawer.getByRole('navigation', { name: LANGUAGE_LABEL[locale]! });
          await expect(languages.getByRole('link')).toHaveCount(routing.locales.length);
          const signOut = drawer.getByRole('button', { name: signOutLabel });
          for (const control of [signOut, ...(await languages.getByRole('link').all())]) {
            await control.scrollIntoViewIfNeeded();
            const box = (await control.boundingBox())!;
            expect(box.height).toBeGreaterThanOrEqual(43.5);
            expect(box.x).toBeGreaterThanOrEqual(0);
            expect(box.x + box.width).toBeLessThanOrEqual(size.width);
          }
          await page.keyboard.press('Escape');
          await expect(drawer).toBeHidden();
          await expect(menu).toBeFocused();
        });
      }
    });

    for (const app of ['cruising', 'swipe', 'videochat']) {
      test(`${app}: a one-row header and a menu drawer inside the screen`, async ({
        page,
        baseURL,
      }) => {
        await open(page, `${neoqlickUrl(app, baseURL)}/es`);
        const header = page.getByRole('banner');
        const trigger = header.getByRole('button', { name: 'Menú' });
        await expectOneRow(header, [], 76);
        // Below 64rem the drawer has the apps' list: the header keeps no switcher button.
        await expect(header.getByRole('button', { name: 'Apps de Neoqlick' })).toBeHidden();
        await trigger.click();
        await expectInside(page, page.getByRole('dialog', { name: 'Menú' }), size);
      });
    }
  });
}

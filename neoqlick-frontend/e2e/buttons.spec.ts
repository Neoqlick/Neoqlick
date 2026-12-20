import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { testPng } from './images';
import { VIDEOCHAT_TERMS_VERSION } from '../src/lib/videochat-terms';
import {
  accountUrl,
  adminUrl,
  API_URL,
  asAdmin,
  chooseFile,
  createNeoqlickUser,
  deleteNeoqlickUser,
  neoqlickUrl,
  runTag,
  signIn,
  type NeoqlickUser,
} from './helpers';

/*
 * Buttons keep their own width. Every button of the shared `Button` (primary, secondary, danger,
 * ghost, publish) on the landings, the sign-in and sign-up pages, the three apps' gates, the account
 * profile and the admin headers is measured at 390 and 1280 px against the width it would have on
 * its own (its label and padding, with no flex or grid stretching it). It may be wider only
 * as a menu row; a round icon button is a 44 px circle.
 * Page by page and button by button, this is the owner's complaint that buttons ran edge to edge.
 */

type Wide = { label: string; class: string; width: number; natural: number };

/** The Button buttons of the page that are wider than they would be on their own. */
async function stretched(page: Page): Promise<{ checked: number; wide: Wide[] }> {
  return page.evaluate(() => {
    const variant = /_(primary|secondary|danger|ghost|publish)$/;
    const wide: Wide[] = [];
    let checked = 0;
    const all = document.querySelectorAll<HTMLElement>('button, a');
    for (const el of all) {
      const classes = [...el.classList];
      if (!classes.some((name) => name.endsWith('_button'))) continue;
      if (!classes.some((name) => variant.test(name))) continue;
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;
      checked += 1;
      // Its width on its own: no stretching by a flex or grid parent.
      const saved = el.getAttribute('style');
      el.style.setProperty('width', 'max-content', 'important');
      el.style.setProperty('flex', 'none', 'important');
      el.style.setProperty('align-self', 'flex-start', 'important');
      el.style.setProperty('justify-self', 'start', 'important');
      const natural = el.getBoundingClientRect().width;
      if (saved === null) el.removeAttribute('style');
      else el.setAttribute('style', saved);
      const allowed = classes.some(
        (name) => name.endsWith('_menuRow') || name.endsWith('_iconOnly'),
      );
      if (rect.width > natural + 2 && !allowed) {
        wide.push({
          label: (el.textContent ?? el.getAttribute('aria-label') ?? '').trim().slice(0, 40),
          class: classes.join(' '),
          width: Math.round(rect.width),
          natural: Math.round(natural),
        });
      }
    }
    return { checked, wide };
  });
}

const SIZES = [
  { width: 390, height: 844 },
  { width: 1280, height: 800 },
];

const tag = runTag();
/** Has entered no app: the three gates. */
const newcomer: NeoqlickUser = {
  name: `Buttons ${tag}`,
  email: `buttons-${tag}@neoqlick.test`,
  password: 'buttons-pass-12345',
};
/** Has entered the three apps: their own pages. */
const regular: NeoqlickUser = {
  name: `Regular ${tag}`,
  email: `regular-${tag}@neoqlick.test`,
  password: 'buttons-pass-12345',
};
const tokens = { member: '', entered: '' };

test.beforeAll(async ({ request }) => {
  tokens.member = await createNeoqlickUser(request, newcomer);
  tokens.entered = await createNeoqlickUser(request, regular);
  const auth = { Authorization: `Bearer ${tokens.entered}` };
  // Cruising and Swipe name their rules version in their status; the video chat's is a constant.
  for (const app of ['cruising', 'swipe', 'videochat']) {
    let termsVersion = VIDEOCHAT_TERMS_VERSION;
    if (app !== 'videochat') {
      const status = await request.get(`${API_URL}/${app}/me`, { headers: auth });
      expect(status.ok(), `${app} status`).toBeTruthy();
      termsVersion = ((await status.json()) as { termsVersion: string }).termsVersion;
    }
    const entered = await request.put(`${API_URL}/${app}/me`, {
      headers: auth,
      data: { acceptTerms: true, consentSpecialData: true, termsVersion },
    });
    expect(
      entered.ok(),
      `${app} entered: ${entered.status()} ${await entered.text()}`,
    ).toBeTruthy();
  }
});

test.afterAll(async ({ request }) => {
  await deleteNeoqlickUser(request, newcomer);
  await deleteNeoqlickUser(request, regular);
});

/** A member's session on the hosts a page needs, as if they had signed in. */
async function asMember(
  context: BrowserContext,
  baseURL: string | undefined,
  who: 'member' | 'entered',
) {
  const hosts = ['', 'account', 'cruising', 'swipe', 'videochat'].map((name) =>
    neoqlickUrl(name, baseURL),
  );
  await context.addCookies(
    hosts.map((url) => ({ name: 'cq_at', value: tokens[who], url, httpOnly: true })),
  );
}

type Case = {
  name: string;
  url: (base: string | undefined) => string;
  who: 'anon' | 'member' | 'entered' | 'admin';
  /** What to do before measuring (to show the errors of a form, for instance). */
  act?: (page: Page) => Promise<void>;
  /** Where the page must end up (the path of its address by default): a refused session cannot pass. */
  at?: string;
  /** Buttons the page must show at least (one by default: the check is not vacuous). */
  min?: number;
};

const CASES: Case[] = [
  { name: 'portal home', url: (b) => `${neoqlickUrl('', b)}/es`, who: 'anon', min: 1 },
  { name: 'cruising landing', url: (b) => `${neoqlickUrl('cruising', b)}/es`, who: 'anon', min: 2 },
  { name: 'swipe landing', url: (b) => `${neoqlickUrl('swipe', b)}/es`, who: 'anon', min: 2 },
  {
    name: 'videochat landing',
    url: (b) => `${neoqlickUrl('videochat', b)}/es`,
    who: 'anon',
    min: 2,
  },
  { name: 'login', url: (b) => accountUrl('/es/login', b), who: 'anon', min: 1 },
  { name: 'register', url: (b) => accountUrl('/es/register', b), who: 'anon', min: 1 },
  {
    name: 'register with errors',
    url: (b) => accountUrl('/es/register', b),
    who: 'anon',
    min: 1,
    act: async (page) => {
      await page.locator('form button[type=submit]').first().click();
      await expect(page.getByText(/Elige un nombre de usuario de 3 a 20/).first()).toBeVisible();
    },
  },
  {
    name: 'forgot password',
    url: (b) => accountUrl('/es/forgot-password', b),
    who: 'anon',
    min: 1,
  },
  { name: 'swipe gate', url: (b) => `${neoqlickUrl('swipe', b)}/es/deck`, who: 'member', min: 1 },
  {
    name: 'cruising gate',
    url: (b) => `${neoqlickUrl('cruising', b)}/es/me`,
    who: 'member',
    min: 1,
  },
  {
    name: 'videochat gate',
    url: (b) => `${neoqlickUrl('videochat', b)}/es/settings`,
    who: 'member',
    at: '/es/room',
    min: 1,
  },
  { name: 'account profile', url: (b) => accountUrl('/es/profile', b), who: 'member', min: 2 },
  {
    name: 'account summary',
    url: (b) => accountUrl('/es', b),
    who: 'entered',
    // On a phone the bar's sign-out is in the menu its button opens: a menu row.
    act: async (page) => {
      const menu = page.locator('aside button[aria-haspopup="dialog"]');
      if (await menu.isVisible()) await menu.click();
    },
  },
  { name: 'account security', url: (b) => accountUrl('/es/security', b), who: 'entered' },
  { name: 'account notifications', url: (b) => accountUrl('/es/notifications', b), who: 'entered' },
  { name: 'account privacy', url: (b) => accountUrl('/es/privacy', b), who: 'entered' },
  { name: 'cruising map', url: (b) => `${neoqlickUrl('cruising', b)}/es/map`, who: 'entered' },
  { name: 'cruising me', url: (b) => `${neoqlickUrl('cruising', b)}/es/me`, who: 'entered' },
  { name: 'cruising new spot', url: (b) => `${neoqlickUrl('cruising', b)}/es/new`, who: 'entered' },
  {
    name: 'cruising notifications',
    url: (b) => `${neoqlickUrl('cruising', b)}/es/me/notifications`,
    who: 'entered',
  },
  { name: 'swipe me', url: (b) => `${neoqlickUrl('swipe', b)}/es/me`, who: 'entered' },
  { name: 'swipe profile', url: (b) => `${neoqlickUrl('swipe', b)}/es/me/profile`, who: 'entered' },
  { name: 'swipe matches', url: (b) => `${neoqlickUrl('swipe', b)}/es/matches`, who: 'entered' },
  {
    name: 'videochat landing, signed in',
    url: (b) => `${neoqlickUrl('videochat', b)}/es`,
    who: 'entered',
  },
  // The lobby of a member who is in has no case: its controls are the video client's own and
  // are not on `Button` yet (the spec lists them), so there would be no button to measure.
  { name: 'admin users', url: (b) => adminUrl('/es/users', b), who: 'admin', min: 2 },
  { name: 'admin cruising', url: (b) => adminUrl('/es/cruising', b), who: 'admin', min: 2 },
  { name: 'admin videochat', url: (b) => adminUrl('/es/videochat', b), who: 'admin', min: 2 },
];

for (const size of SIZES) {
  test.describe(`${size.width} px`, () => {
    test.use({ viewport: size, isMobile: size.width < 600, hasTouch: size.width < 600 });

    for (const item of CASES) {
      test(`${item.name}: buttons at their own width`, async ({ page, context, baseURL }) => {
        if (item.who === 'member' || item.who === 'entered')
          await asMember(context, baseURL, item.who);
        if (item.who === 'admin') await asAdmin(context);
        await page.goto(item.url(baseURL));
        await page.waitForLoadState('networkidle');
        await page.evaluate(() => document.fonts.ready);
        await item.act?.(page);
        expect(new URL(page.url()).pathname).toBe(item.at ?? new URL(item.url(baseURL)).pathname);
        const { checked, wide } = await stretched(page);
        expect(checked, 'the page has buttons to measure').toBeGreaterThanOrEqual(item.min ?? 1);
        expect(wide, 'buttons wider than their label and padding').toEqual([]);
      });
    }
  });
}

/*
 * The buttons that used to have their own stylesheets: the Flash composer's gallery step and its
 * editor and share steps, a Swipe chat's send button and a row of the match list. Two people
 * enter Swipe, upload a photo, like each other and match, then each page is measured.
 */
const pair = [0, 1].map((n) => ({
  name: `pair${n}`,
  username: `bt${n}_${tag}`,
  nickname: `bt${n}_${tag}`,
  email: `buttons-pair${n}-${tag}@neoqlick.test`,
  password: 'buttons-pass-12345',
}));

async function swipeMember(browser: Browser, baseURL: string | undefined, n: 0 | 1) {
  const context = await browser.newContext({
    baseURL: neoqlickUrl('swipe', baseURL),
    viewport: { width: 1280, height: 800 },
  });
  const page = await context.newPage();
  await signIn(page, pair[n]!, '/es/swipe/deck');
  await page.getByLabel(/Tengo 18 años o más/).check();
  await page.getByLabel(/Consiento que Neoqlick trate datos/).check();
  await page.getByRole('button', { name: 'Entrar' }).click();
  await expect(page.getByLabel(/Tengo 18 años o más/)).toBeHidden();
  await page.goto('/es/me');
  await page.getByRole('button', { name: 'Añadir una foto' }).click();
  const input = page.getByLabel('Elige una foto', { exact: true });
  await input.setInputFiles({ name: `p${n}.png`, mimeType: 'image/png', buffer: testPng(n + 40) });
  await input
    .locator('xpath=ancestor::div[contains(@class,"upload")][1]')
    .getByRole('button', { name: 'Subir', exact: true })
    .click();
  await expect(page.getByText('Hecho: tu foto ya está publicada').first()).toBeVisible({
    timeout: 20_000,
  });
  return { context, page };
}

test.describe('the buttons that moved onto Button', () => {
  test.setTimeout(180_000);
  let matchPath = '';

  test.beforeAll(async ({ browser, request, baseURL }) => {
    test.setTimeout(180_000);
    for (const user of pair) await createNeoqlickUser(request, user);
    const first = await swipeMember(browser, baseURL, 0);
    const second = await swipeMember(browser, baseURL, 1);
    await second.page.goto('/es/deck');
    await expect(second.page.getByAltText(`Foto 1 de ${pair[0]!.nickname}`)).toBeVisible();
    await second.page.getByRole('button', { name: 'Me gusta', exact: true }).click();
    await first.page.goto('/es/deck');
    await expect(first.page.getByAltText(`Foto 1 de ${pair[1]!.nickname}`)).toBeVisible();
    await first.page.getByRole('button', { name: 'Me gusta', exact: true }).click();
    await expect(first.page.getByText(`¡Match con ${pair[1]!.nickname}!`)).toBeVisible();
    await first.page.goto('/es/matches');
    const row = first.page.getByRole('link', { name: new RegExp(`^${pair[1]!.nickname}`) }).first();
    matchPath = new URL((await row.getAttribute('href')) ?? '', first.page.url()).pathname;
    expect(matchPath).toMatch(/\/matches\/[0-9a-f-]{36}$/);
    await first.context.close();
    await second.context.close();
  });

  test.afterAll(async ({ request }) => {
    for (const user of pair) await deleteNeoqlickUser(request, user);
  });

  for (const size of SIZES) {
    test.describe(`${size.width} px`, () => {
      test.use({ viewport: size, isMobile: size.width < 600, hasTouch: size.width < 600 });

      async function asFirst(page: Page, baseURL: string | undefined) {
        await signIn(page, pair[0]!, '/es/swipe/deck');
        await page.goto(`${neoqlickUrl('swipe', baseURL)}/es/deck`);
      }

      test('the composer: the gallery step, the editor and the share step', async ({
        page,
        baseURL,
      }) => {
        await asFirst(page, baseURL);
        await page.goto(`${neoqlickUrl('swipe', baseURL)}/es/create`);
        await expect(page.getByRole('region', { name: 'Cámara' })).toBeVisible();
        const gallery = page.getByRole('button', { name: 'Galería' });
        await expect(gallery).toBeEnabled();
        let result = await stretched(page);
        expect(result.checked, 'the gallery step has buttons to measure').toBeGreaterThanOrEqual(1);
        expect(result.wide, 'gallery step').toEqual([]);

        await chooseFile(page, {
          name: 'a.png',
          mimeType: 'image/png',
          buffer: testPng(3, 720, 1280),
        });
        const next = page.getByRole('button', { name: 'Siguiente' });
        await expect(next).toBeVisible({ timeout: 15_000 });
        result = await stretched(page);
        expect(result.checked, 'the editor has buttons to measure').toBeGreaterThanOrEqual(3);
        expect(result.wide, 'editor step').toEqual([]);
        // The filters are toggles with aria-pressed, one of them on.
        const filters = page.locator('fieldset button[aria-pressed]');
        expect(await filters.count()).toBeGreaterThan(3);
        await expect(page.locator('fieldset button[aria-pressed="true"]')).toHaveCount(1);
        // The bar is as wide as the screen; "Siguiente" is at its own width, on the right.
        const box = (await next.boundingBox())!;
        expect(box.width).toBeLessThan(260);
        expect(box.x).toBeGreaterThan(size.width / 2);
        expect(box.x + box.width).toBeGreaterThan(size.width - 40);

        await next.click();
        const share = page.getByRole('button', { name: 'Compartir', exact: true });
        await expect(share).toBeVisible();
        result = await stretched(page);
        expect(result.wide, 'share step').toEqual([]);
        const publish = (await share.boundingBox())!;
        expect(publish.width).toBeLessThan(size.width / 2 + 40);
        expect(publish.x + publish.width).toBeGreaterThan(size.width / 2);
      });

      test('a chat: send, end and report are at their own width', async ({ page, baseURL }) => {
        await asFirst(page, baseURL);
        await page.goto(`${neoqlickUrl('swipe', baseURL)}${matchPath}`);
        const send = page.getByRole('button', { name: 'Enviar', exact: true });
        await expect(send).toBeVisible();
        const result = await stretched(page);
        expect(result.checked).toBeGreaterThanOrEqual(3);
        expect(result.wide).toEqual([]);
        expect((await send.boundingBox())!.width).toBeLessThan(200);
      });

      test('the match list: a row has its profile button inside the row', async ({
        page,
        baseURL,
      }) => {
        await asFirst(page, baseURL);
        await page.goto(`${neoqlickUrl('swipe', baseURL)}/es/matches`);
        const result = await stretched(page);
        expect(result.wide).toEqual([]);
        const profile = page.getByRole('link', { name: /^Ver el perfil de/ });
        if (size.width < 1024) {
          // On a phone the page's own list has the button, inside the row's box.
          await expect(profile).toBeVisible();
          expect(result.checked).toBeGreaterThanOrEqual(1);
          const row = (await page
            .locator('li:has(a[aria-label^="Ver el perfil de"])')
            .boundingBox())!;
          const button = (await profile.boundingBox())!;
          expect(button.x).toBeGreaterThanOrEqual(row.x);
          expect(button.x + button.width).toBeLessThanOrEqual(row.x + row.width);
          expect(button.width).toBeLessThan(160);
        }
      });
    });
  }
});

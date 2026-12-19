import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import {
  accountUrl,
  adminUrl,
  API_URL,
  asAdmin,
  createNeoqlickUser,
  deleteNeoqlickUser,
  neoqlickUrl,
  runTag,
  type NeoqlickUser,
} from './helpers';

/*
 * Buttons keep their own width. Every button of the shared `Button` (primary, secondary, danger,
 * ghost) on the landings, the sign-in and sign-up pages, the three apps' gates, the account
 * profile and the admin headers is measured at 390 and 1280 px against the width it would have on
 * its own (its label and padding, with no flex or grid stretching it). It may be wider only
 * when it asks to be: `block` below 30 rem (the single action of a narrow card) and a menu row.
 * Page by page and button by button, this is the owner's complaint that buttons ran edge to edge.
 */

type Wide = { label: string; class: string; width: number; natural: number };

/** The Button buttons of the page that are wider than they would be on their own. */
async function stretched(page: Page): Promise<{ checked: number; wide: Wide[] }> {
  return page.evaluate(() => {
    const variant = /_(primary|secondary|danger|ghost)$/;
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
      const asked = classes.some((name) => /_(block|menuRow)$/.test(name));
      const allowed =
        asked && (innerWidth <= 480 || classes.some((name) => name.endsWith('_menuRow')));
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
  for (const app of ['cruising', 'swipe', 'videochat']) {
    const status = await request.get(`${API_URL}/${app}/me`, { headers: auth });
    const { termsVersion } = (await status.json()) as { termsVersion: string };
    await request.put(`${API_URL}/${app}/me`, {
      headers: auth,
      data: { acceptTerms: true, consentSpecialData: true, termsVersion },
    });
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
  /** Buttons the page must show at least (the check is not vacuous). */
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
      await page.waitForTimeout(600);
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
    min: 1,
  },
  { name: 'account profile', url: (b) => accountUrl('/es/profile', b), who: 'member', min: 2 },
  { name: 'account summary', url: (b) => accountUrl('/es', b), who: 'entered' },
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
  {
    name: 'videochat lobby',
    url: (b) => `${neoqlickUrl('videochat', b)}/es/room`,
    who: 'entered',
    min: 1,
  },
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
        const { checked, wide } = await stretched(page);
        expect(checked, 'the page has buttons to measure').toBeGreaterThanOrEqual(item.min ?? 0);
        expect(wide, 'buttons wider than their label and padding').toEqual([]);
      });
    }
  });
}

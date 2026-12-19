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
 * One page container ("Page layout" in "Brand and tokens" of the architecture). On the main pages
 * of every app, and of the account and admin hosts:
 *  - at 1280 and 1600 px the container is as wide as its token (or as the room it has), the page's
 *    title starts on the container's left edge and the container on the frame's, which is the
 *    header's (a card is centred, with its title inside);
 *  - at 390 px every container starts on the same gutter and nothing scrolls sideways.
 */

type Measure = {
  width: PageWidthName | null;
  token: number;
  room: number;
  containerLeft: number;
  containerRight: number;
  contentLeft: number;
  titleLeft: number | null;
  frameLeft: number;
  roomLeft: number;
  roomRight: number;
  headerLeft: number | null;
  viewport: number;
  scrollWidth: number;
};
type PageWidthName = 'card' | 'narrow' | 'default' | 'wide';

/** Measures the container of the page's title, and the edges it must share. */
async function measure(page: Page): Promise<Measure> {
  await page.waitForLoadState('networkidle');
  await page.evaluate(() => document.fonts.ready);
  return page.evaluate(() => {
    const px = (name: string) => {
      const probe = document.createElement('div');
      probe.style.cssText = `position:absolute;visibility:hidden;width:var(--page-${name})`;
      document.body.append(probe);
      const width = probe.getBoundingClientRect().width;
      probe.remove();
      return width;
    };
    const title = document.querySelector('h1');
    const container = title?.closest<HTMLElement>('[data-page]') ?? null;
    // A `default` page that is narrow first is one narrow column below 64rem and wherever nothing
    // stands beside it (no list): its width is then the narrow one.
    const column =
      container?.hasAttribute('data-narrow-first') &&
      (document.documentElement.clientWidth < 1024 ||
        !container.querySelector(':scope > [data-page-aside]'));
    const width = (column ? 'narrow' : (container?.dataset.page ?? null)) as PageWidthName | null;
    const rect = container?.getBoundingClientRect();
    const style = container ? getComputedStyle(container) : null;
    const parent = container?.parentElement;
    const parentStyle = parent ? getComputedStyle(parent) : null;
    const parentRect = parent?.getBoundingClientRect();
    const main = document.querySelector('main');
    const mainRect = main?.getBoundingClientRect();
    const mainStyle = main ? getComputedStyle(main) : null;
    const titleRect = title?.getBoundingClientRect();
    // The header's first control: the logo, or null where there is no top bar (the sidebar hosts).
    const bar = [...document.querySelectorAll('header')].find((el) => !el.closest('main')) ?? null;
    const first = bar?.querySelector('a, button')?.getBoundingClientRect();
    return {
      width,
      token: width ? px(width) : 0,
      room:
        parentRect && parentStyle
          ? parentRect.width -
            parseFloat(parentStyle.paddingLeft) -
            parseFloat(parentStyle.paddingRight)
          : 0,
      containerLeft: rect?.left ?? 0,
      containerRight: rect?.right ?? 0,
      contentLeft:
        rect && style
          ? rect.left + parseFloat(style.borderLeftWidth) + parseFloat(style.paddingLeft)
          : 0,
      // A title that is hidden from sight (the deck's) has no edge to compare.
      titleLeft: titleRect && titleRect.width > 2 ? titleRect.left : null,
      roomLeft:
        parentRect && parentStyle ? parentRect.left + parseFloat(parentStyle.paddingLeft) : 0,
      roomRight:
        parentRect && parentStyle ? parentRect.right - parseFloat(parentStyle.paddingRight) : 0,
      frameLeft: mainRect && mainStyle ? mainRect.left + parseFloat(mainStyle.paddingLeft) : 0,
      headerLeft: bar && first && bar.getBoundingClientRect().width > 0 ? first.left : null,
      viewport: document.documentElement.clientWidth,
      scrollWidth: document.documentElement.scrollWidth,
    };
  });
}

const tag = runTag();
const newcomer: NeoqlickUser = {
  name: `Container ${tag}`,
  email: `container-${tag}@neoqlick.test`,
  password: 'container-pass-12345',
};
const regular: NeoqlickUser = {
  name: `Regular ${tag}`,
  email: `container-regular-${tag}@neoqlick.test`,
  password: 'container-pass-12345',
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
  /** The width the page must be in. */
  width: PageWidthName;
};

const app = (name: string, path: string) => (base: string | undefined) =>
  `${neoqlickUrl(name, base)}/es${path}`;

const CASES: Case[] = [
  { name: 'cruising landing', url: app('cruising', ''), who: 'anon', width: 'wide' },
  { name: 'cruising map', url: app('cruising', '/map'), who: 'entered', width: 'wide' },
  { name: 'cruising places', url: app('cruising', '/places'), who: 'entered', width: 'wide' },
  { name: 'cruising me', url: app('cruising', '/me'), who: 'entered', width: 'default' },
  { name: 'cruising messages', url: app('cruising', '/messages'), who: 'entered', width: 'narrow' },
  { name: 'cruising new spot', url: app('cruising', '/new'), who: 'entered', width: 'narrow' },
  { name: 'cruising rules', url: app('cruising', '/rules'), who: 'anon', width: 'narrow' },
  { name: 'cruising gate', url: app('cruising', '/me'), who: 'member', width: 'card' },
  { name: 'swipe landing', url: app('swipe', ''), who: 'anon', width: 'wide' },
  { name: 'swipe deck', url: app('swipe', '/deck'), who: 'entered', width: 'narrow' },
  { name: 'swipe matches', url: app('swipe', '/matches'), who: 'entered', width: 'narrow' },
  { name: 'swipe me', url: app('swipe', '/me'), who: 'entered', width: 'default' },
  { name: 'swipe now', url: app('swipe', '/now'), who: 'entered', width: 'default' },
  { name: 'swipe live', url: app('swipe', '/live'), who: 'entered', width: 'wide' },
  { name: 'swipe rules', url: app('swipe', '/rules'), who: 'anon', width: 'narrow' },
  { name: 'swipe gate', url: app('swipe', '/deck'), who: 'member', width: 'card' },
  { name: 'videochat landing', url: app('videochat', ''), who: 'anon', width: 'wide' },
  { name: 'videochat rules', url: app('videochat', '/rules'), who: 'anon', width: 'narrow' },
  { name: 'videochat gate', url: app('videochat', '/settings'), who: 'member', width: 'card' },
  { name: 'login', url: (b) => accountUrl('/es/login', b), who: 'anon', width: 'card' },
  { name: 'register', url: (b) => accountUrl('/es/register', b), who: 'anon', width: 'card' },
  { name: 'account summary', url: (b) => accountUrl('/es', b), who: 'entered', width: 'default' },
  {
    name: 'account profile',
    url: (b) => accountUrl('/es/profile', b),
    who: 'entered',
    width: 'default',
  },
  {
    name: 'account notifications',
    url: (b) => accountUrl('/es/notifications', b),
    who: 'entered',
    width: 'default',
  },
  { name: 'admin dashboard', url: (b) => adminUrl('/es', b), who: 'admin', width: 'wide' },
  { name: 'admin users', url: (b) => adminUrl('/es/users', b), who: 'admin', width: 'wide' },
];

async function open(
  page: Page,
  context: BrowserContext,
  baseURL: string | undefined,
  item: Case,
): Promise<Measure> {
  if (item.who === 'member' || item.who === 'entered') await asMember(context, baseURL, item.who);
  if (item.who === 'admin') await asAdmin(context);
  await page.goto(item.url(baseURL));
  return measure(page);
}

for (const size of [
  { width: 1280, height: 800 },
  { width: 1600, height: 900 },
]) {
  test.describe(`${size.width} px`, () => {
    test.use({ viewport: size });

    for (const item of CASES) {
      test(`${item.name}: one container, one left edge`, async ({ page, context, baseURL }) => {
        const m = await open(page, context, baseURL, item);
        expect(m.width, 'the title sits in a Page').toBe(item.width);
        // As wide as its token, or as the room it has.
        expect(m.containerRight - m.containerLeft).toBeCloseTo(Math.min(m.token, m.room), 0);
        if (m.width === 'wide') {
          // Fills the frame, from the header's edge, with the title on it.
          if (m.titleLeft !== null) expect(m.titleLeft).toBeCloseTo(m.contentLeft, 0);
          expect(m.containerLeft).toBeCloseTo(m.frameLeft, 0);
          if (m.headerLeft !== null) expect(m.containerLeft).toBeCloseTo(m.headerLeft, 0);
          return;
        }
        // A card, a column and the usual page: centred in the room they have, the title on their
        // own left edge (a card holds its title inside, so it is only inside).
        expect(m.containerLeft - m.roomLeft).toBeCloseTo(m.roomRight - m.containerRight, 0);
        if (m.titleLeft === null) return;
        if (m.width === 'card') {
          expect(m.titleLeft).toBeGreaterThanOrEqual(m.containerLeft);
          expect(m.titleLeft - m.containerLeft).toBeLessThan(64);
        } else {
          expect(m.titleLeft).toBeCloseTo(m.contentLeft, 0);
        }
      });
    }
  });
}

test.describe('390 px', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  for (const item of CASES) {
    test(`${item.name}: the same gutter, no sideways scroll`, async ({
      page,
      context,
      baseURL,
    }) => {
      const m = await open(page, context, baseURL, item);
      expect(m.width, 'the title sits in a Page').toBe(item.width);
      // --gutter on a phone: 16 px, whatever the page.
      expect(m.containerLeft).toBeCloseTo(16, 0);
      expect(m.viewport - m.containerRight).toBeCloseTo(16, 0);
      expect(m.scrollWidth).toBeLessThanOrEqual(m.viewport);
    });
  }
});

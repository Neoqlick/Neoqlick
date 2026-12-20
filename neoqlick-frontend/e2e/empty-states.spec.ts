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
import { VIDEOCHAT_TERMS_VERSION } from '../src/lib/videochat-terms';
import { overflow, smallTargets } from './touch-targets';

/*
 * A fresh account has nothing yet, so each list that can be empty shows the shared empty state: a
 * title, one sentence and at most one action, a button at its own width; no exclamation mark; and
 * nothing scrolls sideways or is under 44 px on a phone. The admin's search with no result shows it
 * too.
 */

test.use({
  isMobile: true,
  hasTouch: true,
  launchOptions: { executablePath: process.env.E2E_CHROMIUM_PATH || undefined },
});

const tag = runTag();
const member: NeoqlickUser = {
  name: `Empty ${tag}`,
  email: `empty-${tag}@neoqlick.test`,
  password: 'empty-pass-12345',
};
let token = '';

test.beforeAll(async ({ request }) => {
  token = await createNeoqlickUser(request, member);
  const auth = { Authorization: `Bearer ${token}` };
  for (const app of ['cruising', 'swipe', 'videochat']) {
    const status = await request.get(`${API_URL}/${app}/me`, { headers: auth });
    // Videochat's rules have a version of the website's, not of the API's.
    const termsVersion =
      app === 'videochat'
        ? VIDEOCHAT_TERMS_VERSION
        : ((await status.json()) as { termsVersion: string }).termsVersion;
    const onboarded = await request.put(`${API_URL}/${app}/me`, {
      headers: auth,
      data: { acceptTerms: true, consentSpecialData: true, termsVersion },
    });
    expect(onboarded.ok(), `${app}: ${await onboarded.text()}`).toBeTruthy();
  }
  // Videochat's contacts are behind its profile: the member has one, with no contact yet.
  const profile = await request.put(`${API_URL}/videochat/profile`, {
    headers: auth,
    data: {
      nickname: member.name.slice(0, 20),
      seeking: [],
      language: 'es',
      sameCountryOnly: false,
      sameLanguageOnly: false,
    },
  });
  expect(profile.ok(), await profile.text()).toBeTruthy();
});

test.afterAll(async ({ request }) => {
  await deleteNeoqlickUser(request, member);
});

async function asMember(context: BrowserContext, baseURL: string | undefined) {
  const hosts = ['', 'account', 'cruising', 'swipe', 'videochat'].map((name) =>
    neoqlickUrl(name, baseURL),
  );
  await context.addCookies(
    hosts.map((url) => ({ name: 'cq_at', value: token, url, httpOnly: true })),
  );
}

type Case = { name: string; url: (base: string | undefined) => string; admin?: boolean };
const app = (name: string, path: string) => (base: string | undefined) =>
  `${neoqlickUrl(name, base)}/es${path}`;

const PAGES: Case[] = [
  { name: 'swipe matches', url: app('swipe', '/matches') },
  { name: 'swipe my flashes', url: app('swipe', '/my-flashes') },
  { name: 'swipe archive', url: app('swipe', '/archive') },
  { name: 'swipe notifications', url: app('swipe', '/notifications') },
  { name: 'cruising messages', url: app('cruising', '/messages') },
  { name: 'cruising favourites', url: app('cruising', '/favorites') },
  { name: 'cruising my spots', url: app('cruising', '/my-spots') },
  { name: 'cruising meetups', url: app('cruising', '/meetups') },
  { name: 'cruising trips', url: app('cruising', '/trips') },
  { name: 'cruising rooms', url: app('cruising', '/rooms') },
  { name: 'cruising notifications', url: app('cruising', '/notifications') },
  { name: 'videochat contacts', url: app('videochat', '/contacts') },
  { name: 'videochat notifications', url: app('videochat', '/notifications') },
  { name: 'account inbox', url: (b) => accountUrl('/es/inbox', b) },
  {
    name: 'admin videochat, the suspicious accounts queue',
    url: (b) => adminUrl('/es/videochat/suspicious', b),
    admin: true,
  },
  {
    name: 'admin users, a search with no result',
    url: (b) => adminUrl('/es/users?q=zz-nobody-here', b),
    admin: true,
  },
];

async function open(page: Page, context: BrowserContext, baseURL: string | undefined, item: Case) {
  if (item.admin) await asAdmin(context);
  else await asMember(context, baseURL);
  await page.goto(item.url(baseURL));
  await page.waitForLoadState('networkidle');
  await page.evaluate(() => document.fonts.ready);
}

test('the map search with no result shows the empty state', async ({ page, context, baseURL }) => {
  await asMember(context, baseURL);
  await page.goto(`${neoqlickUrl('cruising', baseURL)}/es/map`);
  await page.getByRole('searchbox').first().fill(`zzzz${tag}`);
  const empty = page.locator('[data-empty-state]');
  await expect(empty).toHaveCount(1);
  await expect(empty.getByRole('heading')).toContainText(`zzzz${tag}`);
  expect(await empty.innerText()).not.toMatch(/[!¡]/);
  expect(await empty.locator('a[href], button').count()).toBe(0);
});

test('a bad id answers 404, not a streamed 200', async ({ context, baseURL }) => {
  await asMember(context, baseURL);
  const base = `${neoqlickUrl('cruising', baseURL)}/es`;
  const spot = await context.request.get(`${base}/my-spots/00000000-0000-4000-8000-000000000000`);
  expect(spot.status()).toBe(404);
  const room = await context.request.get(`${base}/rooms/ES/no-such-city-${tag}`);
  expect(room.status()).toBe(404);
});

for (const size of [
  { width: 360, height: 780 },
  { width: 390, height: 844 },
  { width: 1280, height: 800 },
]) {
  test.describe(`${size.width} px`, () => {
    test.use({ viewport: size });

    for (const item of PAGES) {
      test(`${item.name}: shows its empty state`, async ({ page, context, baseURL }) => {
        await open(page, context, baseURL, item);
        const empty = page.locator('[data-empty-state]');
        await expect(empty).toHaveCount(1);
        const title = empty.getByRole('heading');
        await expect(title).toHaveCount(1);
        await expect(title).not.toHaveText('');
        // Calm wording: no exclamation mark, a sentence under the title.
        const words = (await empty.innerText()).trim();
        expect(words).not.toMatch(/[!¡]/);
        expect(words.split('\n').filter(Boolean).length).toBeGreaterThanOrEqual(2);
        // At most one action, and at its own width.
        const actions = empty.locator('a[href], button');
        expect(await actions.count()).toBeLessThanOrEqual(1);
        if ((await actions.count()) === 1) {
          const own = await actions.first().boundingBox();
          const frame = await empty.boundingBox();
          expect(own && frame && own.width).toBeLessThan(frame!.width - 40);
        }
        if (size.width < 600) {
          expect(await overflow(page), 'sideways overflow').toEqual([]);
          expect(
            (await smallTargets(page)).map((f) => `${f.target} ${f.width}x${f.height}`),
            'controls under 44 x 44 px',
          ).toEqual([]);
        }
      });
    }
  });
}

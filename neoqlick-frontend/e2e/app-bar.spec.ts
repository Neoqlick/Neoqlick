import {
  expect,
  test as base,
  type APIRequestContext,
  type Browser,
  type Page,
} from '@playwright/test';
import { routing } from '../src/i18n/routing';
import { VIDEOCHAT_TERMS_VERSION } from '../src/lib/videochat-terms';
import {
  accountId,
  adminHeaders,
  API_URL,
  createNeoqlickUser,
  deleteNeoqlickUser,
  neoqlickUrl,
  runTag,
  signIn,
  type NeoqlickUser,
} from './helpers';
import { testPng } from './images';
import { overflow } from './touch-targets';

/*
 * The bar of the app host (app.neoqlick.localhost): Discover, Map, Create, Live and Chats from each
 * other with one sign-in, each a page load of its own; the states in which it is hidden; Create with
 * and without JavaScript; Chats for a person of one app, of the other, of both and of none; the one
 * header and its menu, with no footer; and nothing under the bar.
 */

const app = neoqlickUrl('app');
const SIZES = [
  { width: 360, height: 780 },
  { width: 390, height: 844 },
  { width: 1280, height: 800 },
];
const ENTRIES = [
  { name: 'Descubrir', path: '/es/swipe/deck' },
  { name: 'Mapa', path: '/es/cruising/map' },
  { name: 'En directo', path: '/es/videochat' },
  { name: 'Chats', path: '/es/chats' },
];

type Person = NeoqlickUser & { username: string; token: string };

const auth = (who: Person) => ({ Authorization: `Bearer ${who.token}` });

async function signUp(request: APIRequestContext, name: string): Promise<Person> {
  const tag = runTag();
  const user = {
    name,
    username: `${name}_${tag}`,
    email: `e2e-bar-${name}-${tag}@neoqlick.test`,
    password: `bar-pass-${tag}-0`,
  };
  return { ...user, token: await createNeoqlickUser(request, user) };
}

async function enter(request: APIRequestContext, who: Person, name: string) {
  let termsVersion = VIDEOCHAT_TERMS_VERSION;
  if (name !== 'videochat') {
    const status = await request.get(`${API_URL}/${name}/me`, { headers: auth(who) });
    termsVersion = ((await status.json()) as { termsVersion: string }).termsVersion;
  }
  const entered = await request.put(`${API_URL}/${name}/me`, {
    headers: auth(who),
    data: { acceptTerms: true, consentSpecialData: true, termsVersion },
  });
  expect(entered.ok(), `${who.name} enters ${name}`).toBeTruthy();
  const profile = await request.patch(`${API_URL}/${name}/profile`, {
    headers: auth(who),
    data: {},
  });
  expect(profile.ok(), `${who.name}'s profile in ${name}`).toBeTruthy();
}

/** Sends a picture as a profile photo or a Flash and gives its id. */
async function picture(
  request: APIRequestContext,
  who: Person,
  seed: number,
  path: 'photos' | 'flashes',
) {
  const sent = await request.post(`${API_URL}/swipe/${path}`, {
    headers: auth(who),
    multipart: {
      file: { name: 'photo.png', mimeType: 'image/png', buffer: testPng(seed, 720, 1280) },
      ...(path === 'flashes' ? { viewMode: 'WINDOW', audience: 'DECK' } : {}),
    },
  });
  expect(sent.ok(), `${who.name}'s ${path}: ${await sent.text()}`).toBeTruthy();
  return ((await sent.json()) as { id: string }).id;
}

/**
 * The people of a test: Ana has entered the three apps, Ben only Swipe, Cleo only Cruising and Dan
 * none. Ana has a match with Ben and a conversation with Cleo, and each has written to her. A test
 * has its own, because the list of chats answers a person 60 times a minute and a test moves faster
 * than anyone.
 */
async function world(request: APIRequestContext) {
  const ana = await signUp(request, 'ana');
  const ben = await signUp(request, 'ben');
  const cleo = await signUp(request, 'cleo');
  const dan = await signUp(request, 'dan');
  for (const name of ['swipe', 'cruising', 'videochat']) await enter(request, ana, name);
  await enter(request, ben, 'swipe');
  await enter(request, cleo, 'cruising');

  const seed = Math.floor(Math.random() * 1_000_000);
  const photos = [
    [ana, await picture(request, ben, seed, 'photos')],
    [ben, await picture(request, ana, seed + 1, 'photos')],
  ] as const;
  for (const [who, photoId] of photos) {
    const vote = await request.post(`${API_URL}/swipe/votes`, {
      headers: auth(who),
      data: { photoId, like: true },
    });
    expect(vote.ok(), await vote.text()).toBeTruthy();
  }
  const matches = await request.get(`${API_URL}/swipe/matches`, { headers: auth(ana) });
  const listed = (await matches.json()) as { items?: { id: string }[] } | { id: string }[];
  const match = (Array.isArray(listed) ? listed : listed.items!)[0]!.id;

  const opened = await request.post(`${API_URL}/cruising/conversations`, {
    headers: auth(ana),
    data: { nickname: cleo.username },
  });
  expect(opened.ok(), await opened.text()).toBeTruthy();
  const conversation = ((await opened.json()) as { id: string }).id;
  for (const [who, path, text] of [
    [ben, `swipe/matches/${match}`, 'Hola desde el match'],
    [cleo, `cruising/conversations/${conversation}`, 'Hola desde el mapa'],
  ] as const) {
    const sent = await request.post(`${API_URL}/${path}/messages`, {
      headers: auth(who),
      data: { text },
    });
    expect(sent.ok(), await sent.text()).toBeTruthy();
  }
  const remove = async () => {
    for (const user of [ana, ben, cleo, dan]) await deleteNeoqlickUser(request, user);
  };
  return { ana, ben, cleo, dan, match, conversation, remove };
}

const test = base.extend<{ w: Awaited<ReturnType<typeof world>> }>({
  w: async ({ request }, use) => {
    const made = await world(request);
    await use(made);
    await made.remove();
  },
});

/** A browser with a person's session on the app host, as if they had signed in there. */
async function as(
  browser: Browser,
  who: Person,
  options: Parameters<Browser['newContext']>[0] = {},
): Promise<Page> {
  const context = await browser.newContext({ locale: 'es-ES', ...options });
  await context.addCookies([{ name: 'cq_at', value: who.token, url: app, httpOnly: true }]);
  return context.newPage();
}

test.use({
  launchOptions: {
    executablePath: process.env.E2E_CHROMIUM_PATH || undefined,
    args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
  },
});

const bar = (page: Page) => page.getByTestId('shell-bar');
const entry = (page: Page, name: string) =>
  bar(page).getByRole('link', { name: new RegExp(`^${name}`) });

test('the five entries from each other: one sign-in, a page load each, and nothing under the bar', async ({
  browser,
  request,
  w,
}) => {
  test.setTimeout(180_000);
  // Someone for Ana's deck, so its card and buttons are there to be covered.
  const fay = await signUp(request, 'fay');
  await enter(request, fay, 'swipe');
  await picture(request, fay, Math.floor(Math.random() * 1_000_000), 'photos');
  const context = await browser.newContext({ locale: 'es-ES' });
  const page = await context.newPage();
  try {
    await signIn(page, w.ana, '/es/swipe/deck', app);
    await expect(page).toHaveURL(`${app}/es/swipe/deck`);
    const elsewhere: string[] = [];
    page.on('framenavigated', (frame) => {
      if (frame === page.mainFrame() && !frame.url().startsWith(app)) elsewhere.push(frame.url());
    });

    for (const size of SIZES) {
      await page.setViewportSize(size);
      const at = `${size.width}px`;
      await page.goto(`${app}/es/swipe/deck`);
      // From every entry to every other one.
      for (const from of ENTRIES) {
        for (const to of ENTRIES) {
          if (from === to) continue;
          if (!page.url().endsWith(from.path)) await entry(page, from.name).click();
          await expect(page).toHaveURL(`${app}${from.path}`);
          await page.evaluate(() => Object.assign(window, { sameDocument: true }));
          await entry(page, to.name).click();
          await expect(page).toHaveURL(`${app}${to.path}`);
          const kept = await page.evaluate(() => 'sameDocument' in window);
          expect(kept, `${at}: ${from.name} to ${to.name} is a page load`).toBe(false);
        }
      }

      for (const { name, path } of ENTRIES) {
        await page.goto(`${app}${path}`);
        const nav = bar(page);
        await expect(nav.getByRole('link')).toHaveCount(5);
        if (name === 'Descubrir') {
          await expect(page.getByRole('button', { name: 'Me gusta', exact: true })).toBeVisible();
        }
        await expect(entry(page, name)).toHaveAttribute('aria-current', 'page');
        await expect(nav.locator('[aria-current]')).toHaveCount(1);
        for (const link of await nav.getByRole('link').all()) {
          const box = (await link.boundingBox())!;
          expect(box.height, `${at} ${path}`).toBeGreaterThanOrEqual(44);
          expect(box.width, `${at} ${path}`).toBeGreaterThanOrEqual(44);
          await expect(link.locator('svg')).toBeVisible();
        }
        // At the bottom of a phone's screen, in the header of a wide one.
        const box = (await nav.boundingBox())!;
        if (size.width < 1024) expect(Math.round(box.y + box.height)).toBe(size.height);
        else expect(box.y + box.height).toBeLessThanOrEqual(80);

        await expect(page.locator('footer, [role="contentinfo"]')).toHaveCount(0);
        expect(await overflow(page), `${at} ${path}`).toEqual([]);
        expect(await underTheBar(page), `${at} ${path}`).toEqual([]);
      }
    }
    expect(elsewhere).toEqual([]);
  } finally {
    await context.close();
    await deleteNeoqlickUser(request, fay);
  }
});

/**
 * The page's controls that the bar covers once each is scrolled into view, as a finger or the Tab
 * key would bring it, and any box fixed or stuck to the screen that touches the bar.
 */
async function underTheBar(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const nav = document.querySelector('[data-testid="shell-bar"]')!;
    if (getComputedStyle(nav).position !== 'fixed') return [];
    const found: string[] = [];
    const name = (el: Element) =>
      `${el.tagName.toLowerCase()} "${(el.getAttribute('aria-label') || el.textContent || '').trim().slice(0, 40)}"`;
    for (const el of document.querySelectorAll(
      'main a[href], main button, main input, main select',
    )) {
      if (!el.checkVisibility({ visibilityProperty: true })) continue;
      if (el.getBoundingClientRect().width < 2) continue;
      el.scrollIntoView({ block: 'nearest', behavior: 'instant' });
      const box = el.getBoundingClientRect();
      const top = nav.getBoundingClientRect().top;
      if (box.bottom > top + 1 && box.top < innerHeight) found.push(`${name(el)} under the bar`);
    }
    for (const el of document.querySelectorAll('main *')) {
      const { position } = getComputedStyle(el);
      if (position !== 'fixed' && position !== 'sticky') continue;
      if (!el.checkVisibility({ visibilityProperty: true })) continue;
      const box = el.getBoundingClientRect();
      if (
        box.height > 0 &&
        box.bottom > nav.getBoundingClientRect().top + 1 &&
        position === 'fixed'
      ) {
        found.push(`${name(el)} is fixed over the bar`);
      }
    }
    scrollTo({ top: 0, behavior: 'instant' });
    return found;
  });
}

test('the camera opens in the video chat room after coming from the map', async ({
  browser,
  w,
}) => {
  const page = await as(browser, w.ana, { permissions: ['camera', 'microphone'] });
  try {
    for (const size of SIZES) {
      await page.setViewportSize(size);
      await page.goto(`${app}/es/cruising/map`);
      await expect(page.locator('.leaflet-container')).toBeVisible();
      await entry(page, 'En directo').click();
      await expect(page.getByRole('link', { name: 'Ver los Directos' })).toHaveAttribute(
        'href',
        '/es/swipe/live',
      );
      await page.getByRole('link', { name: 'Entrar al videochat' }).first().click();
      await expect(page).toHaveURL(`${app}/es/videochat/room`);
      // The room, before a call, is a page of Live like any other.
      await expect(entry(page, 'En directo')).toHaveAttribute('aria-current', 'true');
      await page.getByRole('button', { name: 'Activar cámara y empezar' }).click();
      await expect(page.getByText('Buscando a alguien…')).toBeVisible();
      await expect(page.locator('video:visible').first()).toBeVisible();

      await expect(bar(page)).toBeHidden();
      if (size.width < 640) {
        // On a phone the call has the whole screen: the way out is its X, twice (end, then leave).
        await page.getByRole('button', { name: 'Parar', exact: true }).click();
        await page.getByRole('button', { name: 'Salir', exact: true }).click();
        await expect(page.getByRole('button', { name: 'Activar cámara y empezar' })).toBeVisible();
        await expect(bar(page)).toBeVisible();
        continue;
      }
      // Elsewhere the header is there, and its links ask before they end the call.
      const asked: string[] = [];
      page.once('dialog', (dialog) => {
        asked.push(dialog.message());
        void dialog.dismiss();
      });
      await page.getByRole('link', { name: 'Inicio de Neoqlick' }).click();
      expect(asked).toHaveLength(1);
      expect(asked[0]).toContain('Estás en una llamada');
      await expect(page).toHaveURL(`${app}/es/videochat/room`);
      await expect(page.locator('video:visible').first()).toBeVisible();
      page.once('dialog', (dialog) => void dialog.accept());
      await page.getByRole('link', { name: 'Inicio de Neoqlick' }).click();
      await expect(page).toHaveURL(`${app}/es/swipe/deck`);
      await expect(bar(page)).toBeVisible();
    }
  } finally {
    await page.context().close();
  }
});

test('the bar is hidden in a broadcast, the Flash viewer and composer and an open conversation', async ({
  browser,
  request,
  w,
}) => {
  test.setTimeout(120_000);
  const flash = await picture(request, w.ana, 13, 'flashes');
  const page = await as(browser, w.ana, { permissions: ['camera', 'microphone'] });
  try {
    for (const size of SIZES) {
      await page.setViewportSize(size);
      for (const [path, shown] of [
        [`/es/swipe/matches/${w.match}`, page.locator('ol').getByText('Hola desde el match')],
        [`/es/cruising/messages/${w.conversation}`, page.getByText('Hola desde el mapa')],
        ['/es/swipe/create', page.getByRole('dialog', { name: 'Flash' })],
        [`/es/swipe/flash/${flash}`, page.locator('[data-tabbar-hidden]')],
      ] as const) {
        await page.goto(`${app}${path}`);
        await expect(shown.first(), path).toBeVisible();
        await expect(bar(page), `${size.width}px ${path}`).toBeHidden();
        expect(await overflow(page), `${size.width}px ${path}`).toEqual([]);
      }

      // Back from a conversation is Chats, by the browser's Back and by the page's own link (at one
      // width: the way back does not depend on it).
      if (size.width !== 390) continue;
      for (const [name, path] of [
        [w.ben.username, `/es/swipe/matches/${w.match}`],
        [w.cleo.username, `/es/cruising/messages/${w.conversation}`],
      ] as const) {
        await page.goto(`${app}/es/chats`);
        await page
          .getByRole('main')
          .getByRole('link', { name: new RegExp(name) })
          .click();
        await expect(page).toHaveURL(`${app}${path}`);
        await expect(bar(page)).toBeHidden();
        // Nothing of the composer is under a bar: the field and its button are both free.
        await page.getByPlaceholder('Escribe un mensaje…').click();
        await page.goBack();
        await expect(page).toHaveURL(`${app}/es/chats`);
        await expect(bar(page)).toBeVisible();
        await page.goForward();
        await page.getByRole('link', { name: 'Volver a Chats' }).click();
        await expect(page).toHaveURL(`${app}/es/chats`);
      }
    }

    // Going live and the broadcast itself are a layer of their own, with their own way out.
    await page.goto(`${app}/es/swipe/live/go`);
    await expect(bar(page)).toBeHidden();
    await page.getByLabel('Título del directo').fill('Un rato de charla');
    await page.getByRole('button', { name: 'Empezar directo' }).click();
    const end = page.getByRole('button', { name: 'Finalizar directo' });
    await expect(end.first()).toBeVisible();
    for (const size of SIZES) {
      await page.setViewportSize(size);
      await expect(bar(page), `${size.width}px, on air`).toBeHidden();
    }
    // Its button asks before it ends; then the bar is back.
    await end.first().click();
    await expect(page.locator('html')).toHaveAttribute('data-nq-realtime', '1');
    await end.last().click();
    await expect(page.getByText('Tu directo ha terminado')).toBeVisible();
    await expect(bar(page)).toBeVisible();
  } finally {
    await page.context().close();
  }
});

test('an app not entered shows its entry under the same bar, and a suspension leaves the rest', async ({
  browser,
  request,
  w,
}) => {
  test.setTimeout(120_000);
  const page = await as(browser, w.dan);
  const other = await as(browser, w.ana);
  try {
    /** What the bar is made of, but its count and the entry of the page. */
    const drawn = (of: Page) =>
      bar(of).evaluate((nav) => {
        const copy = nav.cloneNode(true) as HTMLElement;
        for (const link of copy.querySelectorAll('a')) link.removeAttribute('aria-current');
        for (const count of copy.querySelectorAll('a[href$="/chats"] > :nth-child(n+3)'))
          count.remove();
        for (const count of copy.querySelectorAll('a[href$="/chats"] svg ~ *')) count.remove();
        return copy.innerHTML;
      });
    for (const size of SIZES) {
      await page.setViewportSize(size);
      await other.setViewportSize(size);
      for (const path of ['/es/swipe/deck', '/es/cruising/me', '/es/videochat/room']) {
        await page.goto(`${app}${path}`);
        await expect(page.locator('main input[type="checkbox"]').first(), path).toBeVisible();
        await expect(bar(page), path).toBeVisible();
        await other.goto(`${app}${path}`);
        // Someone who has entered them all is shown the very same bar.
        expect(await drawn(page), path).toBe(await drawn(other));
      }
      // Nobody to be told by: no app entered, no bell.
      await expect(page.getByTestId('notification-bell')).toHaveCount(0);
      // The actions of Create lead to the entry of their app.
      for (const [action, path] of [
        ['Flash', '/es/swipe/create'],
        ['Emitir en directo', '/es/swipe/live/go'],
        ['Proponer un lugar', '/es/cruising/new'],
      ] as const) {
        await page.goto(`${app}/es/chats`);
        await entry(page, 'Crear').click();
        await page
          .getByRole('dialog')
          .getByRole('link', { name: new RegExp(`^${action}`) })
          .click();
        await expect(page).toHaveURL(`${app}${path}`);
        await expect(page.getByLabel(/Tengo 18 años o más|18 años/).first(), path).toBeVisible();
        await expect(bar(page), path).toBeVisible();
      }
    }

    // Suspended in Swipe: that app says it, and the map and Chats go on.
    const userId = await accountId(request, w.ana.token);
    const suspended = await request.post(`${API_URL}/admin/swipe/users/${userId}/suspend`, {
      headers: await adminHeaders(),
      data: { duration: '24h', category: 'SPAM', reason: 'Prueba de la barra' },
    });
    expect(suspended.ok(), await suspended.text()).toBeTruthy();
    try {
      for (const size of SIZES) {
        await other.setViewportSize(size);
        await other.goto(`${app}/es/swipe/deck`);
        await expect(other.getByRole('link', { name: /avisos|decisiones/i }).first()).toBeVisible();
        await expect(entry(other, 'Descubrir')).toHaveAttribute('aria-current', 'page');
        await entry(other, 'Mapa').click();
        await expect(other.locator('.leaflet-container')).toBeVisible();
        await entry(other, 'Chats').click();
        const note = other.getByRole('main').getByRole('link', { name: 'Abrir Swipe' });
        await expect(note).toHaveAttribute('href', '/es/swipe/deck');
        const chats = other.getByRole('main');
        await expect(chats.getByRole('link', { name: new RegExp(w.cleo.username) })).toBeVisible();
        await expect(chats.getByText(w.ben.username)).toHaveCount(0);
      }
    } finally {
      const lifted = await request.delete(`${API_URL}/admin/swipe/users/${userId}/suspension`, {
        headers: await adminHeaders(),
      });
      expect(lifted.ok()).toBeTruthy();
    }
  } finally {
    await page.context().close();
    await other.context().close();
  }
});

test('an account that is not complete fills it in first, with no bar', async ({
  browser,
  request,
}) => {
  const tag = runTag();
  const user = {
    name: 'Eva',
    email: `e2e-bar-eva-${tag}@neoqlick.test`,
    password: `bar-pass-${tag}-0`,
  };
  const made = await request.post(`${API_URL}/admin/users`, {
    headers: await adminHeaders(),
    data: { ...user, role: 'CLIENT', locale: 'es' },
  });
  expect(made.ok(), await made.text()).toBeTruthy();
  const context = await browser.newContext({ locale: 'es-ES' });
  try {
    const page = await context.newPage();
    await signIn(page, user, '/es/chats', app);
    await expect(page).toHaveURL(/account\.[^/]+\/es\/complete/);
    await expect(bar(page)).toHaveCount(0);
  } finally {
    await context.close();
    await deleteNeoqlickUser(request, user);
  }
});

test.describe('Chats', () => {
  /**
   * The page's HTML without what is the same for everyone: the addresses of the bar and of Create,
   * and the names of the service workers' files (the router lists the site's root in every page).
   */
  const html = async (page: Page) =>
    (await (await page.context().request.get(`${app}/es/chats`)).text()).replaceAll(
      /\/es\/(?:swipe\/(?:deck|create|live\/go)|cruising\/(?:map|new)|videochat)(?![\w/-])|(?:cruising|swipe|videochat)-sw\.js/g,
      '',
    );
  /** Where the page's source has a name, with what is around it (its whole source says too much). */
  const naming = (source: string, name: RegExp) =>
    [...source.matchAll(new RegExp(`.{0,40}(?:${name.source}).{0,40}`, 'gi'))].map((m) => m[0]);
  const rows = (page: Page) => page.getByRole('main').locator('li > a[rel="noreferrer"]');

  test('one app: a plain list that never says the other’s name', async ({ browser, w }) => {
    for (const [who, other, row, path, empty] of [
      [w.ben, /cruising/i, w.ana.username, `/es/swipe/matches/${w.match}`, 'swipe'],
      [w.cleo, /swipe/i, w.ana.username, `/es/cruising/messages/${w.conversation}`, 'cruising'],
    ] as const) {
      const page = await as(browser, who);
      try {
        const source = await html(page);
        expect(source.includes(row), who.name).toBe(true);
        expect(naming(source, other), who.name).toEqual([]);
        expect(naming(source, /Hola desde/), who.name).toEqual([]);
        for (const size of SIZES) {
          await page.setViewportSize(size);
          await page.goto(`${app}/es/chats?app=${empty === 'swipe' ? 'cruising' : 'swipe'}`);
          // No filter, not even one from the address, and no app on the row.
          await expect(rows(page)).toHaveCount(1);
          await expect(rows(page)).toHaveAttribute('href', path);
          await expect(rows(page)).toHaveAccessibleName(new RegExp(`^${row}`));
          await expect(page.getByRole('navigation', { name: 'Filtrar por app' })).toHaveCount(0);
          await expect(page.getByRole('main')).not.toContainText(/Swipe|Cruising/);
          expect(await overflow(page)).toEqual([]);
        }
      } finally {
        await page.context().close();
      }
    }
  });

  test('both apps: one list, each row with its app, and the filters', async ({ browser, w }) => {
    const page = await as(browser, w.ana);
    try {
      for (const size of SIZES) {
        await page.setViewportSize(size);
        await page.goto(`${app}/es/chats`);
        await expect(rows(page)).toHaveCount(2);
        const swipe = page.getByRole('link', {
          name: new RegExp(`^Swipe, ${w.ben.username}`),
        });
        const cruising = page.getByRole('link', {
          name: new RegExp(`^Cruising, ${w.cleo.username}`),
        });
        await expect(swipe).toHaveAttribute('href', `/es/swipe/matches/${w.match}`);
        await expect(cruising).toHaveAttribute('href', `/es/cruising/messages/${w.conversation}`);
        await expect(page.getByText('Hola desde')).toHaveCount(0);
        await page
          .getByRole('navigation', { name: 'Filtrar por app' })
          .getByRole('link', { name: 'Cruising' })
          .click();
        await expect(page).toHaveURL(`${app}/es/chats?app=cruising`);
        await expect(rows(page)).toHaveCount(1);
        expect(await overflow(page)).toEqual([]);
        expect(await underTheBar(page)).toEqual([]);
      }
    } finally {
      await page.context().close();
    }
  });

  test('no app: an empty state that names none and leads to Discover', async ({ browser, w }) => {
    const page = await as(browser, w.dan);
    try {
      expect(naming(await html(page), /cruising|swipe|videochat/)).toEqual([]);
      await page.goto(`${app}/es/chats`);
      await expect(page.getByRole('heading', { name: 'Aún no hay chats' })).toBeVisible();
      await page.getByRole('main').getByRole('link', { name: 'Descubrir gente' }).click();
      await expect(page).toHaveURL(`${app}/es/swipe/deck`);
    } finally {
      await page.context().close();
    }
  });

  test('the unread count is on the bar, in words too, and goes when they are read', async ({
    browser,
    request,
    w,
  }) => {
    for (const [url, who] of [
      [`swipe/matches/${w.match}`, w.ben],
      [`cruising/conversations/${w.conversation}`, w.cleo],
    ] as const) {
      const sent = await request.post(`${API_URL}/${url}/messages`, {
        headers: auth(who),
        data: { text: 'Hola desde aquí' },
      });
      expect(sent.ok(), await sent.text()).toBeTruthy();
    }
    const page = await as(browser, w.ana);
    try {
      await page.goto(`${app}/es/cruising/map`);
      await expect(entry(page, 'Chats')).toHaveAccessibleName('Chats , 2 chats sin leer');
      await page.goto(`${app}/es/swipe/matches/${w.match}`);
      await page.goto(`${app}/es/chats`);
      await expect(entry(page, 'Chats')).toHaveAccessibleName('Chats , 1 chat sin leer');
      await rows(page).filter({ hasText: w.cleo.username }).click();
      await page.goBack();
      // Whether the browser kept the page or asked for it again, the count is the new one.
      await expect(entry(page, 'Chats')).toHaveAccessibleName('Chats');
    } finally {
      await page.context().close();
    }
  });

  test('works without JavaScript, as Create does', async ({ browser, w }) => {
    const page = await as(browser, w.ana, { javaScriptEnabled: false });
    try {
      for (const size of SIZES) {
        await page.setViewportSize(size);
        await page.goto(`${app}/es/chats`);
        await expect(rows(page)).toHaveCount(2);
        await entry(page, 'Crear').click();
        await expect(page).toHaveURL(`${app}/es/create`);
        await expect(entry(page, 'Crear')).toHaveAttribute('aria-current', 'page');
        const actions = page.getByRole('main').getByRole('listitem').getByRole('link');
        await expect(actions).toHaveCount(3);
        expect(await actions.evaluateAll((all) => all.map((a) => a.getAttribute('href')))).toEqual([
          '/es/swipe/create',
          '/es/swipe/live/go',
          '/es/cruising/new',
        ]);
        expect(await overflow(page)).toEqual([]);
        await actions.last().click();
        await expect(page).toHaveURL(`${app}/es/cruising/new`);
        await expect(entry(page, 'Crear')).toHaveAttribute('aria-current', 'true');
      }
    } finally {
      await page.context().close();
    }
  });
});

test('Create is a sheet: Escape, its button and a tap outside close it', async ({ browser, w }) => {
  const page = await as(browser, w.ana);
  try {
    for (const size of SIZES) {
      await page.setViewportSize(size);
      await page.goto(`${app}/es/chats`);
      const sheet = page.getByRole('dialog', { name: 'Crear' });
      for (const close of [
        () => page.keyboard.press('Escape'),
        () => sheet.getByRole('button', { name: 'Cerrar' }).click(),
        () => page.mouse.click(5, 5),
      ]) {
        await entry(page, 'Crear').focus();
        await page.keyboard.press('Enter');
        await expect(sheet).toBeVisible();
        await expect(sheet.getByRole('link')).toHaveCount(3);
        const box = (await sheet.boundingBox())!;
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(size.width);
        expect(box.y + box.height).toBeLessThanOrEqual(size.height);
        await close();
        await expect(sheet).toBeHidden();
        await expect(entry(page, 'Crear')).toBeFocused();
        await expect(page).toHaveURL(`${app}/es/chats`);
      }
    }
  } finally {
    await page.context().close();
  }
});

test('one header: the picture opens a menu with what the bar does not have, and links stay here', async ({
  browser,
  w,
}) => {
  const page = await as(browser, w.ana);
  try {
    for (const size of SIZES) {
      await page.setViewportSize(size);
      for (const [path, own] of [
        ['/es/swipe/deck', '/es/swipe/rules'],
        ['/es/cruising/map', '/es/cruising/rules'],
        ['/es/videochat', '/es/videochat/rules'],
        ['/es/chats', null],
      ] as const) {
        await page.goto(`${app}${path}`);
        const header = page.locator('header').first();
        await expect(header.getByRole('button', { name: /Apps de Neoqlick/ })).toHaveCount(0);
        // The logo, the bar, the bell and the picture, and no app's name among them.
        expect(await header.innerText()).not.toMatch(/cruising|swipe|videochat|18\+/i);
        await header.getByRole('button', { name: `Menú — ${w.ana.username}` }).click();
        const menu = page.getByRole('dialog', { name: 'Menú' });
        await expect(menu).toBeVisible();
        // (The languages lead to this very page.)
        const links = await menu
          .locator('a:not([hreflang])')
          .evaluateAll((all) => all.map((link) => link.getAttribute('href')!));
        for (const covered of ENTRIES.map((e) => e.path)) expect(links).not.toContain(covered);
        if (own) expect(links).toContain(own);
        expect(links.some((href) => href.startsWith('mailto:'))).toBe(true);
        expect(links.some((href) => /account\./.test(href))).toBe(true);
        // Nothing of the menu leads to an app's own host.
        for (const href of links) expect(href).not.toMatch(/\/\/(cruising|swipe|videochat)\./);
        await expect(menu.getByRole('button', { name: /^(Salir|Cerrar sesión)$/ })).toBeVisible();
        await page.keyboard.press('Escape');
      }
    }

    // The bell counts every app's and opens them all; each entry opens on this host.
    await page.getByTestId('notification-bell').click();
    await expect(page).toHaveURL(/\/es\/cruising\/notifications\?app=all$/);
    await expect(bar(page).locator('[aria-current]')).toHaveCount(0);
    const targets = await page
      .getByRole('main')
      .locator('a[rel="noreferrer"]')
      .evaluateAll((all) => all.map((link) => link.getAttribute('href')!));
    expect(targets).toContain(`/es/swipe/matches/${w.match}`);
    expect(targets).toContain(`/es/cruising/messages/${w.conversation}`);
    for (const href of targets) expect(href).toMatch(/^\/es\/(swipe|cruising|videochat)\//);
    for (const path of ['/es/swipe/matches', '/es/cruising/messages']) {
      await page.goto(`${app}${path}`);
      await expect(page.getByRole('link', { name: 'Bandeja de entrada' })).toHaveAttribute(
        'href',
        '/es/chats',
      );
    }
  } finally {
    await page.context().close();
  }
});

test('the bar fits a narrow phone in every language', async ({ browser, w }) => {
  const page = await as(browser, w.ana);
  try {
    for (const locale of routing.locales) {
      for (const size of [
        { width: 360, height: 780 },
        { width: 1280, height: 800 },
      ]) {
        await page.setViewportSize(size);
        await page.goto(`${app}/${locale}/chats`);
        const labels = await bar(page)
          .getByRole('link')
          .evaluateAll((links) =>
            links.map((link) => {
              const label = link.children[1]!;
              const line = parseFloat(getComputedStyle(label).lineHeight);
              const box = label.getBoundingClientRect();
              const around = link.getBoundingClientRect();
              return {
                text: label.textContent!,
                lines: Math.round(box.height / line),
                inside: box.left >= around.left && box.right <= around.right,
              };
            }),
          );
        for (const label of labels) expect(label).toMatchObject({ lines: 1, inside: true });
        expect(await overflow(page), `${locale} ${size.width}`).toEqual([]);
        const header = (await page.locator('header').first().boundingBox())!;
        expect(header.height, `${locale} ${size.width}: the header is one row`).toBeLessThan(70);
      }
    }
  } finally {
    await page.context().close();
  }
});

test('the first visit’s tour of the map sits above the bar', async ({ browser, w }) => {
  const context = await browser.newContext({ locale: 'es-ES' });
  await context.addCookies([{ name: 'cq_at', value: w.cleo.token, url: app, httpOnly: true }]);
  const page = await context.newPage();
  try {
    for (const size of SIZES.slice(0, 2)) {
      await page.setViewportSize(size);
      await page.goto(`${app}/es/cruising/map`);
      const tour = page.locator('[class*="_tour"]').first();
      await expect(tour).toBeVisible();
      const [card, nav] = [(await tour.boundingBox())!, (await bar(page).boundingBox())!];
      expect(card.y + card.height).toBeLessThanOrEqual(nav.y + 1);
      await entry(page, 'Descubrir').click();
      await expect(page).toHaveURL(`${app}/es/swipe/deck`);
    }
  } finally {
    await context.close();
  }
});

test('on an iPhone the bar, the header, the menu and a conversation keep clear of the screen’s edges', async ({
  browser,
  w,
}) => {
  test.setTimeout(120_000);
  const EDGE = { top: 59, bottom: 34, left: 0, right: 0 };
  const size = { width: 402, height: 874 };
  const page = await as(browser, w.ana, { viewport: size });
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: EDGE });
  const shot = async (name: string) => {
    if (process.env.SHOTS)
      await page.screenshot({ path: `${process.env.SHOTS}/edges-${name}.png` });
  };
  try {
    for (const { name, path } of ENTRIES) {
      await page.goto(`${app}${path}`);
      await expect(page.locator('meta[name="viewport"]')).toHaveAttribute(
        'content',
        /viewport-fit=cover/,
      );
      await expect(entry(page, name)).toBeVisible();
      await shot(name);
      // The background goes down to the edge; what is touched stops above the home indicator.
      const nav = (await bar(page).boundingBox())!;
      expect(Math.round(nav.y + nav.height), path).toBe(size.height);
      for (const link of await bar(page).getByRole('link').all()) {
        const box = (await link.boundingBox())!;
        expect(box.y + box.height, path).toBeLessThanOrEqual(size.height - EDGE.bottom);
      }
      const logo = (await page.locator('[data-shell-header] > a').boundingBox())!;
      expect(logo.y, path).toBeGreaterThanOrEqual(EDGE.top);
      expect(await underTheBar(page), path).toEqual([]);
    }

    await page.goto(`${app}/es/chats`);
    await page.locator('[data-shell-header] button[aria-haspopup="dialog"]').click();
    const close = page.getByRole('dialog').getByRole('button').first();
    await expect(close).toBeVisible();
    await shot('menu');
    expect((await close.boundingBox())!.y).toBeGreaterThanOrEqual(EDGE.top);

    for (const path of [`swipe/matches/${w.match}`, `cruising/messages/${w.conversation}`]) {
      await page.goto(`${app}/es/${path}`);
      const field = page.locator('main form').getByRole('textbox').last();
      await expect(field).toBeVisible();
      await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
      await shot(path.split('/')[0]!);
      const box = (await field.boundingBox())!;
      expect(box.y + box.height, path).toBeLessThanOrEqual(size.height - EDGE.bottom);
    }
  } finally {
    await page.context().close();
  }
});

/** Pictures of the five sections, only when a folder is asked for (`BAR_SHOTS`). */
test('pictures of the five sections', async ({ browser, request, w }) => {
  test.skip(!process.env.BAR_SHOTS, 'no folder for the pictures');
  const fay = await signUp(request, 'fay');
  await enter(request, fay, 'swipe');
  await picture(request, fay, 21, 'photos');
  const page = await as(browser, w.ana);
  try {
    for (const size of SIZES.slice(1)) {
      await page.setViewportSize(size);
      for (const [name, path] of [
        ['discover', '/es/swipe/deck'],
        ['map', '/es/cruising/map'],
        ['live', '/es/videochat'],
        ['chats', '/es/chats'],
        ['create', '/es/chats'],
      ] as const) {
        await page.goto(`${app}${path}`, { waitUntil: 'networkidle' });
        if (name === 'create') await entry(page, 'Crear').click();
        const skip = page.getByRole('button', { name: 'Saltar' });
        if (name === 'map' && (await skip.isVisible())) await skip.click();
        await page.waitForTimeout(500);
        await page.screenshot({ path: `${process.env.BAR_SHOTS}/${name}-${size.width}.png` });
      }
    }
  } finally {
    await page.context().close();
    await deleteNeoqlickUser(request, fay);
  }
});

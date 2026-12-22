import {
  expect,
  test,
  type APIRequestContext,
  type Browser,
  type BrowserContext,
  type Page,
} from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { VIDEOCHAT_TERMS_VERSION } from '../src/lib/videochat-terms';
import {
  API_URL,
  createNeoqlickUser,
  deleteNeoqlickUser,
  neoqlickUrl,
  runTag,
  type NeoqlickUser,
} from './helpers';
import { overflow } from './touch-targets';

/*
 * Neoqlick as the one app to install, on the app host: its manifest and home screen name, its
 * worker with the offline page, the invitation and the notice in the older apps, and the push
 * switches of two apps on one device. A browser under test has no push service, so the browser's
 * subscription is a made-up one (its endpoint is kept like the real one, per origin); everything
 * after it is the real website and the real API.
 */

const app = neoqlickUrl('app');
const SIZES = [
  { width: 360, height: 780 },
  { width: 390, height: 844 },
  { width: 1280, height: 800 },
];
const IPHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1';

type Person = NeoqlickUser & { username: string; token: string };
const auth = (who: Person) => ({ Authorization: `Bearer ${who.token}` });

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
  expect(entered.ok(), `enters ${name}`).toBeTruthy();
  const profile = await request.patch(`${API_URL}/${name}/profile`, {
    headers: auth(who),
    data: {},
  });
  expect(profile.ok(), `the profile in ${name}`).toBeTruthy();
}

let ana: Person;

test.beforeAll(async ({ request }) => {
  const tag = runTag();
  const user = {
    name: 'ana',
    username: `ana_${tag}`,
    email: `e2e-install-${tag}@neoqlick.test`,
    password: `install-pass-${tag}-0`,
  };
  ana = { ...user, token: await createNeoqlickUser(request, user) };
  for (const name of ['swipe', 'cruising', 'videochat']) await enter(request, ana, name);
});

test.afterAll(async ({ request }) => {
  await deleteNeoqlickUser(request, ana);
});

/** A browser with Ana's session on a host. */
async function as(
  browser: Browser,
  options: Parameters<Browser['newContext']>[0] = {},
  host = app,
): Promise<{ page: Page; context: BrowserContext }> {
  const context = await browser.newContext({ locale: 'es-ES', ...options });
  await context.addCookies([{ name: 'cq_at', value: ana.token, url: host, httpOnly: true }]);
  return { context, page: await context.newPage() };
}

const bar = (page: Page) => page.getByTestId('shell-bar');
const invitation = (page: Page) => page.getByRole('region', { name: 'Instala Neoqlick' });

/** The browser offers to install the page, as Chrome does when it sees a manifest and a worker. */
async function offerInstall(page: Page) {
  // The listener is there once the page is hydrated: offered until the page takes it.
  await expect(async () => {
    const taken = await page.evaluate(() => {
      const event = Object.assign(new Event('beforeinstallprompt', { cancelable: true }), {
        prompt: async () => {
          document.documentElement.dataset.prompted = 'true';
        },
        userChoice: Promise.resolve({ outcome: 'accepted' }),
      });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    });
    expect(taken).toBe(true);
  }).toPass();
}

test('the app host installs as Neoqlick, whatever page it is installed from', async ({
  browser,
}) => {
  const { context, page } = await as(browser);
  try {
    for (const path of ['/es/swipe/deck', '/es/cruising/map', '/es/videochat', '/es/chats']) {
      await page.goto(`${app}${path}`);
      const head = await page.evaluate(() => ({
        manifest: document.querySelector('link[rel="manifest"]')?.getAttribute('href'),
        apple: document
          .querySelector('meta[name="apple-mobile-web-app-title"]')
          ?.getAttribute('content'),
        capable: document
          .querySelector('meta[name="mobile-web-app-capable"]')
          ?.getAttribute('content'),
        icon: document.querySelector('link[rel="apple-touch-icon"]')?.getAttribute('href'),
      }));
      expect(head, path).toEqual({
        manifest: '/manifest.webmanifest',
        apple: 'Neoqlick',
        capable: 'yes',
        icon: '/neoqlick/png/apple-touch-icon.png',
      });
    }
    const manifest = await (await page.request.get(`${app}/manifest.webmanifest`)).json();
    expect(manifest).toMatchObject({
      id: '/neoqlick',
      name: 'Neoqlick',
      short_name: 'Neoqlick',
      start_url: '/',
      scope: '/',
      display: 'standalone',
    });
    expect(JSON.stringify(manifest)).not.toMatch(/cruising|swipe|video/i);
    for (const icon of manifest.icons as { src: string }[]) {
      expect((await page.request.get(`${app}${icon.src}`)).ok(), icon.src).toBeTruthy();
    }
    // What the installed app opens.
    await page.goto(`${app}${manifest.start_url}`);
    await expect(page).toHaveURL(`${app}/es/swipe/deck`);
  } finally {
    await context.close();
  }
});

test('the worker registers by itself; with no connection there is the offline page with the bar, and nothing of the person', async ({
  browser,
}) => {
  const { context, page } = await as(browser);
  try {
    await page.goto(`${app}/es/chats`);
    const script = await page.evaluate(async () => {
      const registration = await navigator.serviceWorker.ready;
      return new URL(registration.active!.scriptURL).pathname;
    });
    expect(script).toBe('/app-sw.js');
    await page.reload();
    await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
    // Pages of the person visited while the worker watches.
    for (const path of ['/es/chats', '/es/swipe/me', '/es/cruising/map']) {
      await page.goto(`${app}${path}`);
    }
    await page.waitForTimeout(500);
    const kept = await page.evaluate(async () => {
      const urls: string[] = [];
      for (const name of await caches.keys()) {
        for (const request of await (await caches.open(name)).keys()) {
          urls.push(new URL(request.url).pathname);
        }
      }
      return urls;
    });
    expect(kept).toContain('/app-offline.html');
    for (const url of kept) {
      expect(url).toMatch(
        /^(\/app-offline\.html|\/neoqlick\/(png|svg)\/[\w.-]+|\/_next\/static\/.+)$/,
      );
    }

    await context.setOffline(true);
    for (const size of SIZES) {
      await page.setViewportSize(size);
      await page.goto(`${app}/es/swipe/me`).catch(() => undefined);
      await expect(page.getByRole('heading', { level: 1 })).toHaveText('No tienes conexión');
      const nav = page.getByRole('navigation', { name: 'Neoqlick' });
      await expect(nav).toHaveCount(1);
      await expect(nav.getByRole('link')).toHaveText([
        'Descubrir',
        'Mapa',
        'Crear',
        'En directo',
        'Chats',
      ]);
      const box = (await nav.boundingBox())!;
      if (size.width < 1024) expect(Math.round(box.y + box.height)).toBe(size.height);
      else expect(box.y).toBe(0);
      for (const link of await page.getByRole('link').all()) {
        expect((await link.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      }
      expect(await page.locator('body').innerText()).not.toMatch(/cruising|swipe|videochat/i);
      expect(await overflow(page), `${size.width}px`).toEqual([]);
    }
    // A link of the bar leads to its own page, here the same one in another language's address.
    await page.goto(`${app}/pt-br/chats`).catch(() => undefined);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Você está offline');
    // The connection is back: "try again" is the page that failed.
    await context.setOffline(false);
    await page.getByRole('link', { name: 'Tentar de novo' }).click();
    await expect(page).toHaveURL(`${app}/pt-br/chats`);
    await expect(bar(page)).toBeVisible();
  } finally {
    await context.close();
  }
});

test('the worker of the previous build is replaced and its cache deleted', async ({ browser }) => {
  const { context, page } = await as(browser);
  const caches_ = () => page.evaluate(() => caches.keys());
  try {
    const real = await (await page.request.get(`${app}/app-sw.js`)).text();
    const previous = real.replace(/'neoqlick-app-shell-[^']+'/, "'neoqlick-app-shell-previous'");
    expect(previous).not.toBe(real);
    await context.route('**/app-sw.js', (route) =>
      route.fulfill({ contentType: 'text/javascript', body: previous }),
    );
    await page.goto(`${app}/es/chats`);
    await page.evaluate(async () => {
      await navigator.serviceWorker.ready;
    });
    await expect.poll(caches_).toEqual(['neoqlick-app-shell-previous']);
    await context.unroute('**/app-sw.js');
    await page.evaluate(async () => {
      await (await navigator.serviceWorker.getRegistration('/'))!.update();
    });
    await expect
      .poll(caches_, { timeout: 15_000 })
      .toEqual([expect.stringMatching(/^neoqlick-app-shell-(?!previous$).+/)]);
  } finally {
    await context.close();
  }
});

test('the invitation is one line in the page, closes for good, and covers nothing', async ({
  browser,
}) => {
  for (const size of SIZES) {
    const { context, page } = await as(browser, { viewport: size });
    try {
      for (const path of ['/es/swipe/deck', '/es/cruising/map', '/es/videochat', '/es/chats']) {
        await page.goto(`${app}${path}`);
        await expect(invitation(page)).toHaveCount(0);
        await offerInstall(page);
        await expect(invitation(page)).toBeVisible();
        const strip = (await invitation(page).boundingBox())!;
        const nav = (await bar(page).boundingBox())!;
        // Between the header and the page: under a wide screen's bar, above a phone's.
        if (size.width < 1024) expect(strip.y + strip.height).toBeLessThanOrEqual(nav.y);
        else expect(strip.y).toBeGreaterThanOrEqual(nav.y + nav.height);
        expect(strip.height, `${size.width}px ${path}`).toBeLessThanOrEqual(90);
        expect(await overflow(page), `${size.width}px ${path}`).toEqual([]);
        await expect(bar(page).getByRole('link', { name: /^Chats/ })).toBeInViewport({ ratio: 1 });
      }
      await invitation(page).getByRole('button', { name: 'Instalar', exact: true }).click();
      await expect(invitation(page)).toHaveCount(0);
      expect(await page.evaluate(() => document.documentElement.dataset.prompted)).toBe('true');

      await page.goto(`${app}/es/chats`);
      await offerInstall(page);
      await invitation(page).getByRole('button', { name: 'Cerrar' }).click();
      await page.goto(`${app}/es/swipe/deck`);
      await offerInstall(page);
      await expect(invitation(page)).toHaveCount(0);
    } finally {
      await context.close();
    }
  }
});

test('an iPhone gets the two steps, the installed app nothing, and no app has a box of its own', async ({
  browser,
}) => {
  const phone = { userAgent: IPHONE, viewport: { width: 390, height: 844 } };
  const { context, page } = await as(browser, phone);
  try {
    await page.goto(`${app}/es/chats`);
    await expect(invitation(page)).toContainText(
      'Toca Compartir y luego «Añadir a pantalla de inicio».',
    );
    await expect(invitation(page).getByRole('button')).toHaveCount(1);
    for (const path of ['/es/videochat', '/es/videochat/me', '/es/cruising/me/notifications']) {
      await page.goto(`${app}${path}`);
      await expect(invitation(page)).toBeVisible();
      await expect(page.getByText('abre esta página en Safari')).toHaveCount(0);
      expect(await overflow(page), path).toEqual([]);
    }
    // Swipe's own words would say "install Swipe".
    await page.goto(`${app}/es/swipe/me/notifications`);
    await expect(page.locator('main')).not.toContainText('instala Swipe');
  } finally {
    await context.close();
  }

  const installed = await as(browser, phone);
  try {
    await installed.context.addInitScript(() =>
      Object.defineProperty(navigator, 'standalone', { value: true }),
    );
    await installed.page.goto(`${app}/es/chats`);
    await expect(bar(installed.page)).toBeVisible();
    await expect(invitation(installed.page)).toHaveCount(0);
  } finally {
    await installed.context.close();
  }
});

test('an older installed app says to install Neoqlick, and a browser tab does not', async ({
  browser,
}) => {
  const hosts = ['cruising', 'swipe', 'videochat', ''].map((name) => neoqlickUrl(name));
  const notice = (page: Page) => page.getByRole('region', { name: 'Abrir Neoqlick' });
  for (const size of SIZES) {
    const context = await browser.newContext({ locale: 'es-ES', viewport: size });
    const page = await context.newPage();
    try {
      if (size.width === 1280) {
        for (const host of hosts) {
          await page.goto(`${host}/es`);
          await expect(page.getByRole('main')).toBeVisible();
          await expect(notice(page), host).toHaveCount(0);
        }
      }
      await context.addInitScript(() =>
        Object.defineProperty(navigator, 'standalone', { value: true }),
      );
      for (const host of hosts) {
        await page.goto(`${host}/es`);
        await expect(notice(page), host).toContainText('Neoqlick ya es una sola app');
        await expect(notice(page).getByRole('link', { name: 'Abrir Neoqlick' })).toHaveAttribute(
          'href',
          `${app}/es`,
        );
        expect(await overflow(page), `${size.width}px ${host}`).toEqual([]);
        await notice(page).getByRole('button', { name: 'Cerrar' }).click();
        await expect(notice(page)).toHaveCount(0);
        await page.reload();
        await expect(page.getByRole('main')).toBeVisible();
        await expect(notice(page), `${host} after closing it`).toHaveCount(0);
      }
      // The account and the panel are no app to replace.
      await page.goto(`${neoqlickUrl('account')}/es/login`);
      await expect(notice(page)).toHaveCount(0);
    } finally {
      await context.close();
    }
  }
});

test('the portal opens Neoqlick with its main button, beside the three apps', async ({ page }) => {
  await page.goto(`${neoqlickUrl()}/es`);
  const open = page.getByRole('main').getByRole('link', { name: 'Abrir Neoqlick', exact: true });
  await expect(open).toHaveAttribute('href', `${app}/es`);
  await expect(page.getByRole('link', { name: /^Abrir (Cruising|Swipe|Videochat)$/ })).toHaveCount(
    3,
  );
});

test.describe('push', () => {
  type Device = { id: string; originApp: string; appHost: boolean };

  const devices = async (request: APIRequestContext) => {
    const res = await request.get(`${API_URL}/notifications/push?appHost=true`, {
      headers: auth(ana),
    });
    return (await res.json()) as { publicKey: string | null; devices: Device[] };
  };

  /** A browser whose push service is this function: one subscription per origin, as the real one. */
  const withPush = (context: BrowserContext) =>
    context.addInitScript((id) => {
      const KEY = 'e2e.push';
      const made = () => {
        const endpoint = localStorage.getItem(KEY);
        return endpoint === null
          ? null
          : {
              endpoint,
              toJSON: () => ({ endpoint, keys: { p256dh: 'p256dh-key', auth: 'auth-key' } }),
              unsubscribe: async () => {
                localStorage.removeItem(KEY);
                return true;
              },
            };
      };
      Object.assign(PushManager.prototype, {
        getSubscription: async () => made(),
        subscribe: async () => {
          localStorage.setItem(KEY, `https://push.example.test/${id}/${location.hostname}`);
          return made();
        },
      });
      Object.defineProperty(Notification, 'permission', { get: () => 'granted' });
      Notification.requestPermission = async () => 'granted';
    }, randomUUID());

  const SWITCH = {
    swipe: { path: '/es/swipe/me/notifications', on: 'Activar notificaciones' },
    cruising: { path: '/es/cruising/me/notifications', on: 'Activar notificaciones' },
  } as const;
  const off = (page: Page) => page.getByRole('button', { name: 'Desactivar las notificaciones' });

  test('two apps share one device; one off leaves the other on; an older device can be removed; signing out forgets it', async ({
    browser,
    request,
  }) => {
    test.setTimeout(120_000);
    // A development API may have no Web Push keys; the one of CI always has.
    const { publicKey } = await devices(request);
    test.skip(!process.env.CI && publicKey === null, 'the API has no VAPID keys');
    // An older device of Cruising's own host, stored as today's website stores it.
    const older = await request.put(`${API_URL}/notifications/push/CRUISING`, {
      headers: auth(ana),
      data: {
        endpoint: `https://push.example.test/${randomUUID()}/older`,
        keys: { p256dh: 'p', auth: 'a' },
        locale: 'es',
      },
    });
    expect(older.status()).toBe(204);

    const { context, page } = await as(browser);
    await withPush(context);
    try {
      // Swipe on, from the app host.
      await page.goto(`${app}${SWITCH.swipe.path}`);
      await page.getByRole('button', { name: /^Activar/ }).click();
      await expect(off(page)).toBeVisible();
      const stored = (await devices(request)).devices;
      expect(stored.filter((d) => d.appHost)).toMatchObject([{ originApp: 'SWIPE' }]);

      // Cruising: its switch is on for the account and finds the shared device by itself.
      await page.goto(`${app}${SWITCH.cruising.path}`);
      await expect(off(page)).toBeVisible();
      for (const size of SIZES) {
        await page.setViewportSize(size);
        const remove = page.getByRole('button', { name: /^Dejar de recibir avisos/ });
        await expect(remove).toHaveCount(1);
        await remove.scrollIntoViewIfNeeded();
        await expect(remove).toBeInViewport({ ratio: 1 });
        expect(await overflow(page), `${size.width}px`).toEqual([]);
      }
      await page.getByRole('button', { name: /^Dejar de recibir avisos/ }).click();
      await expect(page.getByRole('button', { name: /^Dejar de recibir avisos/ })).toHaveCount(0);
      await expect(off(page)).toBeVisible();
      await expect
        .poll(async () => (await devices(request)).devices.map((d) => d.appHost))
        .toEqual([true]);

      // Swipe off: the device stays, and Cruising with it, also after its page loads again.
      await page.goto(`${app}${SWITCH.swipe.path}`);
      await off(page).click();
      await expect(page.getByRole('button', { name: /^Activar/ })).toBeVisible();
      expect((await devices(request)).devices).toHaveLength(1);
      await page.reload();
      await expect(page.getByRole('button', { name: /^Activar/ })).toBeVisible();
      await page.goto(`${app}${SWITCH.cruising.path}`);
      await expect(off(page)).toBeVisible();

      // The account's list calls it Neoqlick, not the app that made it.
      const account = neoqlickUrl('account');
      await context.addCookies([{ name: 'cq_at', value: ana.token, url: account, httpOnly: true }]);
      await page.goto(`${account}/es/notifications`);
      await expect(page.getByText(/^Neoqlick, añadido el /)).toHaveCount(1);

      // Signing out on the app host forgets the one device.
      await page.goto(`${app}/es/chats`);
      await page.locator('[data-shell-header] button[aria-haspopup="dialog"]').first().click();
      await page.locator('form[data-push-signout] button').first().click();
      await page.waitForURL((url) => url.pathname !== '/es/chats');
      expect((await devices(request)).devices).toEqual([]);
    } finally {
      await context.close();
    }
  });

  test('a browser that changes account stops the last person’s notifications, and keeps one’s own', async ({
    browser,
    request,
  }) => {
    const { publicKey } = await devices(request);
    test.skip(!process.env.CI && publicKey === null, 'the API has no VAPID keys');
    const tag = runTag();
    const ben = {
      name: 'ben',
      username: `ben_${tag}`,
      email: `e2e-install-ben-${tag}@neoqlick.test`,
      password: `install-pass-${tag}-0`,
    };
    const token = await createNeoqlickUser(request, ben);
    const { context, page } = await as(browser);
    await withPush(context);
    const asked: string[] = [];
    page.on('request', (sent) => {
      if (sent.method() === 'POST' && sent.postData()?.includes('push.example.test')) {
        asked.push(new URL(sent.url()).pathname);
      }
    });
    const subscribed = () => page.evaluate(() => localStorage.getItem('e2e.push'));
    try {
      await page.goto(`${app}${SWITCH.swipe.path}`);
      await page.getByRole('button', { name: /^Activar/ }).click();
      await expect(off(page)).toBeVisible();
      // Her own pages ask once and keep it.
      asked.length = 0;
      for (const path of ['/es/chats', '/es/create', '/es/chats']) {
        await page.goto(`${app}${path}`, { waitUntil: 'networkidle' });
      }
      expect(asked).toEqual(['/es/chats']);
      expect(await subscribed()).not.toBeNull();

      // Ben signs in here and Ana never signed out: the first page he opens lets hers go.
      await context.addCookies([{ name: 'cq_at', value: token, url: app, httpOnly: true }]);
      await page.goto(`${app}/es/chats`);
      await expect.poll(subscribed).toBeNull();
      expect((await devices(request)).devices.filter((d) => d.appHost)).toEqual([]);
    } finally {
      await context.close();
      await deleteNeoqlickUser(request, ben);
    }
  });
});

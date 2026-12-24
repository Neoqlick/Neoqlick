import {
  expect,
  test,
  type APIRequestContext,
  type Browser,
  type BrowserContext,
  type Page,
} from '@playwright/test';
import { bridgeLiveSocket, closeBridges, onboardSwipe, signInWithToken } from '../e2e-rt/rt';
import { API_URL, createNeoqlickUser, deleteNeoqlickUser, neoqlickUrl, runTag } from './helpers';

/*
 * The deck's row of circles with a person who is live ("The room and the way in"): the viewer's own
 * circle, then the live person with the ring, the text LIVE under it and a plain link to their
 * Live, named by who is live; at a phone's width nothing of the page overflows and the live circle
 * is a target of 44 px at least. Once the Live is over, the circle is gone.
 */
test.use({
  launchOptions: {
    executablePath: process.env.E2E_CHROMIUM_PATH || undefined,
    args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
  },
});

const open: BrowserContext[] = [];
type Account = { name: string; username: string; email: string; password: string; token: string };

async function account(request: APIRequestContext, name: string): Promise<Account> {
  const tag = runTag();
  const user = {
    name,
    username: `${name}_${tag}`,
    email: `e2e-row-${name}-${tag}@neoqlick.test`,
    password: `live-pass-${tag}-0`,
  };
  const token = await createNeoqlickUser(request, user);
  await onboardSwipe(request, token);
  return { ...user, token };
}

async function swipePage(browser: Browser, base: string, who: Account, width: number) {
  const context = await browser.newContext({
    baseURL: base,
    viewport: { width, height: 740 },
    permissions: ['camera', 'microphone'],
  });
  open.push(context);
  await bridgeLiveSocket(context, API_URL, base);
  await signInWithToken(context, base, who.token);
  return context.newPage();
}

test('the deck row puts a person who is live after the own circle, with the ring, LIVE and a link to the Live', async ({
  browser,
  request,
  baseURL,
}) => {
  test.setTimeout(120_000);
  const base = neoqlickUrl('swipe', baseURL);
  const host = await account(request, 'rwh');
  const viewer = await account(request, 'rwv');
  const headers = { Authorization: `Bearer ${host.token}` };
  let id = '';
  try {
    const hostPage: Page = await swipePage(browser, base, host, 360);
    await hostPage.goto('/es/live/go');
    await hostPage.getByRole('button', { name: 'Empezar directo' }).click();
    await expect(hostPage.getByRole('button', { name: 'Finalizar directo' })).toBeVisible();
    const list = await request.get(`${API_URL}/swipe/live`, { headers });
    const { items } = (await list.json()) as { items: { id: string; mine: boolean }[] };
    id = items.find((item) => item.mine)!.id;

    const page = await swipePage(browser, base, viewer, 360);
    await page.goto('/es/deck');
    const row = page.getByRole('navigation', { name: 'Flashes' });
    const circles = row.getByRole('listitem');
    // The viewer's own circle first, the live person second.
    await expect(circles.first()).toContainText('Tu Flash');
    const ring = row.getByRole('link', { name: new RegExp(`${host.username} está en directo`) });
    await expect(ring).toHaveAttribute('href', new RegExp(`/live/${id}$`));
    await expect(circles.nth(1).getByRole('link')).toHaveAttribute(
      'href',
      new RegExp(`/live/${id}$`),
    );
    await expect(ring).toContainText('DIRECTO');
    // The old row of rings is gone: one row only.
    await expect(page.getByRole('navigation', { name: 'Directos' })).toHaveCount(0);

    // A phone's width: the row scrolls by itself, the page does not, and the circle is easy to hit.
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
    const box = (await ring.boundingBox())!;
    expect(box.width).toBeGreaterThanOrEqual(44);
    expect(box.height).toBeGreaterThanOrEqual(44);

    // It is a plain link: a full page load into the room.
    await ring.click();
    await expect(page).toHaveURL(new RegExp(`/live/${id}$`));

    // The Live is over: the next load of the deck has no ring.
    await request.post(`${API_URL}/swipe/live/${id}/end`, { headers });
    id = '';
    await page.goto('/es/deck');
    await expect(page.getByRole('link', { name: /está en directo/ })).toHaveCount(0);
  } finally {
    if (id) await request.post(`${API_URL}/swipe/live/${id}/end`, { headers });
    await Promise.all(open.splice(0).map((context) => context.close()));
    closeBridges();
    await deleteNeoqlickUser(request, host);
    await deleteNeoqlickUser(request, viewer);
  }
});

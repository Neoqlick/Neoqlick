import {
  expect,
  test,
  type APIRequestContext,
  type Browser,
  type BrowserContext,
  type Page,
} from '@playwright/test';
import { onboardSwipe, signInWithToken } from '../e2e-rt/rt';
import { createNeoqlickUser, deleteNeoqlickUser, neoqlickUrl, runTag } from './helpers';
import { bothWrite, matchUp } from './match-up';

/*
 * The video call of a Swipe match, as far as it needs no media: the button that shows only once
 * both people have written, the ring on the other person's page, what the caller sees when it is
 * declined (never why), and the page of a call that is over. The media itself is in e2e-rt.
 */
test.use({
  launchOptions: {
    executablePath: process.env.E2E_CHROMIUM_PATH || undefined,
    // The caller's own camera opens on the call page: a fake one, with no question asked.
    args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
  },
});

const open: BrowserContext[] = [];
test.afterEach(async () => {
  await Promise.all(open.splice(0).map((context) => context.close()));
});

type Account = { name: string; username: string; email: string; password: string; token: string };

async function account(request: APIRequestContext, name: string): Promise<Account> {
  const tag = runTag();
  const user = {
    name,
    username: `${name}_${tag}`,
    email: `e2e-call-${name}-${tag}@neoqlick.test`,
    password: `call-pass-${tag}-0`,
  };
  const token = await createNeoqlickUser(request, user);
  await onboardSwipe(request, token);
  return { ...user, token };
}

async function pageOf(browser: Browser, base: string, who: Account): Promise<Page> {
  const context = await browser.newContext({
    baseURL: base,
    permissions: ['camera', 'microphone'],
    locale: 'es-ES',
  });
  open.push(context);
  await signInWithToken(context, base, who.token);
  return context.newPage();
}

test('a call from a match: the button, the ring, a decline the caller never hears why, and a call that is over', async ({
  browser,
  request,
  baseURL,
}) => {
  // A decline keeps the ring going: the caller reads "no answer" only when its 30 seconds are up.
  test.setTimeout(120_000);
  const base = neoqlickUrl('swipe', baseURL);
  const [ana, bea] = [await account(request, 'ana'), await account(request, 'bea')];
  try {
    const matchId = await matchUp(request, ana, bea);
    const callerPage = await pageOf(browser, base, ana);
    const calleePage = await pageOf(browser, base, bea);

    await test.step('no button until both have written', async () => {
      await callerPage.goto(`/es/matches/${matchId}`);
      await expect(callerPage.getByRole('heading', { name: bea.username })).toBeVisible();
      await expect(
        callerPage.getByRole('link', { name: `Videollamada con ${bea.username}` }),
      ).toHaveCount(0);
    });

    await bothWrite(request, matchId, ana, bea);

    await test.step('the button is a link that loads the call page whole', async () => {
      await callerPage.reload();
      const button = callerPage.getByRole('link', { name: `Videollamada con ${bea.username}` });
      await expect(button).toBeVisible();
      await expect(button).toHaveAttribute('href', `/es/matches/${matchId}/call?new=1`);
    });

    await test.step('the other person is rung on any page of the app', async () => {
      await calleePage.goto('/es/matches');
      await callerPage.getByRole('link', { name: `Videollamada con ${bea.username}` }).click();
      await expect(callerPage).toHaveURL(new RegExp(`/es/matches/${matchId}/call$`));
      await expect(callerPage.getByText(`Llamando a ${bea.username}`)).toBeVisible();
      await expect(callerPage.getByText('Nadie graba')).toBeVisible();
      const ring = calleePage.getByRole('alertdialog');
      await expect(ring).toContainText(`${ana.username} te llama`);
      await expect(ring.getByRole('button', { name: 'Aceptar' })).toBeFocused();
    });

    await test.step('a decline looks, to the caller, like nobody answering', async () => {
      await calleePage.getByRole('alertdialog').getByRole('button', { name: 'Rechazar' }).click();
      await expect(calleePage.getByRole('alertdialog')).toBeHidden();
      await expect(callerPage.getByText(`${bea.username} no ha contestado.`)).toBeVisible({
        timeout: 45_000,
      });
      await expect(callerPage.getByText(/rechaz/i)).toHaveCount(0);
      await expect(callerPage.getByRole('link', { name: 'Volver al chat' })).toHaveAttribute(
        'href',
        `/es/matches/${matchId}`,
      );
    });

    await test.step('a push that opens the page after the call ended says so', async () => {
      await calleePage.goto(`/es/matches/${matchId}/call`);
      await expect(calleePage.getByText('Esta llamada ha terminado.')).toBeVisible();
      await expect(calleePage.getByRole('link', { name: 'Volver al chat' })).toBeVisible();
    });
  } finally {
    await deleteNeoqlickUser(request, ana);
    await deleteNeoqlickUser(request, bea);
  }
});

/** Ana calls Bea, who has a match page open: the call is rung, and Bea's own page is ready to answer. */
async function ringing(request: APIRequestContext, browser: Browser, base: string) {
  const [ana, bea] = [await account(request, 'ana'), await account(request, 'bea')];
  const matchId = await matchUp(request, ana, bea);
  await bothWrite(request, matchId, ana, bea);
  const callerPage = await pageOf(browser, base, ana);
  await callerPage.goto(`/es/matches/${matchId}/call?new=1`);
  await expect(callerPage.getByText(`Llamando a ${bea.username}`)).toBeVisible();
  return { ana, bea, matchId, callerPage };
}

test('answering on the call page itself (a push opened it) goes on with the call', async ({
  browser,
  request,
  baseURL,
}) => {
  const base = neoqlickUrl('swipe', baseURL);
  const { ana, bea, matchId, callerPage } = await ringing(request, browser, base);
  try {
    const calleePage = await pageOf(browser, base, bea);
    await calleePage.goto(`/es/matches/${matchId}/call`);
    await expect(calleePage.getByText(`${ana.username} te llama`)).toBeVisible();
    await calleePage.getByRole('button', { name: 'Aceptar' }).click();
    // The API tells every stream of the person that the call ended, this page's own included: the
    // page asks the server and goes on, so the call is neither "over" here nor for the caller.
    await expect(calleePage.getByRole('button', { name: 'Silenciar' })).toBeVisible();
    await calleePage.waitForTimeout(3_000);
    await expect(calleePage.getByText('La llamada ha terminado.')).toHaveCount(0);
    // Still in the call after the settle time, connecting or already live: neither ended nor given up.
    await expect(calleePage.getByRole('button', { name: 'Silenciar' })).toBeVisible();
    await expect(callerPage.getByText('La llamada ha terminado.')).toHaveCount(0);
  } finally {
    await deleteNeoqlickUser(request, ana);
    await deleteNeoqlickUser(request, bea);
  }
});

test('a second tab that did not answer opens no camera and offers to join', async ({
  browser,
  request,
  baseURL,
}) => {
  const base = neoqlickUrl('swipe', baseURL);
  const { ana, bea, matchId, callerPage } = await ringing(request, browser, base);
  try {
    const first = await pageOf(browser, base, bea);
    await first.goto(`/es/matches/${matchId}/call`);
    await first.getByRole('button', { name: 'Aceptar' }).click();
    await expect(first.getByRole('button', { name: 'Silenciar' })).toBeVisible();
    // Another tab of the same person: it did not answer.
    const second = await first.context().newPage();
    await second.goto(`/es/matches/${matchId}/call`);
    await expect(second.getByText('Esta llamada está en otro dispositivo.')).toBeVisible();
    await expect(second.getByRole('button', { name: 'Unirme aquí' })).toBeVisible();
    await expect(second.getByRole('button', { name: 'Colgar' })).toHaveCount(0);
    const lit = await second.evaluate(
      () => [...document.querySelectorAll('video')].filter((video) => video.srcObject).length,
    );
    expect(lit).toBe(0);
    await expect(callerPage.getByText('La llamada ha terminado.')).toHaveCount(0);
  } finally {
    await deleteNeoqlickUser(request, ana);
    await deleteNeoqlickUser(request, bea);
  }
});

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
 * A scheduled Live ("Before going live"): the host opens "More", then "Schedule a Live", writes a
 * title and a time, sees under the picker the time that will be stored and saves it; a second
 * person sees it under "Coming up" with the time in their own zone, asks to be reminded (the
 * button answers at once and keeps its place after a reload), and the host cancels it.
 */
test.use({
  timezoneId: 'Europe/Madrid',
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
    email: `e2e-sched-${name}-${tag}@neoqlick.test`,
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
    timezoneId: 'Europe/Madrid',
    permissions: ['camera', 'microphone'],
  });
  open.push(context);
  await bridgeLiveSocket(context, API_URL, base);
  await signInWithToken(context, base, who.token);
  return context.newPage();
}

/** Noon of the day after tomorrow, as a date-and-time field writes it. */
function fieldValue(): string {
  const day = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000);
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Madrid',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(day);
  return `${parts}T12:00`;
}

test('a host schedules a Live, a second person sees it under "Coming up" and asks to be reminded', async ({
  browser,
  request,
  baseURL,
}) => {
  test.setTimeout(120_000);
  const base = neoqlickUrl('swipe', baseURL);
  const host = await account(request, 'sch');
  const viewer = await account(request, 'scv');
  const title = `Cena ${runTag()}`;
  try {
    const hostPage: Page = await swipePage(browser, base, host, 390);
    await hostPage.goto('/es/live/go');
    await hostPage.getByRole('button', { name: 'Más', exact: true }).click();
    const more = hostPage.getByRole('dialog');
    await more.getByRole('button', { name: 'Programar un directo' }).click();

    // The dialog's name changes while one is changed, so it is found as the dialog.
    const sheet = hostPage.getByRole('dialog');
    await expect(sheet).toHaveAccessibleName('Programar un directo');
    await sheet.getByLabel('Título (opcional)').fill(title);
    await sheet.getByLabel('Fecha y hora').fill(fieldValue());
    // The time as it will be stored, in the host's own zone.
    await expect(sheet.locator('output')).toContainText('Se guardará como');
    await expect(sheet.locator('output')).toContainText('12:00');
    await sheet.getByRole('button', { name: 'Programar', exact: true }).click();
    const own = sheet.getByRole('listitem').filter({ hasText: title });
    await expect(own).toBeVisible();
    // One "…" and no other button in a row, on the right of the same line, and the new row is in
    // sight with the form still within reach.
    await expect(own.getByRole('button')).toHaveCount(1);
    const row = (await own.boundingBox())!;
    const dots = (await own.getByRole('button').boundingBox())!;
    expect(dots.x + dots.width).toBeGreaterThan(row.x + row.width - 24);
    expect(Math.abs(dots.y + dots.height / 2 - (row.y + row.height / 2))).toBeLessThan(2);
    await expect(own).toBeInViewport();
    await expect(sheet.getByLabel('Fecha y hora')).toHaveValue('');
    await expect(sheet.getByRole('button', { name: 'Programar', exact: true })).toBeAttached();

    // Changing one: only the two lines and two buttons, and "Volver" brings the list back.
    await own.getByRole('button').click();
    await sheet.getByRole('button', { name: /^Cambiar / }).click();
    await expect(sheet).toHaveAccessibleName('Cambiar el directo');
    await expect(sheet.getByRole('listitem')).toHaveCount(0);
    await sheet.getByRole('button', { name: 'Volver' }).click();
    await expect(sheet).toHaveAccessibleName('Programar un directo');
    await expect(own).toBeVisible();
    await expect(own.getByRole('button')).toBeFocused();

    const viewerPage: Page = await swipePage(browser, base, viewer, 390);
    await viewerPage.goto('/es/live');
    await expect(viewerPage.getByRole('heading', { name: 'Próximamente' })).toBeVisible();
    const card = viewerPage.getByRole('listitem').filter({ hasText: title });
    await expect(card).toBeVisible();
    await expect(card.getByRole('link', { name: host.username })).toBeVisible();
    // The time is written in the browser, in its own zone.
    await expect(card.locator('time')).toContainText('12:00');

    // At 320 px nothing goes sideways, and the text keeps room next to "Remind me".
    await viewerPage.setViewportSize({ width: 320, height: 640 });
    const overflow = await viewerPage.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
    expect((await card.locator('time').boundingBox())!.width).toBeGreaterThan(60);
    await viewerPage.setViewportSize({ width: 390, height: 740 });

    const remind = card.getByRole('button', { name: /^Avisarme: / });
    await expect(remind).toHaveAttribute('aria-pressed', 'false');
    const size = (await remind.boundingBox())!;
    expect(size.height).toBeGreaterThanOrEqual(44);
    await remind.click();
    await expect(remind).toHaveAttribute('aria-pressed', 'true');
    await expect(remind).toHaveText('Aviso activado');

    // The answer was kept: after a reload it is still on.
    await viewerPage.reload();
    const again = viewerPage
      .getByRole('listitem')
      .filter({ hasText: title })
      .getByRole('button', { name: /^Avisarme: / });
    await expect(again).toHaveAttribute('aria-pressed', 'true');

    // The host cancels it: the next load of the list has no card.
    await own.getByRole('button').click();
    await sheet.getByRole('button', { name: /^Cancelar el directo/ }).click();
    await expect(own).toHaveCount(0);
    await viewerPage.reload();
    await expect(viewerPage.getByRole('listitem').filter({ hasText: title })).toHaveCount(0);
  } finally {
    await Promise.all(open.splice(0).map((context) => context.close()));
    closeBridges();
    await deleteNeoqlickUser(request, host);
    await deleteNeoqlickUser(request, viewer);
  }
});

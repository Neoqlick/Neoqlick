import { expect, test, type Browser, type BrowserContext } from '@playwright/test';
import {
  accountId,
  adminUrl,
  API_URL,
  asAdmin,
  createNeoqlickUser,
  deleteNeoqlickUser,
  fromOwnAddress,
  runTag,
  type NeoqlickUser,
} from './helpers';
import { enterApps, onApp, PENDING_TEXT, probe, sendVerificationPhoto } from './verification';

/*
 * Verification by a full-body photo, from the three apps and the team's panel: one photo from any
 * app, one decision for the three, the member's own photo only while the API lets them see it,
 * withdrawing it, rejecting it with a note, and a possible minor set apart. Each person is made
 * through the API and put in the apps with the rules accepted, then uses the website.
 */
test.use({
  launchOptions: { executablePath: process.env.E2E_CHROMIUM_PATH || undefined },
});

const open: BrowserContext[] = [];
const users: NeoqlickUser[] = [];

test.afterEach(async ({ request }) => {
  await Promise.all(open.splice(0).map((context) => context.close()));
  for (const user of users.splice(0)) await deleteNeoqlickUser(request, user);
});

async function newMember(request: Parameters<typeof createNeoqlickUser>[0], label: string) {
  const tag = runTag();
  const user: NeoqlickUser = {
    email: `e2e-ver-${label}-${tag}@neoqlick.test`,
    name: `Ver ${label} ${tag}`,
    username: `ver_${label}_${tag}`,
    password: `verify-pass-${tag}-0`,
  };
  users.push(user);
  const token = await createNeoqlickUser(request, user);
  await enterApps(request, token);
  return { user, token, id: await accountId(request, token) };
}

async function adminPage(browser: Browser) {
  const context = await browser.newContext({ baseURL: adminUrl() });
  open.push(context);
  await asAdmin(context);
  return context.newPage();
}

test('a photo sent from Cruising, approved by the team, is the badge in the three apps', async ({
  browser,
  request,
  baseURL,
}) => {
  test.setTimeout(120_000);
  const { user, token, id } = await newMember(request, 'ok');

  const cruising = await onApp(browser, 'cruising', token, baseURL);
  open.push(cruising.context);
  await cruising.page.goto('/es/me/verification');
  await expect(
    cruising.page.getByRole('heading', { name: 'Consigue la insignia de Verificado (opcional)' }),
  ).toBeVisible();
  await expect(cruising.page.getByText('No te has verificado. Es opcional.')).toBeVisible();
  await sendVerificationPhoto(cruising.page, 31);

  // Waiting: the member sees their own photo, through the app's own route, never cached.
  const own = cruising.page.getByRole('img', { name: 'Tu foto de verificación' });
  await expect(own).toBeVisible();
  const route = await probe(cruising.page, '/es/verification-photo');
  expect(route.status).toBe(200);
  expect(route.cache).toBe('no-store, private');
  await expect(
    cruising.page.getByRole('button', { name: 'Retirar mi verificación' }),
  ).toBeVisible();
  // Nothing to send while it waits.
  await expect(cruising.page.getByLabel('Tu foto de verificación', { exact: true })).toHaveCount(0);

  // The team: the photo through the logged route, no public photos to compare, three decisions.
  const admin = await adminPage(browser);
  await admin.goto('/es/adult');
  const item = admin.locator('article').filter({ hasText: user.username! });
  await expect(item.getByRole('img', { name: 'Foto de verificación' })).toBeVisible();
  await expect(item.getByText('Sin fotos públicas')).toBeVisible();
  await expect(item.getByText('Enviada desde Cruising.')).toBeVisible();
  await expect(item.getByRole('button', { name: 'Aprobar', exact: true })).toBeVisible();
  await expect(item.getByRole('button', { name: 'Rechazar', exact: true })).toBeVisible();
  await expect(item.getByRole('button', { name: 'Posible menor', exact: true })).toBeVisible();
  await item.getByRole('button', { name: 'Aprobar', exact: true }).click();
  await expect(item).toBeHidden();

  // The one decision holds in the three apps.
  for (const app of ['swipe', 'videochat', 'cruising'] as const) {
    const view = await onApp(browser, app, token, baseURL);
    open.push(view.context);
    await view.page.goto('/es/me/verification');
    await expect(
      view.page.getByText(/^Verificado: la insignia aparece en las tres apps/),
    ).toBeVisible();
    // The approved photo is kept but the member cannot see it again unless the team lets them.
    await expect(view.page.getByRole('img', { name: 'Tu foto de verificación' })).toHaveCount(0);
  }
  const swipe = await onApp(browser, 'swipe', token, baseURL);
  open.push(swipe.context);
  await swipe.page.goto('/es/me');
  await expect(
    swipe.page.getByTitle(/^Verificado\. El equipo revisó una foto/).first(),
  ).toBeVisible();

  // The team lets them see it for 7 days, after asking whether the request came from their address.
  await admin.goto(`/es/adult/users/${id}`);
  admin.once('dialog', (dialog) => dialog.accept());
  await admin.getByRole('button', { name: 'Dejar que la vea 7 días' }).click();
  await expect(async () => {
    await swipe.page.goto('/es/me/verification');
    await expect(swipe.page.getByRole('img', { name: 'Tu foto de verificación' })).toBeVisible({
      timeout: 1_000,
    });
  }).toPass();
  await expect(
    swipe.page.getByText('El equipo te ha dejado ver tu foto durante 7 días'),
  ).toBeVisible();
  const copy = await probe(swipe.page, '/es/img/verification');
  expect(copy.status).toBe(200);
  expect(copy.cache).toBe('no-store, private');
});

test('a photo the team rejects with a note comes back with the reason and a new form', async ({
  browser,
  request,
  baseURL,
}) => {
  test.setTimeout(120_000);
  const { user, token } = await newMember(request, 'no');
  const videochat = await onApp(browser, 'videochat', token, baseURL);
  open.push(videochat.context);
  await videochat.page.goto('/es/me/verification');
  await sendVerificationPhoto(videochat.page, 32);

  const admin = await adminPage(browser);
  await admin.goto('/es/adult');
  const item = admin.locator('article').filter({ hasText: user.username! });
  // A rejection needs the note the person receives.
  await item.getByRole('button', { name: 'Rechazar', exact: true }).click();
  await expect(item.getByText('Escribe la nota que recibirá la persona.')).toBeVisible();
  await item.getByLabel('Nota para la persona (obligatoria para rechazar)').fill('Sale a medias');
  await item.getByRole('button', { name: 'Rechazar', exact: true }).click();
  await expect(item).toBeHidden();

  await videochat.page.reload();
  await expect(videochat.page.getByText('No hemos podido aprobar tu foto')).toBeVisible();
  await expect(videochat.page.getByText('Motivo: Sale a medias')).toBeVisible();
  // The rejected photo is deleted: no photo to see, and the form asks for a new one.
  await expect(videochat.page.getByRole('img', { name: 'Tu foto de verificación' })).toHaveCount(0);
  await expect(videochat.page.getByRole('button', { name: 'Enviar una foto nueva' })).toBeVisible();
  const gone = await probe(videochat.page, '/es/verification-photo');
  expect(gone.status).toBeGreaterThanOrEqual(400);
});

test('withdrawing asks first, and then the photo and the state are gone', async ({
  browser,
  request,
  baseURL,
}) => {
  test.setTimeout(120_000);
  const { token } = await newMember(request, 'wd');
  const swipe = await onApp(browser, 'swipe', token, baseURL);
  open.push(swipe.context);
  await swipe.page.goto('/es/me/verification');
  await sendVerificationPhoto(swipe.page, 33);
  const withdraw = swipe.page.getByRole('button', { name: 'Retirar mi verificación' });

  // "Cancel" in the question changes nothing.
  swipe.page.once('dialog', (dialog) => dialog.dismiss());
  await withdraw.click();
  await swipe.page.reload();
  await expect(swipe.page.getByText(PENDING_TEXT)).toBeVisible();

  swipe.page.once('dialog', (dialog) => {
    expect(dialog.message()).toContain('Se retira tu foto');
    return dialog.accept();
  });
  await withdraw.click();
  await expect(swipe.page.getByText(/^Verificación retirada\./)).toBeVisible();
  await expect(swipe.page.getByText('No te has verificado. Es opcional.')).toBeVisible();
  await expect(swipe.page.getByRole('img', { name: 'Tu foto de verificación' })).toHaveCount(0);
  const gone = await probe(swipe.page, '/es/img/verification');
  expect(gone.status).toBe(404);
  // And a new photo can be sent.
  await expect(swipe.page.getByLabel('Tu foto de verificación', { exact: true })).toBeEnabled();
});

test('a possible minor is set apart: the queue loses it, the list shows only its facts, and lifting it asks', async ({
  browser,
  request,
  baseURL,
}) => {
  test.setTimeout(150_000);
  const { user, token, id } = await newMember(request, 'mi');
  const cruising = await onApp(browser, 'cruising', token, baseURL);
  open.push(cruising.context);
  await cruising.page.goto('/es/me/verification');
  await sendVerificationPhoto(cruising.page, 777);

  const admin = await adminPage(browser);
  await admin.goto('/es/adult');
  const item = admin.locator('article').filter({ hasText: user.username! });
  // The question comes first: "Cancel" sends nothing.
  admin.once('dialog', (dialog) => dialog.dismiss());
  await item.getByRole('button', { name: 'Posible menor', exact: true }).click();
  await expect(item).toBeVisible();
  admin.once('dialog', (dialog) => {
    expect(dialog.message()).toContain('queda en cuarentena');
    return dialog.accept();
  });
  await item.getByRole('button', { name: 'Posible menor', exact: true }).click();
  await expect(item).toBeHidden();

  // The list shows facts about the case and no file: nothing to open.
  await admin.reload();
  const row = admin.locator('article[data-state="QUARANTINED"]').filter({
    has: admin.locator(`a[href$="/adult/users/${id}"]`),
  });
  await expect(row).toBeVisible();
  await expect(row.getByText('En cuarentena')).toBeVisible();
  await expect(row.getByText('Sin denunciar todavía')).toBeVisible();
  await expect(row.locator('img')).toHaveCount(0);
  await expect(row.locator('a[href*="verification"], a[href$=".webp"]')).toHaveCount(0);

  // The member's own photo is no longer there and the account is suspended in the apps.
  await expect(async () => {
    const mine = await probe(cruising.page, '/es/verification-photo');
    expect(mine.status).toBeGreaterThanOrEqual(400);
  }).toPass();
  const status = await request.get(`${API_URL}/cruising/me`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  expect(((await status.json()) as { suspended: boolean }).suspended).toBe(true);
  // The reason the member reads is in their language, never the stored code or an English sentence.
  await cruising.page.goto('/es/favorites');
  await expect(
    cruising.page.getByText(/no pudo confirmar que la persona de tu foto/),
  ).toBeVisible();
  await expect(cruising.page.getByText(/ADULT_UNCONFIRMED|could not confirm/)).toHaveCount(0);

  // The team records the report to the authorities.
  await row.getByLabel('Referencia de la autoridad').fill('REF-2026-77');
  await row.getByRole('button', { name: 'Marcar como denunciada' }).click();
  await expect(
    row.getByText(/Denunciada a las autoridades el .* \(referencia REF-2026-77\)/),
  ).toBeVisible();

  // Lifting a reported case needs the confirmation that no authority asked to keep the photo.
  await admin.goto(`/es/adult/users/${id}`);
  await admin.getByLabel('Motivo', { exact: true }).fill('Es adulta, probado');
  await admin.getByRole('button', { name: 'Levantar en las tres apps' }).click();
  await expect(admin.getByText(/Este caso se denunció a las autoridades/)).toBeVisible();
  await admin.getByLabel('Ninguna autoridad ha pedido conservar esta foto').check();
  await admin.getByRole('button', { name: 'Levantar en las tres apps' }).click();
  // The suspension is listed as lifted, and the apps let the person in again.
  await expect(admin.getByText('Levantada').first()).toBeVisible();
  await expect(async () => {
    const after = await request.get(`${API_URL}/cruising/me`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(((await after.json()) as { suspended: boolean }).suspended).toBe(false);
  }).toPass();
});

test("only the team opens a person's photo, and nobody opens another member's own", async ({
  browser,
  request,
  baseURL,
}) => {
  test.setTimeout(120_000);
  const a = await newMember(request, 'ow');
  const b = await newMember(request, 'ot');
  const owner = await onApp(browser, 'swipe', a.token, baseURL);
  open.push(owner.context);
  await owner.page.goto('/es/me/verification');
  await sendVerificationPhoto(owner.page, 35);

  // A member who is not on the team asks the team's route for the photo: never an image.
  const outsider = await browser.newContext({ baseURL: adminUrl() });
  open.push(outsider);
  await fromOwnAddress(outsider);
  await outsider.addCookies([{ name: 'cq_at', value: b.token, url: adminUrl(), httpOnly: true }]);
  const outsiderPage = await outsider.newPage();
  await outsiderPage.goto('/es/login');
  const refused = await probe(outsiderPage, `/es/adult/verification/${a.id}`);
  expect(refused.status).not.toBe(200);
  expect(refused.type).not.toMatch(/image/);

  // Their own route shows each member only their own: B has none, so B gets nothing of A's.
  const other = await onApp(browser, 'swipe', b.token, baseURL);
  open.push(other.context);
  await other.page.goto('/es/me');
  expect((await probe(other.page, '/es/img/verification')).status).toBe(404);
  const mine = await probe(owner.page, '/es/img/verification');
  expect(mine.status).toBe(200);
  expect(mine.cache).toBe('no-store, private');

  // Signed out: nothing at all.
  const anonymous = await browser.newContext({ baseURL: adminUrl() });
  open.push(anonymous);
  const anonymousPage = await anonymous.newPage();
  await anonymousPage.goto('/es/login');
  const nobody = await probe(anonymousPage, `/es/adult/verification/${a.id}`);
  expect(nobody.status).not.toBe(200);
  expect(nobody.type).not.toMatch(/image/);
});

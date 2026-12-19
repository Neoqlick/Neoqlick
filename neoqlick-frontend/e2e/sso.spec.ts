import { expect, test } from '@playwright/test';
import { accountUrl, adminHeaders, API_URL, neoqlickUrl, runTag, fromOwnAddress } from './helpers';

/**
 * Single sign-on: signing in once on the account host signs every app in through its own
 * invisible round trip, each with a session of its own.
 */
test('signing in once on the account host opens the apps without asking again', async ({
  page,
  request,
}) => {
  const tag = runTag();
  const member = { email: `e2e-sso-${tag}@neoqlick.test`, password: `member-sso-${tag}-0` };
  const created = await request.post(`${API_URL}/admin/users`, {
    headers: await adminHeaders(),
    data: { ...member, name: `SSO ${tag}`, role: 'CLIENT', locale: 'es' },
  });
  expect(created.ok()).toBeTruthy();

  // An app's "Sign in" link leads to the account host's sign-in.
  const swipe = neoqlickUrl('swipe');
  await page.goto(`${swipe}/en`);
  await page.getByRole('main').getByRole('link', { name: 'Sign in' }).first().click();
  await expect(page).toHaveURL(/account\.[^/]+\/en\/(login|authorize)/);

  // Signed in on the account host itself.
  await fromOwnAddress(page.context());
  await page.goto(accountUrl('/es/login'));
  await page.getByLabel('Correo electrónico').fill(member.email);
  await page.getByLabel('Contraseña', { exact: true }).fill(member.password);
  await page.getByRole('button', { name: 'Entrar', exact: true }).click();
  await page.waitForURL(/account\.[^/]+\/es$/);
  await expect(page.getByText(`Sesión iniciada como SSO ${tag}`)).toBeVisible();

  // The team made this account without a username or an age: the authorize step asks for them
  // once, on the account host, and then carries on to the app.
  await page.goto(`${neoqlickUrl('videochat')}/es/room`);
  await expect(page).toHaveURL(/account\.[^/]+\/es\/complete/);
  await page.getByLabel('Nombre de usuario').fill(`sso_${tag}`);
  await page.getByLabel('Fecha de nacimiento').fill('1990-05-17');
  await page.getByRole('button', { name: 'Guardar y continuar' }).click();

  // An app's host: its protected page opens, with cookies of its own host.
  await expect(page).toHaveURL(/videochat\.[^/]+\/es\/room$/);
  await expect(page.getByLabel('Contraseña', { exact: true })).toHaveCount(0);
  const cookies = await page.context().cookies(neoqlickUrl('videochat'));
  expect(cookies.map((cookie) => cookie.name)).toEqual(expect.arrayContaining(['cq_at', 'cq_rt']));
  expect(cookies.find((cookie) => cookie.name === 'cq_rt')?.domain).not.toMatch(/^\./);
  // The flow's state cookie is gone once used.
  expect(cookies.some((cookie) => cookie.name.startsWith('cq_sso_'))).toBe(false);

  // A forged callback (unknown state) is refused without signing anyone in.
  await page.context().clearCookies();
  await page.goto(`${swipe}/es/auth/callback?code=${'a'.repeat(43)}&state=${'b'.repeat(43)}`);
  await expect(page).toHaveURL(/\/es\/auth\/failed/);
  await expect(
    page.getByRole('heading', { name: 'No se completó el inicio de sesión' }),
  ).toBeVisible();

  await request.patch(`${API_URL}/admin/users/${((await created.json()) as { id: string }).id}`, {
    headers: await adminHeaders(),
    data: { isActive: false },
  });
});

import { expect, test } from '@playwright/test';
import {
  accountUrl,
  adminHeaders,
  adminUrl,
  API_URL,
  runTag,
  signIn,
  totp,
  fromOwnAddress,
} from './helpers';

/*
 * Tagged @admin-2fa: it needs an API that requires two-step verification of admins
 * (ADMIN_TWO_FACTOR_REQUIRED=true, production's setting), so CI runs it on its own, after the rest
 * with that switch off.
 */
test(
  'an admin turns on two-step verification and then needs a code to sign in',
  {
    tag: '@admin-2fa',
  },
  async ({ page, request }) => {
    const tag = runTag();
    const admin = { email: `e2e-2fa-${tag}@neoqlick.test`, password: `admin-2fa-${tag}-0` };
    const created = await request.post(`${API_URL}/admin/users`, {
      headers: await adminHeaders(),
      data: { ...admin, name: `Admin ${tag}`, role: 'ADMIN', locale: 'es' },
    });
    expect(created.ok()).toBeTruthy();

    // The admin host has its own sign-in; two-step verification is set up on the account host.
    await signIn(page, admin, '', adminUrl());
    await expect(page.getByText(/tienes que activar la verificación en dos pasos/i)).toBeVisible();
    await signIn(page, admin, '/es/account/security', accountUrl());
    await page.goto(accountUrl('/es/security'));
    await page.getByRole('button', { name: 'Configurar' }).click();
    const secret = (await page
      .locator('code')
      .filter({ hasText: /^[A-Z2-7 ]{16,}$/ })
      .textContent())!;
    await page.getByLabel('Código').fill(totp(secret));
    await page.getByRole('button', { name: 'Activar' }).click();
    await expect(page.getByText(/Guarda tus códigos de recuperación/)).toBeVisible();
    await page.getByRole('button', { name: 'Ya los he guardado' }).click();
    await expect(page.getByText(/^Activada\./)).toBeVisible();

    // Signing in again asks for the code (the next one: a used code is never accepted twice).
    await page.context().clearCookies();
    await fromOwnAddress(page.context());
    await page.goto(adminUrl('/es/login'));
    await page.getByLabel('Correo electrónico').fill(admin.email);
    await page.getByLabel('Contraseña', { exact: true }).fill(admin.password);
    await page.getByRole('button', { name: 'Entrar', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Verificación en dos pasos' })).toBeVisible();
    await page.getByLabel('Código').fill(totp(secret, Date.now() + 30_000));
    await page.getByRole('button', { name: 'Verificar' }).click();
    await page.waitForURL(/admin\.[^/]+\/es$/);
    await expect(page).not.toHaveURL(/login/);
  },
);

import { expect, test } from '@playwright/test';
import { accountUrl, linkIn, mailTo, neoqlickUrl, runTag } from './helpers';
import { testPng } from './images';

test('a visitor signs up on the account host, confirms their email and uses an app', async ({
  page,
}) => {
  const tag = runTag();
  const email = `e2e-signup-${tag}@neoqlick.test`;

  await page.goto(accountUrl('/es/register'));
  await page.getByLabel('Nombre').fill(`Ada ${tag}`);
  await page.getByLabel('Correo electrónico').fill(email);
  await page.getByLabel('Contraseña', { exact: true }).fill(`signup-pass-${tag}-0`);
  await page.getByLabel('Repite la contraseña').fill(`signup-pass-${tag}-0`);
  await page.getByLabel('Tengo 18 años o más').check();
  await page.getByLabel(/condiciones de uso/).check();
  await page.getByLabel(/política de privacidad/).check();
  await page.getByRole('button', { name: 'Crear mi cuenta' }).click();
  await expect(page.getByRole('heading', { name: 'Revisa tu correo' })).toBeVisible();

  // The confirmation email's link finishes the account and
  // signs the person in there.
  const mail = await mailTo(email, /Confirma/);
  await page.goto(linkIn(mail, accountUrl('/es/register/confirm')));
  await page.getByRole('button', { name: 'Confirmar y entrar' }).click();
  await page.waitForURL(/account\.[^/]+\/es$/);
  await expect(page.getByText(`Sesión iniciada como Ada ${tag}`)).toBeVisible();

  // An app signs them in through the account host, without asking.
  await page.goto(`${neoqlickUrl('videochat')}/es/room`);
  await expect(page).toHaveURL(/videochat\.[^/]+\/es\/room$/);

  // A username of their own: the page says it is free, and taken names are refused.
  await page.goto(accountUrl('/es/profile'));
  const username = page.getByLabel('Nombre de usuario');
  await username.fill('admin');
  await expect(page.getByText('Ese nombre está reservado. Prueba con otro.')).toBeVisible();
  await username.fill(`ada_${tag}`);
  await expect(page.getByText(`@ada_${tag} está libre.`)).toBeVisible();
  await page.getByRole('button', { name: 'Guardar nombre de usuario' }).click();
  await expect(page.getByText(`Listo: ahora eres @ada_${tag}.`)).toBeVisible();
  await page.goto(accountUrl('/es'));
  await expect(page.getByText(`@ada_${tag} · Sesión iniciada como ${email}`)).toBeVisible();
  await page.goto(accountUrl('/es/profile'));

  // A profile photo: it replaces the initials in the account and in the header.
  await page.getByLabel('Elegir foto').setInputFiles({
    name: 'me.png',
    mimeType: 'image/png',
    buffer: testPng(900),
  });
  await expect(page.getByText('Foto de perfil guardada.')).toBeVisible();
  await expect(page.locator('img[src^="/avatar/"]').first()).toBeVisible();
  await page.getByRole('button', { name: 'Quitar foto' }).click();
  await expect(page.locator('img[src^="/avatar/"]')).toHaveCount(0);
});

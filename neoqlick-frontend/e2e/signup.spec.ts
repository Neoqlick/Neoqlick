import { expect, test } from '@playwright/test';
import { accountUrl, linkIn, mailTo, neoqlickUrl, runTag } from './helpers';
import { testPng } from './images';

test('a visitor signs up on the account host, confirms their email and uses an app', async ({
  page,
}) => {
  const tag = runTag();
  const email = `e2e-signup-${tag}@neoqlick.test`;

  await page.goto(accountUrl('/es/register'));
  // Username and date of birth are given once, here; no real name and no "I am 18" tick.
  await page.getByLabel('Nombre de usuario').fill(`ada_${tag}`);
  await page.getByLabel('Fecha de nacimiento').fill('1990-05-17');
  await expect(page.getByLabel('Nombre', { exact: true })).toHaveCount(0);
  await page.getByLabel('Correo electrónico').fill(email);
  await page.getByLabel('Contraseña', { exact: true }).fill(`signup-pass-${tag}-0`);
  // The password is asked once, with a button that shows it; there is no repeat field.
  await expect(page.getByLabel('Repite la contraseña')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Mostrar contraseña' })).toBeVisible();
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
  await expect(page.getByText(`Sesión iniciada como ada_${tag}`)).toBeVisible();

  // An app signs them in through the account host, without asking.
  await page.goto(`${neoqlickUrl('videochat')}/es/room`);
  await expect(page).toHaveURL(/videochat\.[^/]+\/es\/room$/);

  // The username chosen at sign-up can be changed: the page says it is free, and reserved names are refused.
  await page.goto(accountUrl('/es/profile'));
  const username = page.getByLabel('Nombre de usuario');
  await expect(username).toHaveValue(`ada_${tag}`);
  await username.fill('admin');
  await expect(page.getByText('Ese nombre está reservado. Prueba con otro.')).toBeVisible();
  await username.fill(`ada2_${tag}`);
  await expect(page.getByText(`@ada2_${tag} está libre.`)).toBeVisible();
  await page.getByRole('button', { name: 'Guardar nombre de usuario' }).click();
  await expect(page.getByText(`Listo: ahora eres @ada2_${tag}.`)).toBeVisible();
  await page.goto(accountUrl('/es'));
  await expect(page.getByText(`@ada2_${tag} · Sesión iniciada como ${email}`)).toBeVisible();
  await page.goto(accountUrl('/es/profile'));

  // The age, gender and country the three apps share: the year is shown, a date corrects it (under 18 is refused).
  await expect(page.getByText('Año de nacimiento: 1990')).toBeVisible();
  const shared = page.getByRole('region', { name: 'Compartido por las tres apps' });
  await shared.getByLabel(/Corregir tu fecha de nacimiento/).fill('2015-01-01');
  await shared.getByRole('button', { name: 'Guardar cambios' }).click();
  await expect(shared.getByText('Debes tener 18 años o más.')).toBeVisible();
  await shared.getByLabel(/Corregir tu fecha de nacimiento/).fill('1985-03-02');
  await shared.getByRole('combobox', { name: /Género/ }).selectOption('WOMAN');
  await shared.getByRole('button', { name: 'Guardar cambios' }).click();
  await expect(page.getByText('Año de nacimiento: 1985')).toBeVisible();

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

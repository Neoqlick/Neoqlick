import { expect, test } from '@playwright/test';
import { adminHeaders, adminUrl, API_URL, asAdmin, runTag, signIn } from './helpers';

/** The moderation panel on its own host: only administrators enter. */
test('the admin host asks for a sign-in, and an administrator sees the moderation home', async ({
  page,
  context,
}) => {
  await page.goto(adminUrl('/es'));
  await expect(page).toHaveURL(/admin\.[^/]+\/es\/login\?next=/);
  // No registration and no passkeys here: it is for the team.
  await expect(page.getByRole('link', { name: /Crear una cuenta|Regístrate/ })).toHaveCount(0);

  await asAdmin(context);
  await page.goto(adminUrl('/es'));
  await expect(page.getByRole('heading', { level: 1, name: 'Moderación' })).toBeVisible();
  for (const section of ['Usuarios', 'Videochat', 'Swipe', 'Cruising']) {
    await expect(page.getByRole('navigation').getByRole('link', { name: section })).toBeVisible();
  }
});

test('an account that is not an administrator never gets into the panel', async ({
  page,
  request,
}) => {
  const tag = runTag();
  const member = { email: `e2e-member-${tag}@neoqlick.test`, password: `member-pass-${tag}-0` };
  const created = await request.post(`${API_URL}/admin/users`, {
    headers: adminHeaders(),
    data: { ...member, name: `Member ${tag}`, role: 'CLIENT', locale: 'es' },
  });
  expect(created.ok()).toBeTruthy();
  const { id } = (await created.json()) as { id: string };
  try {
    // The API allows 5 logins a minute per IP and the other specs share it: when the page says to
    // wait, wait out the minute (as `signIn` does) instead of failing on the missing message.
    const denied = page.getByText('Esta cuenta no tiene acceso al panel de administración.');
    const rateLimited = page.getByText('Demasiados intentos', { exact: false });
    for (let attempt = 0; ; attempt++) {
      await page.goto(adminUrl('/es/login'));
      await page.getByLabel('Correo electrónico').fill(member.email);
      await page.getByLabel('Contraseña', { exact: true }).fill(member.password);
      await page.getByRole('button', { name: 'Entrar', exact: true }).click();
      await expect(denied.or(rateLimited)).toBeVisible();
      if (await denied.isVisible()) break;
      if (attempt === 2) throw new Error('Login still rate limited after waiting');
      test.info().setTimeout(test.info().timeout + 65_000);
      await page.waitForTimeout(61_000);
    }
    await expect(denied).toBeVisible();
    await page.goto(adminUrl('/es/users'));
    await expect(page).toHaveURL(/\/es\/login/);
  } finally {
    await request.patch(`${API_URL}/admin/users/${id}`, {
      headers: adminHeaders(),
      data: { isActive: false },
    });
  }
});

test('an administrator signs in on the admin host', async ({ page }) => {
  const { ADMIN } = await import('./helpers');
  await signIn(page, ADMIN, '', adminUrl());
  await expect(page).toHaveURL(/admin\.[^/]+\/es$/);
});

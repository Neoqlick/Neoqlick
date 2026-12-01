import { expect, test, type BrowserContext } from '@playwright/test';
import { accountId, API_URL, createNeoqlickUser, mailTo, neoqlickUrl, runTag } from './helpers';

/*
 * Cruising's /me (architecture 10.5.1, point 5): an overview and one page per section, each behind
 * the same gate. The safety emails keep linking to `/me#timer`, which shows a running timer
 * without JavaScript; the anchors of the old single page (#health, #me-media…) lead to their
 * section; the forms still save from their new pages.
 */
test.use({
  launchOptions: { executablePath: process.env.E2E_CHROMIUM_PATH || undefined },
});

const open: BrowserContext[] = [];

test.afterAll(async () => {
  for (const context of open) await context.close();
});

const SECTIONS = [
  ['profile', 'Editar perfil'],
  ['media', 'Fotos y vídeos'],
  ['verification', 'Verificación'],
  ['notifications', 'Notificaciones'],
  ['safety', 'Seguridad'],
  ['privacy', 'Privacidad'],
] as const;

test('the overview, a page per section, the old anchors and the forms', async ({
  browser,
  request,
  baseURL,
}) => {
  test.setTimeout(120_000);
  const tag = runTag();
  const base = neoqlickUrl('cruising', baseURL);
  const nickname = `me_${tag}`;
  const accessToken = await createNeoqlickUser(request, {
    email: `e2e-cruising-me-${tag}@neoqlick.test`,
    name: 'Me',
    password: `cruising-pass-${tag}-0`,
    username: nickname,
  });
  await accountId(request, accessToken);
  const auth = { Authorization: `Bearer ${accessToken}` };
  const status = await request.get(`${API_URL}/cruising/me`, { headers: auth });
  const { termsVersion } = (await status.json()) as { termsVersion: string };
  const entered = await request.put(`${API_URL}/cruising/me`, {
    headers: auth,
    data: { acceptTerms: true, consentSpecialData: true, termsVersion },
  });
  expect(entered.ok()).toBeTruthy();

  // A trusted contact who accepted, and a running timer: the state the safety email links to.
  const contactEmail = `e2e-contact-${tag}@neoqlick.test`;
  const added = await request.post(`${API_URL}/cruising/trusted-contacts`, {
    headers: auth,
    data: { email: contactEmail, displayName: 'Sam' },
  });
  expect(added.ok()).toBeTruthy();
  const invite = await mailTo(contactEmail, /./);
  const token = /token=([^\s&"]+)/.exec(invite.text)?.[1];
  expect(token).toBeTruthy();
  const accepted = await request.post(`${API_URL}/cruising/trusted-contacts/respond`, {
    data: { token, accept: true },
  });
  expect(accepted.ok()).toBeTruthy();
  const started = await request.post(`${API_URL}/cruising/timer`, {
    headers: auth,
    data: { minutes: 30 },
  });
  expect(started.ok()).toBeTruthy();

  const context = async (javaScriptEnabled: boolean) => {
    const created = await browser.newContext({ baseURL: base, javaScriptEnabled });
    open.push(created);
    await created.addCookies([{ name: 'cq_at', value: accessToken, url: base, httpOnly: true }]);
    return created.newPage();
  };

  // Without JavaScript the email's link shows the running timer on the overview itself.
  const plain = await context(false);
  await plain.goto('/es/me#timer');
  await expect(plain).toHaveURL(/\/es\/me#timer$/);
  const timer = plain.locator('section#timer');
  await expect(timer).toBeVisible();
  await expect(timer).toContainText('Tu temporizador termina');
  await expect(timer.getByRole('button', { name: /Estoy bien/ })).toBeVisible();
  // Every section is a visible link there: the fallback for the old anchors.
  const sectionList = plain.getByRole('region', { name: 'Tus ajustes' });
  for (const [section, label] of SECTIONS) {
    await expect(sectionList.getByRole('link', { name: label })).toHaveAttribute(
      'href',
      `/es/me/${section}`,
    );
  }

  const page = await context(true);
  // With JavaScript a running timer keeps people on the overview.
  await page.goto('/es/me#timer');
  await expect(page.locator('section#timer')).toBeVisible();
  await expect(page).toHaveURL(/\/es\/me#timer$/);

  // The overview (the shell of the other apps): my card with Edit and "See my profile", what is
  // missing (the country is the account's: its link goes there), the badge offered apart, and the
  // sections with the state of each. It has no sub-navigation of its own.
  await expect(page.getByRole('heading', { level: 1, name: 'Mi perfil' })).toBeVisible();
  const card = page.getByRole('region', { name: 'Cómo te ven los demás' });
  await expect(card).toBeVisible();
  await expect(card.getByRole('link', { name: 'Editar' })).toHaveAttribute(
    'href',
    '/es/me/profile',
  );
  await expect(card.getByRole('link', { name: 'Ver mi perfil' })).toBeVisible();
  const complete = page.getByRole('region', { name: 'Completa tu perfil' });
  await expect(complete.getByRole('link', { name: 'Una foto' })).toHaveAttribute(
    'href',
    '/es/me/media',
  );
  // The country is the account's: its link leaves for the account's host.
  await expect(complete.getByRole('link', { name: 'Tu país' })).toHaveAttribute(
    'href',
    /^https?:\/\/account\.[^/]+\/es\/profile$/,
  );
  await expect(complete.getByText('La verificación')).toHaveCount(0);
  await expect(
    page.getByRole('region', { name: 'Insignia de verificado (opcional)' }),
  ).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Secciones del perfil' })).toHaveCount(0);

  // One page per section: its own title, the sections' list at the left (the way home first and
  // not current), the page marked.
  await page.goto('/es/me/profile');
  const nav = page.getByRole('navigation', { name: 'Secciones del perfil' });
  await expect(nav.getByRole('link', { name: 'Resumen' })).not.toHaveAttribute(
    'aria-current',
    'page',
  );
  for (const [section, label] of SECTIONS) {
    await nav.getByRole('link', { name: label, exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/es/me/${section}$`));
    await expect(page.getByRole('heading', { level: 1, name: label })).toBeVisible();
    await expect(nav.getByRole('link', { name: label, exact: true })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await expect(nav.locator('[aria-current="page"]')).toHaveCount(1);
  }

  // Profile: the account's facts are text with a link, and the country is not a field.
  await page.goto('/es/me/profile');
  await expect(
    page.getByRole('region', { name: 'De tu cuenta' }).getByText(nickname),
  ).toBeVisible();
  await expect(page.getByRole('link', { name: /Cámbialos en tu cuenta/ })).toBeVisible();
  await expect(page.getByLabel('País')).toHaveCount(0);

  // The anchors of the old single page lead to their content.
  await page.goto('/es/me/privacy');
  const old: [string, RegExp, string][] = [
    ['#health', /\/es\/me\/privacy#health$/, '#health'],
    ['#me-media', /\/es\/me\/media#me-media$/, '#me-media'],
    ['#safety-contacts', /\/es\/me\/safety#safety-contacts$/, '#safety-contacts'],
    ['#me-favorites', /\/es\/me\/notifications#me-favorites$/, '#me-favorites'],
    ['#me-verification', /\/es\/me\/verification#me-verification$/, '#me-verification'],
  ];
  for (const [fragment, destination, target] of old) {
    await page.goto(`/es/me${fragment}`);
    await expect(page).toHaveURL(destination);
    await expect(page.locator(target)).toBeVisible();
  }
  // "I'm fine" on the overview: the panel goes, a status message stays and takes focus.
  await page.goto('/es/me');
  await page.getByRole('button', { name: /Estoy bien/ }).click();
  await expect(page).toHaveURL(/\/es\/me\?timerEnded=1$/);
  const confirmation = page.getByRole('status').filter({ hasText: 'Temporizador terminado' });
  await expect(confirmation).toBeVisible();
  await expect(confirmation.locator('xpath=..')).toBeFocused();
  // Once the timer is over, its anchor leads to the safety page that has the timer's panel.
  await page.goto('/es/me#timer');
  await expect(page).toHaveURL(/\/es\/me\/safety#timer$/);
  await expect(page.locator('section#timer')).toBeVisible();

  // The forms save from their new pages, with their own messages.
  await page.goto('/es/me/profile');
  await page.getByLabel('Sobre ti').fill('Here for the sunsets.');
  await page.getByRole('button', { name: 'Guardar', exact: true }).first().click();
  await expect(page.getByText('Guardado.').first()).toBeVisible();
  await page.goto('/es/me');
  await expect(
    page.getByRole('region', { name: 'Cómo te ven los demás' }).getByText('Here for the sunsets.'),
  ).toBeVisible();

  await page.goto('/es/me/notifications');
  const emails = page.getByLabel('Avisarme por correo cuando se publique un lugar mío');
  await emails.check();
  await page
    .locator('form', { has: emails })
    .getByRole('button', { name: 'Guardar', exact: true })
    .click();
  await expect(page.getByText('Guardado.').first()).toBeVisible();

  await page.goto('/es/me/safety');
  await page.getByLabel('Su email').fill(`e2e-second-${tag}@neoqlick.test`);
  await page.getByLabel('Tu nombre para esa persona').fill('Alex');
  await page.getByRole('button', { name: 'Enviar la invitación' }).click();
  // The list shows the new contact (the form goes: two is the limit, so no message stays).
  await expect(page.getByText('Te conoce como Alex')).toBeVisible();
  await expect(page.getByText('Esperando respuesta')).toBeVisible();

  // A signed-out visitor to any section is sent to sign in, then back to it.
  const anonymous = await browser.newContext({ baseURL: base });
  open.push(anonymous);
  const signedOut = await anonymous.newPage();
  for (const [section] of SECTIONS) {
    await signedOut.goto(`/es/me/${section}`);
    await expect(signedOut).toHaveURL(/\/login\?next=/);
    await expect(signedOut).not.toHaveURL(/\/es\/me\/[a-z]+$/);
  }
});

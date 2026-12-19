import { expect, test } from '@playwright/test';
import { neoqlickUrl } from './helpers';

/**
 * The hosts of neoqlick.com: `neoqlick.localhost` is the portal and its subdomains the apps, the
 * account host and the admin host. These checks need no API.
 */
const host = (name = '') => neoqlickUrl(name);
const port = new URL(host()).port;

test('the portal presents the three apps with the kit’s content', async ({ page }) => {
  await page.goto(`${host()}/es`);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(
    'Apps para adultos: cruising, videochat y swipe.',
  );
  for (const app of ['Cruising', 'Swipe', 'Videochat']) {
    await expect(page.getByRole('link', { name: `Abrir ${app}` })).toBeVisible();
  }
  await expect(page.getByRole('heading', { name: /Primero, tú\./ })).toBeVisible();
});

test('the portal’s card opens the app on its own host', async ({ page }) => {
  await page.goto(`${host()}/en`);
  await page.getByRole('link', { name: 'Open Cruising' }).click();
  await expect(page).toHaveURL(new RegExp(`cruising\\.neoqlick\\.localhost:${port}/en`));
});

test('an app’s footer links to the portal and the other apps, and the portal answers 200', async ({
  page,
}) => {
  const response = await page.goto(`${host()}/en`);
  expect(response?.status()).toBe(200);
  await page.goto(`${host('swipe')}/en/rules`);
  const footer = page.getByRole('navigation', { name: 'Neoqlick apps' });
  await expect(footer.getByRole('link', { name: 'Neoqlick' })).toHaveAttribute(
    'href',
    new RegExp(`neoqlick\\.localhost:${port}/en$`),
  );
  await expect(footer.getByRole('link', { name: 'Cruising' })).toHaveAttribute(
    'href',
    new RegExp(`cruising\\.neoqlick\\.localhost:${port}/en$`),
  );
  await expect(footer.getByRole('link', { name: 'Videochat' })).toBeVisible();
});

test('sign-in on an app goes to the account host and its sign-up asks for the terms', async ({
  page,
}) => {
  await page.goto(`${host('swipe')}/en/login`);
  await expect(page).toHaveURL(
    new RegExp(`account\\.neoqlick\\.localhost:${port}/en/authorize|login`),
  );
  await page.goto(`${host('account')}/en/register`);
  // Username and date of birth are asked at sign-up; there is no separate "I am 18" tick.
  await expect(page.getByLabel('Username')).toBeVisible();
  await expect(page.getByLabel('Date of birth')).toBeVisible();
  await expect(page.getByLabel('I am 18 years old or older')).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'terms of use' })).toHaveAttribute(
    'href',
    new RegExp(`neoqlick\\.localhost:${port}/en/terms`),
  );
});

test('an unknown host is not served and the portal 404 keeps the brand', async ({ page }) => {
  const unknown = await page.goto(`${host('nothing')}/en`);
  expect(unknown?.status()).toBe(404);
  await page.goto(`${host()}/en/nope`);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
});

import { expect, test } from '@playwright/test';
import { adminUrl, asAdmin, neoqlickUrl } from './helpers';

/*
 * The colour theme (architecture 10.5.1): System / Light / Dark in the portal's footer and the
 * apps' menu, kept in a host-only cookie the server reads, so <html> carries it from the first
 * byte. These checks need no API.
 */
const host = (name = '') => neoqlickUrl(name);

const NIGHT = 'rgb(26, 16, 51)';

test('with no choice the page follows the system', async ({ browser }) => {
  for (const [scheme, background] of [
    ['dark', NIGHT],
    ['light', 'rgb(255, 255, 255)'],
  ] as const) {
    const context = await browser.newContext({ colorScheme: scheme });
    const page = await context.newPage();
    await page.goto(`${host()}/en/safety-contact`);
    await expect(page.locator('html')).not.toHaveAttribute('data-theme', /.*/);
    expect(await page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe(
      background,
    );
    await context.close();
  }
});

test('the footer control keeps the choice in a host-only cookie, over the system', async ({
  browser,
}) => {
  const context = await browser.newContext({ colorScheme: 'light' });
  const page = await context.newPage();
  await page.goto(`${host()}/en`);
  const theme = page.getByRole('group', { name: 'Theme' });
  await expect(theme.getByRole('button', { name: 'System' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );

  await theme.getByRole('button', { name: 'Dark' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(theme.getByRole('button', { name: 'Dark' })).toHaveAttribute('aria-pressed', 'true');

  const cookie = (await context.cookies(host())).find((item) => item.name === 'neoqlick_theme');
  expect(cookie).toMatchObject({ value: 'dark', sameSite: 'Lax', httpOnly: false });
  // About a year, and host-only: no leading dot on the domain.
  expect(cookie!.expires - Date.now() / 1000).toBeGreaterThan(360 * 24 * 3600);
  expect(cookie!.domain.startsWith('.')).toBe(false);

  // Another host of Neoqlick does not get it.
  await page.goto(`${host('cruising')}/en`);
  await expect(page.locator('html')).not.toHaveAttribute('data-theme', /.*/);

  // "System" removes the cookie.
  await page.goto(`${host()}/en`);
  await page.getByRole('group', { name: 'Theme' }).getByRole('button', { name: 'System' }).click();
  await expect(page.locator('html')).not.toHaveAttribute('data-theme', /.*/);
  expect((await context.cookies(host())).some((item) => item.name === 'neoqlick_theme')).toBe(
    false,
  );
  await context.close();
});

test('it works without JavaScript and the server paints the theme before any script', async ({
  browser,
}) => {
  const context = await browser.newContext({ javaScriptEnabled: false, colorScheme: 'light' });
  const page = await context.newPage();
  await page.goto(`${host()}/en`);
  await page.getByRole('group', { name: 'Theme' }).getByRole('button', { name: 'Dark' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  expect(await page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe(NIGHT);
  await context.close();
});

test('the app menu has the control too, and the browser colour follows the choice', async ({
  browser,
}) => {
  const context = await browser.newContext();
  await context.addCookies([{ name: 'neoqlick_theme', value: 'dark', url: host('swipe') }]);
  const page = await context.newPage();
  await page.goto(`${host('swipe')}/en`);
  await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute('content', '#1a1033');
  await page.getByRole('button', { name: /^Menu/ }).click();
  const theme = page.getByRole('dialog').getByRole('group', { name: 'Theme' });
  await expect(theme.getByRole('button', { name: 'Dark' })).toHaveAttribute('aria-pressed', 'true');
  await theme.getByRole('button', { name: 'Light' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await context.close();
});

test('on phones and tablets the control leaves the header: no overlap, no overflow', async ({
  browser,
}) => {
  const context = await browser.newContext();
  await asAdmin(context);
  const page = await context.newPage();
  for (const width of [320, 390, 768]) {
    for (const locale of ['en', 'es']) {
      await page.setViewportSize({ width, height: 800 });
      await page.goto(`${adminUrl()}/${locale}`);
      const theme = page.getByRole('group', { name: /Theme|Tema/ });
      // Hidden elements are not in the role tree: only the one after the page is there.
      await expect(theme).toHaveCount(1);
      const logo = await page
        .getByRole('link', { name: /Neoqlick/ })
        .first()
        .boundingBox();
      const box = await theme.boundingBox();
      expect(box!.y).toBeGreaterThan(logo!.y + logo!.height);
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
        `${locale} ${width}`,
      ).toBeLessThanOrEqual(width);
    }
  }
  await context.close();
});

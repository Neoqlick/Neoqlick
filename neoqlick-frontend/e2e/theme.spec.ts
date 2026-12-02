import { expect, test } from '@playwright/test';
import { neoqlickUrl } from './helpers';

const host = (name = '') => neoqlickUrl(name);

test('always renders in the light theme, even when the browser prefers dark or has an old cookie', async ({
  browser,
}) => {
  const context = await browser.newContext({ colorScheme: 'dark' });
  await context.addCookies([{ name: 'neoqlick_theme', value: 'dark', url: host() }]);
  const page = await context.newPage();

  await page.goto(`${host()}/en/safety-contact`);
  await expect(page.locator('html')).not.toHaveAttribute('data-theme', /.*/);
  await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute('content', '#ffffff');
  expect(await page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe(
    'rgb(255, 255, 255)',
  );
  await expect(page.getByRole('group', { name: /Theme|Tema/ })).toHaveCount(0);

  await context.close();
});

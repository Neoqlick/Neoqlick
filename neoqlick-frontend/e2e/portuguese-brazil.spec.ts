import { expect, test } from '@playwright/test';
import { accountUrl, neoqlickUrl } from './helpers';
import { overflow, smallTargets } from './touch-targets';

/*
 * The main pages in Brazilian Portuguese on a phone: the language is `pt-BR` for the browser, the
 * visitor never meets a message that fell back to English or to its key, nothing scrolls sideways,
 * every control is 44 px, and the words are Brazilian, not European. The two Portuguese stay apart:
 * a browser asking for pt-PT or pt-AO lands on the European pages, pt-BR on the Brazilian ones.
 */
test.use({
  viewport: { width: 390, height: 844 },
  isMobile: true,
  hasTouch: true,
  launchOptions: { executablePath: process.env.E2E_CHROMIUM_PATH || undefined },
});

const PAGES = [
  { name: 'the portal', host: '', path: '/pt-br' },
  { name: 'the safety contact', host: '', path: '/pt-br/safety-contact' },
  { name: 'Cruising', host: 'cruising', path: '/pt-br' },
  { name: 'Cruising’s places', host: 'cruising', path: '/pt-br/places' },
  { name: 'Cruising’s rules', host: 'cruising', path: '/pt-br/rules' },
  { name: 'Swipe', host: 'swipe', path: '/pt-br' },
  { name: 'Swipe’s rules', host: 'swipe', path: '/pt-br/rules' },
  { name: 'Videochat', host: 'videochat', path: '/pt-br' },
  { name: 'Videochat’s rules', host: 'videochat', path: '/pt-br/rules' },
  { name: 'sign in', host: 'account', path: '/pt-br/login' },
  { name: 'sign up', host: 'account', path: '/pt-br/register' },
] as const;

/** Words only European Portuguese says; a Brazilian page never does. */
const EUROPEAN =
  /\b(telemóvel|telemóveis|ecrã|ecrãs|descarregar|palavra-passe|utilizador(es)?|equipa)\b/i;
/** A message that fell back to its key (`Namespace.key.path`) or was reported missing. */
const MISSING =
  /MISSING_MESSAGE|\b[A-Z][A-Za-z]+(\.[a-z][A-Za-z0-9]*){1,}\b(?<!\.(com|app|net|org|io))/;

for (const item of PAGES) {
  test(`${item.name} in pt-BR: Brazilian words, nothing missing, 44 px, no sideways scroll`, async ({
    page,
    baseURL,
  }) => {
    const problems: string[] = [];
    page.on('console', (message) => {
      if (/MISSING_MESSAGE|IntlError|FORMATTING_ERROR/.test(message.text()))
        problems.push(message.text());
    });
    const origin =
      item.host === 'account' ? accountUrl('', baseURL) : neoqlickUrl(item.host, baseURL);
    const response = await page.goto(`${origin}${item.path}`);
    expect(response?.status(), item.path).toBeLessThan(400);
    await page.evaluate(() => document.fonts.ready);
    await expect(page.locator('html')).toHaveAttribute('lang', 'pt-BR');
    const text = await page.locator('body').innerText();
    expect(text, 'a European word').not.toMatch(EUROPEAN);
    expect(text.match(MISSING)?.[0] ?? null, 'a message shown as its key').toBeNull();
    expect(problems, 'a missing or broken message').toEqual([]);
    expect(await overflow(page), 'sideways overflow').toEqual([]);
    expect(
      (await smallTargets(page)).map((fault) => `${fault.target} ${fault.width}x${fault.height}`),
      'controls under 44 x 44 px',
    ).toEqual([]);
  });
}

test('the switcher names both Portuguese and keeps the page', async ({ page, baseURL }) => {
  await page.goto(`${neoqlickUrl('cruising', baseURL)}/pt-br/rules`);
  await page.getByRole('banner').getByRole('button').first().click();
  const switcher = page.getByRole('navigation', { name: /idioma/i }).first();
  const brazil = switcher.getByRole('link', { name: 'Português (Brasil)', exact: true });
  const portugal = switcher.getByRole('link', { name: 'Português (Portugal)', exact: true });
  await expect(brazil).toHaveAttribute('aria-current', 'true');
  await expect(brazil).toHaveAttribute('lang', 'pt-BR');
  await expect(brazil).toHaveAttribute('hrefLang', 'pt-BR');
  await expect(portugal).toHaveAttribute('lang', 'pt-PT');
  await expect(portugal).toHaveAttribute('href', '/pt/rules');
});

test.describe('which Portuguese a browser gets', () => {
  for (const [header, expected] of [
    ['pt-BR,pt;q=0.9,en;q=0.8', '/pt-br'],
    ['pt-PT,pt;q=0.9', '/pt'],
    ['pt-AO', '/pt'],
    ['pt', '/pt'],
  ] as const) {
    test(`Accept-Language ${header} is sent to ${expected}`, async ({ request, baseURL }) => {
      const response = await request.get(`${neoqlickUrl('swipe', baseURL)}/`, {
        headers: { 'Accept-Language': header },
        maxRedirects: 0,
      });
      expect(response.status()).toBeLessThan(400);
      expect(new URL(response.headers().location ?? '', 'http://x').pathname).toBe(expected);
    });
  }

  test('the admin host has no Portuguese: pt-BR is sent to English', async ({
    request,
    baseURL,
  }) => {
    const response = await request.get(`${neoqlickUrl('admin', baseURL)}/`, {
      headers: { 'Accept-Language': 'pt-BR' },
      maxRedirects: 0,
    });
    expect(new URL(response.headers().location ?? '', 'http://x').pathname).toBe('/en');
  });
});

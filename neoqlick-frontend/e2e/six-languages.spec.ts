import { expect, test } from '@playwright/test';
import { adminUrl, neoqlickUrl } from './helpers';
import { HTML_LANG } from '../src/i18n/routing';
import en from '../src/messages/en.json';
import fr from '../src/messages/fr.json';

/*
 * Swipe and Videochat speak the seven languages of Cruising: a visitor whose browser asks for French
 * gets French, the language switcher lists the seven and each link keeps the page. The admin host
 * stays at English and Spanish: another language still goes to English.
 */
test.use({
  viewport: { width: 390, height: 844 },
  isMobile: true,
  hasTouch: true,
  launchOptions: { executablePath: process.env.E2E_CHROMIUM_PATH || undefined },
});

const LANGUAGES = [
  ['en', 'English'],
  ['es', 'Español'],
  ['fr', 'Français'],
  ['de', 'Deutsch'],
  ['it', 'Italiano'],
  ['pt', 'Português (Portugal)'],
  ['pt-br', 'Português (Brasil)'],
] as const;

const APPS = [
  { app: 'swipe', english: en.Swipe.landing.title, french: fr.Swipe.landing.title },
  { app: 'videochat', english: en.Videochat.landing.title, french: fr.Videochat.landing.title },
] as const;

for (const { app, english, french } of APPS) {
  test.describe(`${app}`, () => {
    test('Accept-Language: fr is French, and /en stays English', async ({
      browser,
      page,
      baseURL,
    }) => {
      const base = neoqlickUrl(app, baseURL);
      const context = await browser.newContext({
        locale: 'fr-FR',
        extraHTTPHeaders: { 'Accept-Language': 'fr-FR,fr;q=0.9' },
      });
      const visitor = await context.newPage();
      await visitor.goto(`${base}/`);
      await expect(visitor).toHaveURL(`${base}/fr`);
      await expect(visitor.locator('html')).toHaveAttribute('lang', 'fr');
      await expect(visitor.getByRole('heading', { level: 1 })).toHaveText(french);
      await context.close();

      await page.goto(`${base}/en`);
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(english);
    });

    test('the switcher lists seven languages and each link keeps the page', async ({
      page,
      baseURL,
    }) => {
      const base = neoqlickUrl(app, baseURL);
      await page.goto(`${base}/fr/rules`);
      await page.getByRole('banner').getByRole('button', { name: fr.AppMenu.open }).click();
      const drawer = page.getByRole('dialog', { name: fr.AppMenu.title });
      const switcher = drawer.getByRole('navigation', { name: fr.LocaleSwitcher.label });
      await expect(switcher.getByRole('link')).toHaveCount(7);
      for (const [locale, name] of LANGUAGES) {
        const link = switcher.getByRole('link', { name, exact: true });
        await expect(link).toHaveAttribute('href', `/${locale}/rules`);
        await expect(link).toHaveAttribute('lang', HTML_LANG[locale]);
      }
      await expect(switcher.getByRole('link', { name: 'Français' })).toHaveAttribute(
        'aria-current',
        'true',
      );

      await switcher.getByRole('link', { name: 'Deutsch', exact: true }).click();
      await expect(page).toHaveURL(`${base}/de/rules`);
      await expect(page.locator('html')).toHaveAttribute('lang', 'de');
    });

    test('lists the seven languages as hreflang alternates, and the page’s own as canonical', async ({
      request,
      baseURL,
    }) => {
      const base = neoqlickUrl(app, baseURL);
      const html = await (await request.get(`${base}/it/rules`)).text();
      const alternates = [...html.matchAll(/<link rel="alternate" hrefLang="([^"]+)"/g)].map(
        (match) => match[1],
      );
      expect(alternates.sort()).toEqual([
        'de',
        'en',
        'es',
        'fr',
        'it',
        'pt-BR',
        'pt-PT',
        'x-default',
      ]);
      expect(html).toContain(`<link rel="canonical" href="${base}/it/rules"`);
      // Swipe's pages are explicit and carry the rating; Videochat's rules are not.
      if (app === 'swipe') expect(html).toContain('<meta name="rating" content="adult"');
      else expect(html).not.toContain('name="rating"');
      // The landing carries the Open Graph language and the six others as alternates.
      const landing = await (await request.get(`${base}/it`)).text();
      expect(landing).toContain('property="og:locale" content="it_IT"');
      expect(landing.match(/property="og:locale:alternate"/g)).toHaveLength(6);
    });

    test('lists the seven languages in the sitemap and keeps the page’s manifest in English', async ({
      request,
      baseURL,
    }) => {
      const base = neoqlickUrl(app, baseURL);
      const sitemap = await (await request.get(`${base}/sitemap.xml`)).text();
      for (const [locale] of LANGUAGES)
        expect(sitemap).toContain(`<loc>${base}/${locale}/rules</loc>`);
      const manifest = await (await request.get(`${base}/manifest.webmanifest`)).json();
      expect(manifest.lang).toBe('en');
    });
  });
}

test.describe('the admin host', () => {
  test('keeps English and Spanish: another language goes to English', async ({
    request,
    baseURL,
  }) => {
    const base = adminUrl('', baseURL);
    for (const locale of ['fr', 'de', 'it', 'pt', 'pt-br']) {
      const response = await request.get(`${base}/${locale}/users`, { maxRedirects: 0 });
      expect(response.status(), locale).toBe(308);
      expect(response.headers().location, locale).toBe(`${base}/en/users`);
    }
    const swipe = await request.get(`${base}/fr/swipe`, { maxRedirects: 0 });
    expect(swipe.status()).toBe(308);
    expect(swipe.headers().location).toBe(`${base}/en/swipe`);
    const spanish = await request.get(`${base}/es/users`, { maxRedirects: 0 });
    expect(spanish.headers().location ?? '').not.toContain('/en/');
  });

  test('negotiates English for a browser asking for French', async ({ request, baseURL }) => {
    const response = await request.get(`${adminUrl('', baseURL)}/`, {
      headers: { 'Accept-Language': 'fr-FR,fr;q=0.9' },
      maxRedirects: 0,
    });
    expect(response.headers().location).toMatch(/\/en$/);
  });
});

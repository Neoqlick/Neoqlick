import { expect, test } from '@playwright/test';
import { neoqlickUrl } from './helpers';

/*
 * Neoqlick never mentions Codeqlick: not in the HTML, the manifests, the robots files or the
 * scripts of any host and language.
 */
const PAGES: Record<string, string[]> = {
  '': [
    '/en',
    '/es',
    '/fr',
    '/de',
    '/it',
    '/pt',
    '/pt-br',
    '/pt-br/terms',
    '/en/safety-contact',
    '/en/nope',
  ],
  account: ['/en/login', '/en/register', '/en/forgot-password'],
  admin: ['/en/login'],
  cruising: ['/en', '/fr', '/pt-br', '/en/map', '/en/places', '/en/health', '/en/rules'],
  swipe: ['/en', '/en/rules'],
  videochat: ['/en', '/en/rules'],
};

for (const [name, paths] of Object.entries(PAGES)) {
  test(`no Codeqlick on ${name || 'the portal'}`, async ({ page }) => {
    const origin = neoqlickUrl(name);
    for (const path of paths) {
      const response = await page.goto(`${origin}${path}`);
      expect(response?.status(), path).toBeLessThan(500);
      expect(await page.content(), path).not.toMatch(/codeqlick/i);
    }
    for (const file of ['/manifest.webmanifest', '/robots.txt']) {
      const response = await page.request.get(`${origin}${file}`);
      expect(await response.text(), file).not.toMatch(/codeqlick/i);
    }
  });
}

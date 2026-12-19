import { describe, expect, it, vi } from 'vitest';
import { routing } from '@/i18n/routing';

vi.mock('@/lib/env', () => ({ env: { SITE_URL: 'https://neoqlick.com' } }));

const { appLocales } = await import('./locales');
const { WEBAPPS } = await import('./webapps');
const { webappAlternates, webappHomeUrl } = await import('./webapp-seo');

describe('the alternates of a web app’s page', () => {
  it.each(WEBAPPS)('list exactly the languages the %s host speaks, plus x-default', (app) => {
    const { canonical, languages } = webappAlternates(app, 'fr', '/rules');
    expect(canonical).toBe(`https://${app}.neoqlick.com/fr/rules`);
    expect(Object.keys(languages ?? {}).filter((key) => key !== 'x-default')).toEqual([
      ...appLocales(app),
    ]);
    // Every app speaks all six, so a page of Swipe or Videochat lists as many as Cruising's.
    expect(appLocales(app)).toEqual(routing.locales);
    expect(languages?.['x-default']).toBe(`https://${app}.neoqlick.com/en/rules`);
    for (const locale of routing.locales) {
      expect(languages?.[locale]).toBe(`https://${app}.neoqlick.com/${locale}/rules`);
    }
  });

  it.each(WEBAPPS)('link the %s home in the page’s language', (app) => {
    expect(webappHomeUrl(app, 'pt')).toBe(`https://${app}.neoqlick.com/pt`);
  });
});

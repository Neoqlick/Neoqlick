import { describe, expect, it, vi } from 'vitest';
import { HTML_LANG, routing } from '@/i18n/routing';

vi.mock('@/lib/env', () => ({ env: { SITE_URL: 'https://neoqlick.com' } }));
// The site name is the app's own `metaSuffix`: "Neoqlick <namespace>" here.
vi.mock('next-intl/server', () => ({
  getTranslations:
    async ({ namespace }: { namespace: string }) =>
    () =>
      `Neoqlick ${namespace}`,
}));

const { appLocales } = await import('./locales');
const { WEBAPPS } = await import('./webapps');
const { webappAlternates, webappHomeUrl, webappMetadata, webappMissingMetadata } =
  await import('./webapp-seo');

describe('the alternates of a web app’s page', () => {
  it.each(WEBAPPS)('list exactly the languages the %s host speaks, plus x-default', (app) => {
    const { canonical, languages } = webappAlternates(app, 'fr', '/rules');
    expect(canonical).toBe(`https://${app}.neoqlick.com/fr/rules`);
    // The hreflang of a language is its BCP 47 tag: `pt` is Portugal's, `pt-br` Brazil's.
    expect(Object.keys(languages ?? {}).filter((key) => key !== 'x-default')).toEqual(
      appLocales(app).map((locale) => HTML_LANG[locale]),
    );
    // Every app speaks all seven, so a page of Swipe or Videochat lists as many as Cruising's.
    expect(appLocales(app)).toEqual(routing.locales);
    expect(languages?.['x-default']).toBe(`https://${app}.neoqlick.com/en/rules`);
    for (const locale of routing.locales) {
      expect((languages as Record<string, unknown> | undefined)?.[HTML_LANG[locale]]).toBe(
        `https://${app}.neoqlick.com/${locale}/rules`,
      );
    }
  });

  it.each(WEBAPPS)('link the %s home in the page’s language', (app) => {
    expect(webappHomeUrl(app, 'pt')).toBe(`https://${app}.neoqlick.com/pt`);
    expect(webappHomeUrl(app, 'pt-br')).toBe(`https://${app}.neoqlick.com/pt-br`);
  });
});

describe('the metadata of an inner page of a web app', () => {
  const meta = (app: 'cruising' | 'swipe' | 'videochat', locale = 'fr', path = '/rules') =>
    webappMetadata({ app, locale, path, title: 'Règles', description: 'Les règles.' });

  it.each(WEBAPPS)(
    'carries the site name, the language, the others, the image and its own title on %s',
    async (app) => {
      const { openGraph, twitter, title, alternates } = await meta(app);
      expect(title).toEqual({ absolute: 'Règles' });
      expect(openGraph).toMatchObject({
        type: 'website',
        siteName: `Neoqlick ${{ cruising: 'Cruising', swipe: 'Swipe', videochat: 'Videochat' }[app]}`,
        title: 'Règles',
        description: 'Les règles.',
        url: '/fr/rules',
        locale: 'fr_FR',
        images: [{ url: '/fr/og', width: 1200, height: 630, alt: 'Règles' }],
      });
      expect((openGraph as { alternateLocale: string[] }).alternateLocale).toEqual([
        'en_US',
        'es_ES',
        'de_DE',
        'it_IT',
        'pt_PT',
        'pt_BR',
      ]);
      // The twitter card names the page itself, not the app's home.
      expect(twitter).toMatchObject({
        card: 'summary_large_image',
        title: 'Règles',
        description: 'Les règles.',
        images: [{ url: '/fr/og' }],
      });
      expect(alternates?.canonical).toBe(`https://${app}.neoqlick.com/fr/rules`);
    },
  );

  it('writes the label by the page’s path, or an empty value that renders no tag', async () => {
    // Real paths: a spot or a city is explicit, the rules and the home are not.
    expect((await meta('cruising', 'fr', '/spots/sauna-paraiso')).other).toEqual({
      rating: 'adult',
    });
    expect((await meta('cruising', 'fr', '/map')).other).toEqual({ rating: 'adult' });
    // The places and the health pages show no member's media or words.
    expect((await meta('cruising', 'fr', '/places/es/madrid')).other).toEqual({ rating: '' });
    expect((await meta('cruising', 'fr', '/places')).other).toEqual({ rating: '' });
    expect((await meta('cruising', 'fr', '/health/es/madrid')).other).toEqual({ rating: '' });
    expect((await meta('cruising', 'fr', '/rules')).other).toEqual({ rating: '' });
    expect((await meta('cruising', 'fr', '')).other).toEqual({ rating: '' });
    expect((await meta('swipe', 'fr', '/rules')).other).toEqual({ rating: 'adult' });
    expect((await meta('videochat', 'fr', '/rules')).other).toEqual({ rating: '' });
  });

  it('keeps the label on a page that shows members their own content, whatever the list says', async () => {
    const member = (path: string) =>
      webappMetadata({ app: 'cruising', locale: 'fr', path, title: 'T', memberContent: true });
    expect((await member('/places/es/madrid')).other).toEqual({ rating: 'adult' });
    expect((await member('/rules')).other).toEqual({ rating: 'adult' });
  });

  it('leaves its robots to the layout unless the page sets its own', async () => {
    expect(await meta('swipe')).not.toHaveProperty('robots');
    const filtered = await webappMetadata({
      app: 'cruising',
      locale: 'en',
      title: 'T',
      robots: { index: false, follow: true },
    });
    expect(filtered.robots).toEqual({ index: false, follow: true });
  });

  it('gives a page that is gone a title and removes the address, the cards and the robots tag', () => {
    expect(webappMissingMetadata('Page not found')).toEqual({
      title: { absolute: 'Page not found' },
      description: null,
      alternates: null,
      openGraph: null,
      twitter: null,
      robots: null,
      other: { rating: '' },
    });
  });
});

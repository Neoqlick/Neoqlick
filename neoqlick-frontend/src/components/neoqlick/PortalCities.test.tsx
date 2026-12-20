import { createTranslator } from 'next-intl';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import en from '@/messages/en.json';
import es from '@/messages/es.json';
import pt from '@/messages/pt.json';
import { PortalCities } from './PortalCities';

const MESSAGES: Record<string, unknown> = { en, es, pt };

const state = vi.hoisted(() => ({ result: null as unknown }));

vi.mock('@/lib/env', () => ({ env: { SITE_URL: 'https://neoqlick.com' } }));
vi.mock('@/lib/api/cruising', () => ({ getPortalPlaces: async () => state.result }));
vi.mock('next-intl/server', () => ({
  getTranslations: async ({ locale, namespace }: { locale: string; namespace: string }) =>
    createTranslator({ locale, messages: MESSAGES[locale]!, namespace } as never),
}));

const places = {
  countries: [
    {
      countryCode: 'ES',
      count: 14,
      cities: [
        { city: 'Barcelona', citySlug: 'barcelona', count: 9 },
        { city: 'Madrid', citySlug: 'madrid', count: 5 },
      ],
    },
  ],
};

describe('PortalCities', () => {
  beforeEach(() => {
    state.result = places;
  });

  it("links each city to Cruising's host in the page's language", async () => {
    const html = renderToStaticMarkup(await PortalCities({ locale: 'es' }));
    expect(html).toContain('href="https://cruising.neoqlick.com/es/places/es/barcelona"');
    expect(html).toContain('Cruising en Barcelona');
    expect(html).toContain('href="https://cruising.neoqlick.com/es/places"');
    expect(html.indexOf('Barcelona')).toBeLessThan(html.indexOf('Madrid'));
  });

  it('says the count with real plural messages and a text separator', async () => {
    state.result = {
      countries: [
        {
          countryCode: 'ES',
          count: 10,
          cities: [
            { city: 'Barcelona', citySlug: 'barcelona', count: 9 },
            // Indexed by its indexable count; the one place is only to hear the singular.
            { city: 'Sitges', citySlug: 'sitges', count: 1, indexableCount: 3 },
          ],
        },
      ],
    };
    const es = renderToStaticMarkup(await PortalCities({ locale: 'es' }));
    expect(es).toContain('9 lugares');
    expect(es).toContain('1 lugar<');
    expect(es).toContain('Cruising en Sitges</span>');
    expect(es).toContain('<span class="visually-hidden"> (</span>9 lugares');
    const text = es.replace(/<[^>]+>/g, '');
    expect(text).toContain('Cruising en Barcelona (9 lugares)');
    const pt = renderToStaticMarkup(await PortalCities({ locale: 'pt' }));
    expect(pt).toContain('Cruising em Barcelona');
    expect(pt).toContain('Encontra lugares');
  });

  it('links no city that is not indexed', async () => {
    state.result = {
      countries: [
        {
          countryCode: 'ES',
          count: 12,
          cities: [
            { city: 'Barcelona', citySlug: 'barcelona', count: 9, indexableCount: 9 },
            { city: 'Vera', citySlug: 'vera', count: 2, indexableCount: 2 },
            { city: 'Thin', citySlug: 'thin', count: 30, indexableCount: 1 },
          ],
        },
      ],
    };
    const html = renderToStaticMarkup(await PortalCities({ locale: 'es' }));
    expect(html).toContain('es/barcelona');
    expect(html).not.toContain('vera');
    expect(html).not.toContain('thin');
  });

  it.each([null, { countries: [] }])('renders nothing for %j', async (result) => {
    state.result = result;
    expect(await PortalCities({ locale: 'en' })).toBeNull();
  });
});

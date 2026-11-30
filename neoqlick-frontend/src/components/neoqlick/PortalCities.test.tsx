import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import en from '@/messages/en.json';
import es from '@/messages/es.json';
import { PortalCities } from './PortalCities';

const state = vi.hoisted(() => ({ result: null as unknown }));

vi.mock('@/lib/env', () => ({ env: { SITE_URL: 'https://neoqlick.com' } }));
vi.mock('@/lib/api/cruising', () => ({ getPortalPlaces: async () => state.result }));
vi.mock('next-intl/server', () => ({
  getTranslations:
    async ({ locale }: { locale: string }) =>
    (key: string, values?: Record<string, unknown>) => {
      let node: unknown = (locale === 'es' ? es : en).Neoqlick.cities;
      for (const part of key.split('.')) node = (node as Record<string, unknown>)[part];
      return String(node)
        .replace(/\{(\w+), plural[^]*$/, (_m, name: string) => `${values?.[name]}`)
        .replace(/\{(\w+)\}/g, (_m, name: string) => String(values?.[name]));
    },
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

  it.each([null, { countries: [] }])('renders nothing for %j', async (result) => {
    state.result = result;
    expect(await PortalCities({ locale: 'en' })).toBeNull();
  });
});

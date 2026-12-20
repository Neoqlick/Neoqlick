import { createTranslator } from 'next-intl';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import en from '@/messages/en.json';
import es from '@/messages/es.json';
import { TopCities } from './TopCities';

const MESSAGES: Record<string, unknown> = { en, es };
const state = vi.hoisted(() => ({ result: null as unknown }));

vi.mock('@/lib/api/cruising', () => ({ getPortalPlaces: async () => state.result }));
vi.mock('@/i18n/navigation', () => ({
  Link: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
vi.mock('next-intl/server', () => ({
  getTranslations: async ({ locale, namespace }: { locale: string; namespace: string }) =>
    createTranslator({ locale, messages: MESSAGES[locale]!, namespace } as never),
}));

const city = (name: string, count: number, indexableCount = count) => ({
  city: name,
  citySlug: name.toLowerCase(),
  count,
  indexableCount,
});

describe('TopCities (Cruising home and map)', () => {
  beforeEach(() => {
    state.result = {
      countries: [
        {
          countryCode: 'ES',
          count: 0,
          cities: [city('Madrid', 9), city('Sevilla', 4), city('Vera', 2), city('Thin', 30, 1)],
        },
      ],
    };
  });

  it('lists only the indexed cities, as text links to their pages, the most places first', async () => {
    const html = renderToStaticMarkup(await TopCities({ locale: 'es', id: 'x' }));
    expect(html).toContain('href="/cruising/places/es/madrid"');
    expect(html).toContain('href="/cruising/places/es/sevilla"');
    expect(html.indexOf('madrid')).toBeLessThan(html.indexOf('sevilla'));
    expect(html).not.toContain('vera');
    expect(html).not.toContain('thin');
    expect(html).toContain('href="/cruising/places"');
    expect(html).toContain('aria-labelledby="x"');
    expect(html).toContain('Cruising en Madrid');
  });

  it.each([
    null,
    { countries: [] },
    { countries: [{ countryCode: 'ES', count: 2, cities: [city('Vera', 2)] }] },
  ])('draws nothing when no city qualifies (%j)', async (result) => {
    state.result = result;
    expect(await TopCities({ locale: 'en', id: 'x' })).toBeNull();
  });
});

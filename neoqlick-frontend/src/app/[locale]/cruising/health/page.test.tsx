import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createTranslator } from 'use-intl';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import en from '@/messages/en.json';

const api = vi.hoisted(() => ({ placesFail: false }));

vi.mock('next-intl/server', () => ({
  getTranslations: async ({ locale, namespace }: { locale: string; namespace: string }) =>
    createTranslator({ locale, messages: en, namespace } as never),
}));
vi.mock('@/i18n/navigation', () => ({
  Link: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
vi.mock('@/components/cruising/HealthCentersMap', () => ({ HealthCentersMap: () => null }));
vi.mock('@/lib/api/cruising-map', () => ({ getSatelliteConfig: async () => null }));
vi.mock('@/lib/webapp-request', () => ({ requestWebapp: async () => 'cruising' }));
const center = (id: string, citySlug: string, city: string) => ({
  id,
  name: `Centre ${id}`,
  address: 'Street 1',
  lat: 40,
  lng: -3,
  countryCode: 'ES',
  city,
  citySlug,
  url: null,
  phone: null,
  free: true,
  anonymous: false,
  rapid: false,
});
vi.mock('@/lib/api/cruising-safety', () => ({
  listHealthCenters: async () => [
    center('1', 'madrid', 'Madrid'),
    center('2', 'vera', 'Vera'),
    center('3', 'madrid', 'Madrid'),
  ],
  getHealthCenterPlaces: async () => ({
    countries: [
      {
        countryCode: 'ES',
        count: 3,
        cities: [
          { city: 'Madrid', citySlug: 'madrid', count: 2 },
          { city: 'Vera', citySlug: 'vera', count: 1 },
        ],
      },
    ],
  }),
}));
vi.mock('@/lib/api/cruising', () => ({
  getCruisingPlaces: async () => {
    if (api.placesFail) throw new Error('API down');
    return {
      countries: [
        {
          countryCode: 'ES',
          count: 3,
          cities: [
            { city: 'Madrid', citySlug: 'madrid', count: 3, indexableCount: 3 },
            // A page of its own, but noindex: not linked from here.
            { city: 'Vera', citySlug: 'vera', count: 2, indexableCount: 2 },
          ],
        },
      ],
    };
  },
}));

import CruisingHealthPage from './page';

async function render(): Promise<string> {
  const props = { params: Promise.resolve({ locale: 'en' }) };
  return renderToStaticMarkup((await CruisingHealthPage(props)) as ReactElement);
}

describe('the health page', () => {
  beforeEach(() => {
    api.placesFail = false;
  });

  it('links an indexed city back to its page, and no other', async () => {
    const html = await render();
    expect(html).toContain('href="/cruising/places/es/madrid"');
    expect(html).toContain('Gay cruising spots in Madrid');
    expect(html).not.toContain('places/es/vera');
    expect(html).not.toContain('Gay cruising spots in Vera');
  });

  it('links a city to its own health page from two centres, and a city with one to none', async () => {
    const html = await render();
    // Madrid has two centres: a page of its own (indexed); Vera has one: only its place on this list.
    expect(html).toContain('href="/cruising/health/es/madrid"');
    expect(html).toContain('Guide to testing in Madrid');
    expect(html).not.toContain('health/es/vera');
    expect(html).not.toContain('Guide to testing in Vera');
    expect(html).toContain('id="es-vera"');
  });

  it('still lists the centres when the places list cannot be read, with no link back', async () => {
    api.placesFail = true;
    const html = await render();
    expect(html).toContain('Centre 1');
    expect(html).toContain('Centre 2');
    expect(html).not.toContain('Gay cruising spots in');
  });
});

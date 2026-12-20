import { createTranslator } from 'use-intl';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import en from '@/messages/en.json';

const api = vi.hoisted(() => ({
  countries: [] as {
    countryCode: string;
    count: number;
    cities: { count: number; indexableCount: number }[];
  }[],
}));

vi.mock('react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react')>()),
  cache: <T,>(fn: T) => fn,
}));
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('NOT_FOUND');
  },
}));
vi.mock('next-intl/server', () => ({
  getTranslations: async ({ locale, namespace }: { locale: string; namespace: string }) =>
    createTranslator({ locale, messages: en, namespace } as never),
}));
vi.mock('@/i18n/navigation', () => ({ Link: () => null }));
vi.mock('@/components/cruising/CityTiles', () => ({ CityTiles: () => null }));
vi.mock('@/lib/api/cruising', () => ({
  getCruisingPlaces: async () => ({ countries: api.countries }),
}));

import type { ReactElement, ReactNode } from 'react';
import { JsonLd } from '@/components/seo/JsonLd';
import CruisingCountryPage, { generateMetadata } from './page';

/** The `data` of every JsonLd element in a page's tree (the tree is read, not rendered). */
function jsonLdOf(node: ReactNode): Record<string, unknown>[] {
  if (Array.isArray(node)) return node.flatMap(jsonLdOf);
  if (!node || typeof node !== 'object') return [];
  const element = node as ReactElement<{ children?: ReactNode; data?: Record<string, unknown> }>;
  if (element.type === JsonLd) return element.props.data ? [element.props.data] : [];
  return jsonLdOf(element.props?.children);
}

const pageData = async () =>
  jsonLdOf(
    await CruisingCountryPage({
      params: Promise.resolve({ locale: 'en', country: 'es' }),
    }),
  );

const robotsOf = async () =>
  (await generateMetadata({ params: Promise.resolve({ locale: 'en', country: 'es' }) })).robots;

describe('the country page’s index rule', () => {
  beforeEach(() => {
    api.countries = [];
  });

  it('is noindex, follow below 3 indexable spots and with no indexed city', async () => {
    api.countries = [{ countryCode: 'ES', count: 2, cities: [{ count: 2, indexableCount: 2 }] }];
    expect(await robotsOf()).toEqual({ index: false, follow: true });
  });

  it('is noindex, follow when cities have 3 LIVE spots each but only 2 are indexable in all', async () => {
    api.countries = [
      {
        countryCode: 'ES',
        count: 6,
        cities: [
          { count: 3, indexableCount: 1 },
          { count: 3, indexableCount: 1 },
        ],
      },
    ];
    expect(await robotsOf()).toEqual({ index: false, follow: true });
    expect(await pageData()).toEqual([]);
  });

  it('is indexed from 3 indexable spots in all, or from one indexed city', async () => {
    api.countries = [
      {
        countryCode: 'ES',
        count: 9,
        cities: [
          { count: 3, indexableCount: 1 },
          { count: 3, indexableCount: 1 },
          { count: 3, indexableCount: 1 },
        ],
      },
    ];
    expect(await robotsOf()).toBeUndefined();
    api.countries = [{ countryCode: 'ES', count: 5, cities: [{ count: 5, indexableCount: 3 }] }];
    expect(await robotsOf()).toBeUndefined();
  });

  it('carries the breadcrumb as structured data when indexed, and none when it is not', async () => {
    api.countries = [{ countryCode: 'ES', count: 3, cities: [{ count: 3, indexableCount: 3 }] }];
    const [data] = await pageData();
    expect(data).toMatchObject({
      '@graph': [
        {
          '@type': 'BreadcrumbList',
          itemListElement: [
            { position: 1, name: 'Places', item: expect.stringMatching(/\/en\/places$/) },
            { position: 2, name: 'Spain', item: expect.stringMatching(/\/en\/places\/es$/) },
          ],
        },
      ],
    });
    api.countries = [{ countryCode: 'ES', count: 2, cities: [{ count: 2, indexableCount: 0 }] }];
    expect(await pageData()).toEqual([]);
  });
});

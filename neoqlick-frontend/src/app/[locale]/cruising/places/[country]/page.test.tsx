import { createTranslator } from 'use-intl';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import en from '@/messages/en.json';

const api = vi.hoisted(() => ({
  countries: [] as { countryCode: string; count: number; cities: { count: number }[] }[],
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

import { generateMetadata } from './page';

const robotsOf = async () =>
  (await generateMetadata({ params: Promise.resolve({ locale: 'en', country: 'es' }) })).robots;

describe('the country page’s index rule', () => {
  beforeEach(() => {
    api.countries = [];
  });

  it('is noindex, follow below 3 spots and with no indexed city', async () => {
    api.countries = [{ countryCode: 'ES', count: 2, cities: [{ count: 2 }] }];
    expect(await robotsOf()).toEqual({ index: false, follow: true });
  });

  it('is indexed from 3 spots, or from one indexed city', async () => {
    api.countries = [
      { countryCode: 'ES', count: 3, cities: [{ count: 1 }, { count: 1 }, { count: 1 }] },
    ];
    expect(await robotsOf()).toBeUndefined();
    api.countries = [{ countryCode: 'ES', count: 0, cities: [{ count: 3 }] }];
    expect(await robotsOf()).toBeUndefined();
  });
});

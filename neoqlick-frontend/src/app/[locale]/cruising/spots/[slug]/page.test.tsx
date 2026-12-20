import { createTranslator } from 'use-intl';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import en from '@/messages/en.json';

const api = vi.hoisted(() => ({ spot: null as Record<string, unknown> | null }));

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
vi.mock('@/lib/auth/session', () => ({ getCurrentUser: async () => null }));
vi.mock('@/lib/api/cruising', () => ({
  getCruisingSpot: async () => api.spot,
  getCruisingStatus: async () => null,
}));
vi.mock('@/i18n/navigation', () => ({ Link: () => null }));
vi.mock('@/components/cruising/FavoriteStar', () => ({ FavoriteStar: () => null }));
vi.mock('@/components/cruising/ReportDetails', () => ({ ReportDetails: () => null }));
vi.mock('@/components/cruising/SpotHours', () => ({ SpotHours: () => null }));
vi.mock('@/components/cruising/SpotMeetups', () => ({ SpotMeetups: () => null }));
vi.mock('@/components/cruising/SpotPresence', () => ({ SpotPresence: () => null }));
vi.mock('@/components/cruising/SpotSafetyAlerts', () => ({ SpotSafetyAlerts: () => null }));
vi.mock('@/components/cruising/SpotLocationMap', () => ({ SpotLocationMap: () => null }));
vi.mock('@/components/cruising/SpotReviews', () => ({ SpotReviews: () => null }));

import { generateMetadata } from './page';

const spot = (over: Record<string, unknown>) => ({
  id: '1',
  slug: 'el-parque',
  name: 'El Parque',
  type: 'PARK',
  lat: 40.4,
  lng: -3.7,
  ratingAvg: 0,
  ratingCount: 0,
  countryCode: 'ES',
  city: 'Madrid',
  citySlug: 'madrid',
  description: '',
  bestTimes: null,
  createdAt: '2026-11-01T00:00:00.000Z',
  ...over,
});

const robotsOf = async () =>
  (
    await generateMetadata({
      params: Promise.resolve({ locale: 'en', slug: 'el-parque' }),
    })
  ).robots;

describe('the spot page’s index rule', () => {
  beforeEach(() => {
    api.spot = null;
  });

  it('is noindex, follow with a short description and no review, and keeps its canonical', async () => {
    api.spot = spot({ description: 'Sauna gay. Carrer del Cardenal Payá, Alicante.' });
    const meta = await generateMetadata({
      params: Promise.resolve({ locale: 'en', slug: 'el-parque' }),
    });
    expect(meta.robots).toEqual({ index: false, follow: true });
    expect(meta.alternates?.canonical).toContain('/en/spots/el-parque');
  });

  it('counts a description of only blanks as none', async () => {
    api.spot = spot({ description: ' '.repeat(200) });
    expect(await robotsOf()).toEqual({ index: false, follow: true });
  });

  it('does not count the blanks around a description', async () => {
    api.spot = spot({ description: `${' '.repeat(100)}x${' '.repeat(100)}` });
    expect(await robotsOf()).toEqual({ index: false, follow: true });
  });

  it('is indexed with a description of 80 characters', async () => {
    api.spot = spot({ description: 'a'.repeat(80) });
    expect(await robotsOf()).toBeUndefined();
    api.spot = spot({ description: 'a'.repeat(79) });
    expect(await robotsOf()).toEqual({ index: false, follow: true });
  });

  it('counts characters, not UTF-16 units, so an emoji is one (as the API counts)', async () => {
    // 79 emoji are 158 units but 79 characters: below the threshold; 80 reach it.
    api.spot = spot({ description: '😀'.repeat(79) });
    expect(await robotsOf()).toEqual({ index: false, follow: true });
    api.spot = spot({ description: '😀'.repeat(80) });
    expect(await robotsOf()).toBeUndefined();
  });

  it('is indexed with a live review, however short the description', async () => {
    api.spot = spot({ description: 'Short.', ratingCount: 1 });
    expect(await robotsOf()).toBeUndefined();
  });
});

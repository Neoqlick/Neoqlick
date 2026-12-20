import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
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

// The notice and the website are server components of their own (their text is tested with them):
// here only what the page decides is checked, which is whether it shows them and for what.
vi.mock('@/components/cruising/OsmNotice', () => ({
  OsmNotice: ({ osm }: { osm: { id: string } }) => <aside data-osm-notice={osm.id} />,
  OsmWebsite: ({ osm }: { osm: { website: string | null } | null }) =>
    osm?.website ? <p data-osm-website={osm.website} /> : null,
}));

import CruisingSpotPage, { generateMetadata } from './page';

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
    api.spot = spot({ description: 'Sauna gay en Alicante.' });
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

  it('is indexed with a description of 40 characters', async () => {
    api.spot = spot({ description: 'a'.repeat(40) });
    expect(await robotsOf()).toBeUndefined();
    api.spot = spot({ description: 'a'.repeat(39) });
    expect(await robotsOf()).toEqual({ index: false, follow: true });
  });

  it('counts characters, not UTF-16 units, so an emoji is one (as the API counts)', async () => {
    // 39 emoji are 78 units but 39 characters: below the threshold; 40 reach it.
    api.spot = spot({ description: '😀'.repeat(39) });
    expect(await robotsOf()).toEqual({ index: false, follow: true });
    api.spot = spot({ description: '😀'.repeat(40) });
    expect(await robotsOf()).toBeUndefined();
  });

  it('is indexed with a live review, however short the description', async () => {
    api.spot = spot({ description: 'Short.', ratingCount: 1 });
    expect(await robotsOf()).toBeUndefined();
  });
});

describe('the spot page’s credit for OpenStreetMap data', () => {
  beforeEach(() => {
    api.spot = null;
  });
  const html = async () =>
    renderToStaticMarkup(
      (await CruisingSpotPage({
        params: Promise.resolve({ locale: 'en', slug: 'el-parque' }),
        searchParams: Promise.resolve({}),
      })) as ReactElement,
    );

  it('shows the notice and the website of a spot that came from the import', async () => {
    api.spot = spot({
      osm: {
        type: 'node',
        id: '42',
        url: 'https://www.openstreetmap.org/node/42',
        website: 'https://example.org/',
      },
    });
    const page = await html();
    expect(page).toContain('data-osm-notice="42"');
    expect(page).toContain('data-osm-website="https://example.org/"');
  });

  it('shows no notice and no website for a spot the community wrote', async () => {
    api.spot = spot({ osm: null });
    expect(await html()).not.toContain('data-osm-');
    api.spot = spot({});
    expect(await html()).not.toContain('data-osm-');
  });

  it('has no About section for a spot with no description, and has it with one', async () => {
    api.spot = spot({ description: ' ' });
    expect(await html()).not.toContain('About');
    api.spot = spot({ description: 'A quiet place near the river.' });
    const page = await html();
    expect(page).toContain('About');
    expect(page).toContain('A quiet place near the river.');
  });
});

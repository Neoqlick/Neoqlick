import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createTranslator } from 'use-intl';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import en from '@/messages/en.json';
import de from '@/messages/de.json';

const api = vi.hoisted(() => ({
  cities: {} as Record<string, unknown>,
  placesFails: false,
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
    createTranslator({
      locale,
      messages: locale === 'de' ? de : en,
      namespace,
    } as never),
}));
vi.mock('@/i18n/navigation', () => ({
  Link: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
vi.mock('@/components/cruising/CityMap', () => ({ CityMap: () => null }));
// The notices are async Server Components; what is asked here is which one the page chooses.
vi.mock('@/components/cruising/OsmNotice', () => ({
  OsmNotice: () => <aside data-osm-notice="" />,
  OsmFooter: () => <aside data-osm-footer="" />,
}));
vi.mock('@/components/cruising/CityCommunity', () => ({ CityCommunity: () => null }));
vi.mock('@/lib/auth/session', () => ({ getCurrentUser: async () => null }));
vi.mock('@/lib/webapp-request', () => ({ requestWebapp: async () => 'cruising' }));
vi.mock('@/lib/api/cruising-community', () => ({ listCruisingSafetyInBox: async () => [] }));
vi.mock('@/lib/api/cruising', () => ({
  getCruisingCity: async (country: string, slug: string) =>
    api.cities[`${country}/${slug}`] ?? null,
  getCruisingStatus: async () => null,
  listCruisingActive: async () => [],
  getCruisingPlaces: async () => {
    if (api.placesFails) throw new Error('API down');
    return {
      countries: [
        {
          countryCode: 'ES',
          count: 9,
          cities: [
            { city: 'Madrid', citySlug: 'madrid', count: 3, indexableCount: 3 },
            { city: 'Sevilla', citySlug: 'sevilla', count: 4, indexableCount: 4 },
            { city: 'Bilbao', citySlug: 'bilbao', count: 2, indexableCount: 2 },
          ],
        },
      ],
    };
  },
}));

import CruisingCityPage, { generateMetadata } from './page';

const spot = (id: string, type: string, over: Record<string, unknown> = {}) => ({
  id,
  slug: `s-${id}`,
  name: `Place ${id}`,
  type,
  lat: 40.4,
  lng: -3.7,
  ratingAvg: 0,
  ratingCount: 0,
  descriptionLength: 100,
  ...over,
});

function city(slug: string, name: string) {
  return {
    countryCode: 'ES',
    city: name,
    citySlug: slug,
    indexableCount: 3,
    items: [spot('1', 'SAUNA'), spot('2', 'BAR_CLUB'), spot('3', 'SAUNA')],
  };
}

async function render(slug: string, locale = 'en', type?: string): Promise<string> {
  const props = {
    params: Promise.resolve({ locale, country: 'es', city: slug }),
    searchParams: Promise.resolve(type === undefined ? {} : { type }),
  };
  return renderToStaticMarkup((await CruisingCityPage(props)) as ReactElement);
}

describe('the city page', () => {
  beforeEach(() => {
    api.placesFails = false;
    api.cities = {
      'ES/madrid': city('madrid', 'Madrid'),
      'ES/barcelona': city('barcelona', 'Barcelona'),
      'ES/valencia': city('valencia', 'Valencia'),
    };
  });

  it('adds the own content, the FAQ markup and the data-driven links to Madrid', async () => {
    const html = await render('madrid');
    expect(html.match(/<h1/g)).toHaveLength(1);
    expect(html.match(/<details/g)).toHaveLength(5);
    expect(html).toContain('"@type":"FAQPage"');
    expect(html).toContain('Safety and respect');
    // The types and their counts come from the data.
    expect(html).toContain('/places/es/madrid?type=SAUNA');
    expect(html).toContain('Other cities in Spain');
    // Madrid is excluded and the largest come first.
    expect(html.indexOf('es/sevilla')).toBeLessThan(html.indexOf('es/bilbao'));
    expect(html.slice(html.indexOf('Other cities in Spain'))).not.toContain('es/madrid');
  });

  it('credits OpenStreetMap on a city that shows an imported spot, and only then', async () => {
    api.cities['ES/madrid'] = {
      ...city('madrid', 'Madrid'),
      items: [spot('1', 'SAUNA', { osm: true }), spot('2', 'BAR_CLUB'), spot('3', 'SAUNA')],
    };
    const imported = await render('madrid');
    expect(imported).toContain('data-osm-notice');
    expect(imported).not.toContain('data-osm-footer');
    // The same city filtered to a kind with no imported spot: the notice goes, the footer stays.
    const filtered = await render('madrid', 'en', 'BAR_CLUB');
    expect(filtered).not.toContain('data-osm-notice');
    expect(filtered).toContain('data-osm-footer');
    // Members' places only (or an API that does not send the flag yet): the footer line alone.
    const members = await render('barcelona');
    expect(members).not.toContain('data-osm-notice');
    expect(members).toContain('data-osm-footer');
  });

  it('writes the German page in German', async () => {
    const html = await render('madrid', 'de');
    expect(html).toContain('Häufige Fragen');
    expect(html).toContain('„Pass auf mich auf“');
  });

  it('leaves out the long text and the JSON-LD on a filtered view', async () => {
    const html = await render('madrid', 'en', 'SAUNA');
    expect(html).not.toContain('FAQPage');
    expect(html).not.toContain('<details');
    expect(html).not.toContain('Safety and respect');
    expect(html.match(/<h1/g)).toHaveLength(1);
    const meta = await generateMetadata({
      params: Promise.resolve({ locale: 'en', country: 'es', city: 'madrid' }),
      searchParams: Promise.resolve({ type: 'SAUNA' }),
    });
    expect(meta.robots).toEqual({ index: false, follow: true });
    const plain = await generateMetadata({
      params: Promise.resolve({ locale: 'en', country: 'es', city: 'madrid' }),
      searchParams: Promise.resolve({}),
    });
    expect(plain.robots).toBeUndefined();
    expect(plain.alternates?.canonical).toContain('/en/places/es/madrid');
  });

  it('leaves another city as it was', async () => {
    const html = await render('valencia');
    expect(html).not.toContain('FAQPage');
    expect(html).not.toContain('<details');
    expect(html).not.toContain('Safety and respect');
    expect(html).toContain('Place 1');
  });

  it('still renders the text when the places list fails', async () => {
    api.placesFails = true;
    const html = await render('barcelona');
    expect(html.match(/<details/g)).toHaveLength(5);
    expect(html).not.toContain('Nearby cities');
    expect(html).not.toContain('Other cities in');
  });

  it('sends noindex, follow for a city below 3 spots, and keeps its canonical', async () => {
    api.cities['ES/vera'] = {
      ...city('vera', 'Vera'),
      indexableCount: 2,
      items: [spot('1', 'SAUNA'), spot('2', 'BAR_CLUB')],
    };
    const meta = await generateMetadata({
      params: Promise.resolve({ locale: 'en', country: 'es', city: 'vera' }),
      searchParams: Promise.resolve({}),
    });
    expect(meta.robots).toEqual({ index: false, follow: true });
    expect(meta.alternates?.canonical).toContain('/en/places/es/vera');
    // At 3 spots the same city is indexed.
    const three = await generateMetadata({
      params: Promise.resolve({ locale: 'en', country: 'es', city: 'valencia' }),
      searchParams: Promise.resolve({}),
    });
    expect(three.robots).toBeUndefined();
  });

  it('counts only indexable spots: 3 LIVE spots of which 2 are indexable is noindex, follow', async () => {
    api.cities['ES/vera'] = {
      ...city('vera', 'Vera'),
      indexableCount: 2,
      items: [
        spot('1', 'SAUNA'),
        spot('2', 'BAR_CLUB'),
        spot('3', 'SAUNA', { descriptionLength: 39 }),
      ],
    };
    const meta = await generateMetadata({
      params: Promise.resolve({ locale: 'en', country: 'es', city: 'vera' }),
      searchParams: Promise.resolve({}),
    });
    expect(meta.robots).toEqual({ index: false, follow: true });
    const html = await render('vera');
    expect(html).not.toContain('application/ld+json');
    // The visible list keeps the thin spot.
    expect(html).toContain('Place 3');
  });

  it('judges by the whole city: 250 indexable, only 2 of them among the spots listed, is indexed', async () => {
    api.cities['ES/vera'] = {
      ...city('vera', 'Vera'),
      indexableCount: 250,
      items: [
        spot('1', 'SAUNA'),
        spot('2', 'BAR_CLUB'),
        spot('3', 'SAUNA', { descriptionLength: 0 }),
      ],
    };
    const meta = await generateMetadata({
      params: Promise.resolve({ locale: 'en', country: 'es', city: 'vera' }),
      searchParams: Promise.resolve({}),
    });
    expect(meta.robots).toBeUndefined();
    expect(await render('vera')).toContain('application/ld+json');
  });

  it('lists only the indexable spots in the ItemList, and all of them on the page', async () => {
    api.cities['ES/vera'] = {
      ...city('vera', 'Vera'),
      items: [
        spot('1', 'SAUNA'),
        spot('2', 'BAR_CLUB'),
        spot('3', 'SAUNA', { descriptionLength: 0, ratingCount: 1 }),
        spot('4', 'SAUNA', { descriptionLength: 39 }),
      ],
    };
    const html = await render('vera');
    const lists = [...html.matchAll(/<script type="application\/ld\+json"[^>]*>(.*?)<\/script>/g)];
    const json = lists.map((m) => m[1]).join('');
    expect(json).toContain('ItemList');
    for (const slug of ['s-1', 's-2', 's-3']) expect(json).toContain(`/spots/${slug}`);
    expect(json).not.toContain('/spots/s-4');
    expect(html).toContain('Place 4');
  });

  it('answers 404 for a city with no places', async () => {
    await expect(render('nowhere')).rejects.toThrow('NOT_FOUND');
  });
});

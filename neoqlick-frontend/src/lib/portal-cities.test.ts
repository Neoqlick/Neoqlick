import { describe, expect, it } from 'vitest';
import type { CruisingPlaces } from './api/cruising';
import { PORTAL_CITIES, topCities } from './portal-cities';

const city = (name: string, count: number) => ({
  city: name,
  citySlug: name.toLowerCase(),
  count,
  indexableCount: count,
});

describe('topCities', () => {
  const places: CruisingPlaces = {
    countries: [
      { countryCode: 'ES', count: 0, cities: [city('Madrid', 5), city('Barcelona', 9)] },
      { countryCode: 'FR', count: 0, cities: [city('Paris', 9), city('Lyon', 0)] },
    ],
  };

  it('sorts across countries by count, then by name', () => {
    expect(topCities(places, 'en').map((c) => [c.countryCode, c.city, c.count])).toEqual([
      ['ES', 'Barcelona', 9],
      ['FR', 'Paris', 9],
      ['ES', 'Madrid', 5],
    ]);
  });

  it('limits the list and drops cities with no places', () => {
    const many: CruisingPlaces = {
      countries: [
        {
          countryCode: 'ES',
          count: 0,
          cities: Array.from({ length: 20 }, (_, i) =>
            city(`C${String(i).padStart(2, '0')}`, 20 - i),
          ),
        },
      ],
    };
    expect(topCities(many, 'en')).toHaveLength(PORTAL_CITIES);
    expect(PORTAL_CITIES).toBeGreaterThanOrEqual(8);
    expect(topCities(many, 'en', 3).map((c) => c.city)).toEqual(['C00', 'C01', 'C02']);
    expect(topCities(places, 'en').some((c) => c.city === 'Lyon')).toBe(false);
  });

  it('returns nothing for no data', () => {
    expect(topCities(null, 'en')).toEqual([]);
    expect(topCities({ countries: [] }, 'en')).toEqual([]);
    expect(topCities({} as CruisingPlaces, 'en')).toEqual([]);
  });

  it("lists only indexed cities: the sitemap's rule, by the indexable count", () => {
    const mixed: CruisingPlaces = {
      countries: [
        {
          countryCode: 'ES',
          count: 0,
          cities: [
            // Many places, but only 2 of them indexable: not indexed, so not linked.
            { city: 'Thin', citySlug: 'thin', count: 30, indexableCount: 2 },
            { city: 'Edge', citySlug: 'edge', count: 3, indexableCount: 3 },
            { city: 'Small', citySlug: 'small', count: 2, indexableCount: 2 },
            // An API with no indexable count judges by the places, as the sitemap does.
            {
              city: 'Old',
              citySlug: 'old',
              count: 4,
            } as CruisingPlaces['countries'][0]['cities'][0],
          ],
        },
      ],
    };
    expect(topCities(mixed, 'en').map((c) => c.city)).toEqual(['Old', 'Edge']);
  });
});

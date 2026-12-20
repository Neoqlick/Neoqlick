import { describe, expect, it } from 'vitest';
import { cityFilterHref, cityTypeFilter, sortPlaces, typeCounts } from './cruising-places';

describe('sortPlaces', () => {
  it('puts the biggest countries and cities first, ties by name', () => {
    const sorted = sortPlaces(
      [
        {
          countryCode: 'FR',
          count: 3,
          cities: [
            { city: 'Nice', citySlug: 'nice', count: 1, indexableCount: 1 },
            { city: 'Lyon', citySlug: 'lyon', count: 1, indexableCount: 1 },
            { city: 'Paris', citySlug: 'paris', count: 1, indexableCount: 1 },
          ],
        },
        {
          countryCode: 'ES',
          count: 9,
          cities: [
            { city: 'Ávila', citySlug: 'avila', count: 1, indexableCount: 1 },
            { city: 'Madrid', citySlug: 'madrid', count: 8, indexableCount: 8 },
          ],
        },
      ],
      'es',
    );
    expect(sorted.map((c) => c.countryCode)).toEqual(['ES', 'FR']);
    expect(sorted[0]?.cities.map((c) => c.city)).toEqual(['Madrid', 'Ávila']);
    expect(sorted[1]?.cities.map((c) => c.city)).toEqual(['Lyon', 'Nice', 'Paris']);
  });
});

describe('the city page filter', () => {
  it('counts the types a city has', () => {
    expect(typeCounts([{ type: 'PARK' }, { type: 'BEACH' }, { type: 'PARK' }])).toEqual([
      { type: 'BEACH', count: 1 },
      { type: 'PARK', count: 2 },
    ]);
  });

  it('reads a known type only', () => {
    expect(cityTypeFilter('BEACH')).toBe('BEACH');
    expect(cityTypeFilter(['PARK', 'BEACH'])).toBe('PARK');
    expect(cityTypeFilter('beach')).toBeNull();
    expect(cityTypeFilter(undefined)).toBeNull();
  });

  it('links the filter as a plain address', () => {
    expect(cityFilterHref('/cruising/places/es/madrid', 'PARK')).toBe(
      '/cruising/places/es/madrid?type=PARK',
    );
    expect(cityFilterHref('/cruising/places/es/madrid', null)).toBe('/cruising/places/es/madrid');
  });
});

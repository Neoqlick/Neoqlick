import { describe, expect, it } from 'vitest';
import {
  healthCityPath,
  healthCityPaths,
  healthCityRobots,
  isHealthCityIndexed,
  MIN_HEALTH_CITY_CENTERS,
} from './health-city';

describe('which health city pages are indexed', () => {
  it('needs two centres: one makes a thin page, none is a 404', () => {
    expect(MIN_HEALTH_CITY_CENTERS).toBe(2);
    expect(isHealthCityIndexed(0)).toBe(false);
    expect(isHealthCityIndexed(1)).toBe(false);
    expect(isHealthCityIndexed(2)).toBe(true);
    expect(isHealthCityIndexed(7)).toBe(true);
  });

  it('never reads a missing or odd count as enough', () => {
    for (const value of [undefined, null, NaN, Infinity, '5', {}]) {
      expect(isHealthCityIndexed(value), String(value)).toBe(false);
    }
  });

  it('sends noindex, follow below the threshold and nothing at or above it', () => {
    expect(healthCityRobots(1)).toEqual({ robots: { index: false, follow: true } });
    expect(healthCityRobots(2)).toEqual({});
  });

  it('writes the address with a lower-case country and the city slug', () => {
    expect(healthCityPath('ES', 'madrid')).toBe('/health/es/madrid');
  });

  it('lists in the sitemap the cities at the threshold, and only them', () => {
    const places = {
      countries: [
        {
          countryCode: 'ES',
          count: 4,
          cities: [
            { city: 'Madrid', citySlug: 'madrid', count: 2 },
            { city: 'Vera', citySlug: 'vera', count: 1 },
          ],
        },
        {
          countryCode: 'FR',
          count: 5,
          cities: [{ city: 'Paris', citySlug: 'paris', count: 5 }],
        },
      ],
    };
    expect(healthCityPaths(places)).toEqual([
      { path: '/health/es/madrid' },
      { path: '/health/fr/paris' },
    ]);
  });
});

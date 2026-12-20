import { describe, expect, it } from 'vitest';
import {
  cruisingSitemapPaths,
  isCityIndexable,
  isCountryIndexable,
  isSpotIndexable,
  MIN_SPOT_DESCRIPTION,
  thinPageRobots,
  type SitemapSpot,
} from './cruising-indexing';

describe('the index threshold', () => {
  it('indexes a city from 3 spots, not from 2', () => {
    expect(isCityIndexable(2)).toBe(false);
    expect(isCityIndexable(3)).toBe(true);
    expect(isCityIndexable(0)).toBe(false);
  });

  it('indexes a country from 3 spots in all, or from one indexed city', () => {
    expect(isCountryIndexable({ count: 2, cities: [{ count: 2 }] })).toBe(false);
    expect(
      isCountryIndexable({ count: 3, cities: [{ count: 1 }, { count: 1 }, { count: 1 }] }),
    ).toBe(true);
    expect(isCountryIndexable({ count: 3, cities: [{ count: 3 }] })).toBe(true);
    // A city of 3 makes the country (the count of a list that disagrees still counts the city).
    expect(isCountryIndexable({ count: 0, cities: [{ count: 3 }] })).toBe(true);
  });

  it('indexes a spot with a description of 40 characters, or with a review', () => {
    expect(isSpotIndexable({ descriptionLength: MIN_SPOT_DESCRIPTION - 1, reviewCount: 0 })).toBe(
      false,
    );
    expect(isSpotIndexable({ descriptionLength: MIN_SPOT_DESCRIPTION, reviewCount: 0 })).toBe(true);
    expect(isSpotIndexable({ descriptionLength: 10, reviewCount: 1 })).toBe(true);
    expect(isSpotIndexable({ descriptionLength: 0, reviewCount: 0 })).toBe(false);
  });

  it('sends noindex, follow for a thin page and nothing for a good one', () => {
    expect(thinPageRobots(false)).toEqual({ robots: { index: false, follow: true } });
    expect(thinPageRobots(true)).toEqual({});
  });
});

const spot = (over: Partial<SitemapSpot> & { slug: string }): SitemapSpot => ({
  countryCode: 'ES',
  citySlug: 'madrid',
  descriptionLength: 100,
  reviewCount: 0,
  updatedAt: '2026-11-01T00:00:00.000Z',
  ...over,
});

describe('the pages of the sitemap', () => {
  const paths = (spots: SitemapSpot[]) => cruisingSitemapPaths(spots).map((p) => p.path);

  it('leaves out a thin city and a thin spot, and a country with nothing to rank', () => {
    const list = paths([
      spot({ slug: 'thin', citySlug: 'vera', descriptionLength: 5 }),
      spot({ slug: 'thin-2', citySlug: 'vera', descriptionLength: 5, reviewCount: 1 }),
    ]);
    // A spot with a review is indexed; a city with 2 spots and a country with 2 are not.
    expect(list).toEqual(['/spots/thin-2']);
  });

  it('lists a city of 3 and its country, and every good spot', () => {
    const list = paths([
      spot({ slug: 'a' }),
      spot({ slug: 'b' }),
      spot({ slug: 'c', descriptionLength: 3 }),
    ]);
    expect(list).toEqual(['/spots/a', '/spots/b', '/places/es', '/places/es/madrid']);
  });

  it('lists a country of 3 one-spot cities but none of the cities', () => {
    const list = paths([
      spot({ slug: 'a', citySlug: 'x', descriptionLength: 1 }),
      spot({ slug: 'b', citySlug: 'y', descriptionLength: 1 }),
      spot({ slug: 'c', citySlug: 'z', descriptionLength: 1 }),
    ]);
    expect(list).toEqual(['/places/es']);
  });

  it('dates each page by the latest change under it, not by the order or the build', () => {
    const result = cruisingSitemapPaths([
      spot({ slug: 'a', updatedAt: '2026-12-05T00:00:00.000Z' }),
      spot({ slug: 'b', updatedAt: '2026-10-01T00:00:00.000Z' }),
      spot({ slug: 'c', updatedAt: '2026-11-15T00:00:00.000Z' }),
      spot({ slug: 'd', citySlug: 'other', updatedAt: '2026-09-01T00:00:00.000Z' }),
    ]);
    const at = (path: string) => result.find((p) => p.path === path)?.lastModified;
    expect(at('/spots/b')).toBe('2026-10-01');
    expect(at('/places/es/madrid')).toBe('2026-12-05');
    expect(at('/places/es')).toBe('2026-12-05');
    expect(at('/places/es/other')).toBeUndefined();
  });

  it('publishes the day only, even when given a time', () => {
    const result = cruisingSitemapPaths([
      spot({ slug: 'a', updatedAt: '2026-12-05T13:45:12.345Z' }),
      spot({ slug: 'b' }),
      spot({ slug: 'c' }),
    ]);
    for (const { lastModified } of result) expect(lastModified).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it('counts a thin spot for its city and the date, as it is published there', () => {
    const result = cruisingSitemapPaths([
      spot({ slug: 'a' }),
      spot({ slug: 'b', descriptionLength: 1, updatedAt: '2026-12-20T00:00:00.000Z' }),
      spot({ slug: 'c', descriptionLength: 1 }),
    ]);
    expect(result.find((p) => p.path === '/places/es/madrid')?.lastModified).toBe('2026-12-20');
  });
});

import { describe, expect, it } from 'vitest';
import {
  cruisingSitemapPaths,
  isCityIndexable,
  isCountryIndexable,
  indexableListed,
  isSpotIndexable,
  MIN_SPOT_DESCRIPTION,
  thinPageRobots,
  usableCount,
  type SitemapSpot,
} from './cruising-indexing';

describe('the index threshold', () => {
  it('indexes a city from 3 indexable spots, not from 2', () => {
    expect(isCityIndexable(2)).toBe(false);
    expect(isCityIndexable(3)).toBe(true);
    expect(isCityIndexable(0)).toBe(false);
  });

  it('indexes a country from 3 indexable spots in all, or from one indexed city', () => {
    const country = (...counts: number[]) => ({
      cities: counts.map((indexableCount) => ({ indexableCount })),
    });
    expect(isCountryIndexable(country(2))).toBe(false);
    expect(isCountryIndexable(country(1, 1, 1))).toBe(true);
    expect(isCountryIndexable(country(3))).toBe(true);
    expect(isCountryIndexable(country())).toBe(false);
    // Cities of 3 LIVE spots each, 2 indexable in all: nothing to rank.
    expect(isCountryIndexable(country(1, 1, 0))).toBe(false);
  });

  it('falls back to the LIVE count when the indexable count is missing or not a number', () => {
    expect(usableCount(2, 9)).toBe(2);
    expect(usableCount(0, 9)).toBe(0);
    for (const odd of [undefined, null, '3', Number.NaN, Infinity, {}]) {
      expect(usableCount(odd, 5)).toBe(5);
    }
    expect(usableCount(undefined, undefined)).toBe(0);
    // A country read from an API without the field counts by the LIVE spots, as before.
    expect(isCountryIndexable({ cities: [{ count: 3 }] })).toBe(true);
    expect(isCountryIndexable({ cities: [{ count: 1 }, { count: 1, indexableCount: '5' }] })).toBe(
      false,
    );
    expect(isCountryIndexable({ cities: [{ count: 4, indexableCount: 2 }] })).toBe(false);
  });

  it('indexes a spot with a description of 40 characters, or with a review', () => {
    expect(isSpotIndexable({ descriptionLength: MIN_SPOT_DESCRIPTION - 1, reviewCount: 0 })).toBe(
      false,
    );
    expect(isSpotIndexable({ descriptionLength: MIN_SPOT_DESCRIPTION, reviewCount: 0 })).toBe(true);
    expect(isSpotIndexable({ descriptionLength: 10, reviewCount: 1 })).toBe(true);
    expect(isSpotIndexable({ descriptionLength: 0, reviewCount: 0 })).toBe(false);
  });

  it('keeps the indexable spots of a city list, by its review count', () => {
    const items = [
      { slug: 'short', descriptionLength: 39, ratingCount: 0 },
      { slug: 'long', descriptionLength: 40, ratingCount: 0 },
      { slug: 'reviewed', descriptionLength: 0, ratingCount: 1 },
    ];
    expect(indexableListed(items).map((item) => item.slug)).toEqual(['long', 'reviewed']);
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

  it('lists a city of 3 indexable spots and its country, and every good spot', () => {
    const list = paths([
      spot({ slug: 'a' }),
      spot({ slug: 'b' }),
      spot({ slug: 'c', descriptionLength: 3, reviewCount: 1 }),
    ]);
    expect(list).toEqual(['/spots/a', '/spots/b', '/spots/c', '/places/es', '/places/es/madrid']);
  });

  it('leaves out a city of 3 LIVE spots of which only 2 are indexable, and its country', () => {
    const list = paths([
      spot({ slug: 'a' }),
      spot({ slug: 'b' }),
      spot({ slug: 'c', descriptionLength: 39 }),
    ]);
    expect(list).toEqual(['/spots/a', '/spots/b']);
  });

  it('leaves out a country whose cities have 3 LIVE spots each but only 2 indexable in all', () => {
    const list = paths([
      spot({ slug: 'a', citySlug: 'x' }),
      spot({ slug: 'b', citySlug: 'x', descriptionLength: 1 }),
      spot({ slug: 'c', citySlug: 'x', descriptionLength: 1 }),
      spot({ slug: 'd', citySlug: 'y' }),
      spot({ slug: 'e', citySlug: 'y', descriptionLength: 1 }),
      spot({ slug: 'f', citySlug: 'y', descriptionLength: 1 }),
    ]);
    expect(list).toEqual(['/spots/a', '/spots/d']);
  });

  it('lists a country of 3 indexable one-spot cities but none of the cities', () => {
    const list = paths([
      spot({ slug: 'a', citySlug: 'x' }),
      spot({ slug: 'b', citySlug: 'y' }),
      spot({ slug: 'c', citySlug: 'z' }),
    ]);
    expect(list).toEqual(['/spots/a', '/spots/b', '/spots/c', '/places/es']);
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

  it("counts a thin spot for its city's date, as it is published there, but not its threshold", () => {
    const result = cruisingSitemapPaths([
      spot({ slug: 'a' }),
      spot({ slug: 'b' }),
      spot({ slug: 'c' }),
      spot({ slug: 'd', descriptionLength: 1, updatedAt: '2026-12-20T00:00:00.000Z' }),
    ]);
    expect(result.find((p) => p.path === '/places/es/madrid')?.lastModified).toBe('2026-12-20');
  });
});

/**
 * Which Cruising pages are worth ranking. A page below its threshold stays open to everyone but
 * is sent `noindex, follow` and left out of the sitemap; its canonical does not change.
 */

/** A city page is indexed from this many indexable spots (see `isSpotIndexable`). */
export const MIN_CITY_SPOTS = 3;

/** A country page is indexed from this many indexable spots (or from one indexed city). */
export const MIN_COUNTRY_SPOTS = 3;

/** A spot page is indexed from a description of this many characters (without edge blanks). */
export const MIN_SPOT_DESCRIPTION = 40;

/** A city is indexed when it has at least 3 LIVE spots that are themselves indexable. */
export function isCityIndexable(indexableCount: number): boolean {
  return indexableCount >= MIN_CITY_SPOTS;
}

/**
 * The count to judge by: the indexable count when the API gave a number, else (a missing or odd
 * value, such as an API older than the field) the LIVE count, the rule before indexable counts
 * existed. Never `NaN`, never a string.
 */
export function usableCount(indexableCount: unknown, liveCount: unknown): number {
  if (typeof indexableCount === 'number' && Number.isFinite(indexableCount)) return indexableCount;
  return typeof liveCount === 'number' && Number.isFinite(liveCount) ? liveCount : 0;
}

/**
 * At least one indexed city, or at least 3 indexable spots in all. The counts are of indexable
 * spots only: a country of cities with 3 spots each, two of them indexable in all, is not indexed.
 * A city without a usable `indexableCount` counts by its LIVE `count`.
 */
export function isCountryIndexable(country: {
  cities: { indexableCount?: unknown; count?: unknown }[];
}): boolean {
  const counts = country.cities.map((city) => usableCount(city.indexableCount, city.count));
  const total = counts.reduce((sum, count) => sum + count, 0);
  return total >= MIN_COUNTRY_SPOTS || counts.some((count) => isCityIndexable(count));
}

/**
 * A published spot with a written description, or with at least one live review. Spots have no
 * public photos, so there is no third way in. Whether the spot is published is the API's to say:
 * it hands out only LIVE spots.
 */
export function isSpotIndexable(spot: { descriptionLength: number; reviewCount: number }): boolean {
  return spot.descriptionLength >= MIN_SPOT_DESCRIPTION || spot.reviewCount >= 1;
}

/** The spots of a city's list (which carry `ratingCount`, the LIVE reviews) that are indexable. */
export function indexableListed<T extends { descriptionLength: number; ratingCount: number }>(
  spots: readonly T[],
): T[] {
  return spots.filter((spot) =>
    isSpotIndexable({ descriptionLength: spot.descriptionLength, reviewCount: spot.ratingCount }),
  );
}

/** The `robots` metadata of a page that is not worth indexing; nothing for one that is. */
export function thinPageRobots(indexable: boolean): { robots?: { index: false; follow: true } } {
  return indexable ? {} : { robots: { index: false, follow: true } };
}

/** What the sitemap reads about each LIVE spot. */
export type SitemapSpot = {
  slug: string;
  countryCode: string;
  citySlug: string;
  descriptionLength: number;
  reviewCount: number;
  updatedAt: string;
};

/** The published date: the day only. Crawlers need no more, and a finer one tells the public more. */
const day = (iso: string): string => iso.slice(0, 10);

export type SitemapPath = { path: string; lastModified?: string };

const later = (a: string | undefined, b: string): string =>
  a !== undefined && Date.parse(a) >= Date.parse(b) ? a : b;

/**
 * The paths of Cruising's sitemap: every indexable spot, city and country, each dated by the
 * latest change of the spots under it (a spot's date already includes its reviews). A thin spot
 * is left out and counts for no threshold, but still counts for its city's date, as it is a published spot there.
 */
export function cruisingSitemapPaths(spots: SitemapSpot[]): SitemapPath[] {
  const countries = new Map<
    string,
    {
      updatedAt: string;
      cities: Map<string, { indexable: number; updatedAt: string }>;
    }
  >();
  for (const spot of spots) {
    const code = spot.countryCode.toLowerCase();
    const country = countries.get(code) ?? {
      updatedAt: spot.updatedAt,
      cities: new Map(),
    };
    const indexable = isSpotIndexable(spot) ? 1 : 0;
    country.updatedAt = later(country.updatedAt, spot.updatedAt);
    const city = country.cities.get(spot.citySlug) ?? {
      indexable: 0,
      updatedAt: spot.updatedAt,
    };
    city.indexable += indexable;
    city.updatedAt = later(city.updatedAt, spot.updatedAt);
    country.cities.set(spot.citySlug, city);
    countries.set(code, country);
  }
  const paths: SitemapPath[] = spots
    .filter(isSpotIndexable)
    .map((spot) => ({ path: `/spots/${spot.slug}`, lastModified: day(spot.updatedAt) }));
  for (const [code, country] of countries) {
    const cities = [...country.cities];
    if (
      isCountryIndexable({
        cities: cities.map(([, c]) => ({ indexableCount: c.indexable })),
      })
    ) {
      paths.push({ path: `/places/${code}`, lastModified: day(country.updatedAt) });
    }
    for (const [slug, city] of cities) {
      if (isCityIndexable(city.indexable)) {
        paths.push({ path: `/places/${code}/${slug}`, lastModified: day(city.updatedAt) });
      }
    }
  }
  return paths;
}

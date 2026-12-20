/**
 * Which Cruising pages are worth ranking. A page below its threshold stays open to everyone but
 * is sent `noindex, follow` and left out of the sitemap; its canonical does not change.
 */

/** A city page is indexed from this many published spots. */
export const MIN_CITY_SPOTS = 3;

/** A country page is indexed from this many published spots (or from one indexed city). */
export const MIN_COUNTRY_SPOTS = 3;

/** A spot page is indexed from a description of this many characters (without edge blanks). */
export const MIN_SPOT_DESCRIPTION = 40;

export function isCityIndexable(spotCount: number): boolean {
  return spotCount >= MIN_CITY_SPOTS;
}

/** At least one indexed city, or at least 3 spots in all. */
export function isCountryIndexable(country: {
  count: number;
  cities: { count: number }[];
}): boolean {
  return (
    country.count >= MIN_COUNTRY_SPOTS || country.cities.some((city) => isCityIndexable(city.count))
  );
}

/**
 * A published spot with a written description, or with at least one live review. Spots have no
 * public photos, so there is no third way in. Whether the spot is published is the API's to say:
 * it hands out only LIVE spots.
 */
export function isSpotIndexable(spot: { descriptionLength: number; reviewCount: number }): boolean {
  return spot.descriptionLength >= MIN_SPOT_DESCRIPTION || spot.reviewCount >= 1;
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
 * is left out but still counts for its city's date and total, as it is a published spot there.
 */
export function cruisingSitemapPaths(spots: SitemapSpot[]): SitemapPath[] {
  const countries = new Map<
    string,
    { count: number; updatedAt: string; cities: Map<string, { count: number; updatedAt: string }> }
  >();
  for (const spot of spots) {
    const code = spot.countryCode.toLowerCase();
    const country = countries.get(code) ?? {
      count: 0,
      updatedAt: spot.updatedAt,
      cities: new Map(),
    };
    country.count += 1;
    country.updatedAt = later(country.updatedAt, spot.updatedAt);
    const city = country.cities.get(spot.citySlug) ?? { count: 0, updatedAt: spot.updatedAt };
    city.count += 1;
    city.updatedAt = later(city.updatedAt, spot.updatedAt);
    country.cities.set(spot.citySlug, city);
    countries.set(code, country);
  }
  const paths: SitemapPath[] = spots
    .filter(isSpotIndexable)
    .map((spot) => ({ path: `/spots/${spot.slug}`, lastModified: day(spot.updatedAt) }));
  for (const [code, country] of countries) {
    const cities = [...country.cities];
    if (isCountryIndexable({ count: country.count, cities: cities.map(([, c]) => c) })) {
      paths.push({ path: `/places/${code}`, lastModified: day(country.updatedAt) });
    }
    for (const [slug, city] of cities) {
      if (isCityIndexable(city.count)) {
        paths.push({ path: `/places/${code}/${slug}`, lastModified: day(city.updatedAt) });
      }
    }
  }
  return paths;
}

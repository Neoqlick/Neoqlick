import type { HealthCenterPlaces } from '@/lib/cruising-safety';

/**
 * Which health city pages (`/health/{cc}/{city}`) are worth ranking. A page below the threshold
 * stays open to everyone but is sent `noindex, follow`, is left out of the sitemap and is not
 * linked as a page to read. One centre would be a card plus guidance that is the same in every
 * city: a thin page, and the centre is already on `/health`.
 */
export const MIN_HEALTH_CITY_CENTERS = 2;

/** Whether a city with this many testing centres has an indexed health page. */
export function isHealthCityIndexed(centers: unknown): boolean {
  return (
    typeof centers === 'number' && Number.isFinite(centers) && centers >= MIN_HEALTH_CITY_CENTERS
  );
}

/** The health page of a city, on the app's host and without the language. */
export function healthCityPath(countryCode: string, citySlug: string): string {
  return `/health/${countryCode.toLowerCase()}/${citySlug}`;
}

/** The pages of the sitemap: the cities of the places list that reach the threshold. */
export function healthCityPaths(places: HealthCenterPlaces): { path: string }[] {
  return places.countries.flatMap((country) =>
    country.cities
      .filter((city) => isHealthCityIndexed(city.count))
      .map((city) => ({ path: healthCityPath(country.countryCode, city.citySlug) })),
  );
}

/** The `robots` metadata of a health city page that is not worth indexing; none for one that is. */
export function healthCityRobots(centers: number): { robots?: { index: false; follow: true } } {
  return isHealthCityIndexed(centers) ? {} : { robots: { index: false, follow: true } };
}

import type { CruisingPlaces } from './api/cruising';
import { isCityIndexable, usableCount } from './cruising-indexing';

/** The cities the portal's home lists. */
export const PORTAL_CITIES = 12;

export type PortalCity = { countryCode: string; city: string; citySlug: string; count: number };

/**
 * The cities with the most places across all countries, ties by name so the order is stable.
 * Only indexed cities (the sitemap's rule: enough indexable spots), so no list of "main cities"
 * links to a page that sends `noindex`. Malformed rows are left out; an empty list means no block.
 */
export function topCities(
  places: CruisingPlaces | null | undefined,
  locale: string,
  limit = PORTAL_CITIES,
): PortalCity[] {
  if (!places || !Array.isArray(places.countries)) return [];
  const collator = new Intl.Collator(locale);
  return places.countries
    .flatMap((country) =>
      (Array.isArray(country.cities) ? country.cities : []).map((city) => ({
        countryCode: country.countryCode,
        city: city.city,
        citySlug: city.citySlug,
        count: city.count,
        indexed: isCityIndexable(usableCount(city.indexableCount, city.count)),
      })),
    )
    .filter((c) => c.indexed && c.count > 0 && c.city && c.citySlug && c.countryCode)
    .sort(
      (a, b) =>
        b.count - a.count ||
        collator.compare(a.city, b.city) ||
        a.countryCode.localeCompare(b.countryCode),
    )
    .slice(0, limit)
    .map(({ countryCode, city, citySlug, count }) => ({ countryCode, city, citySlug, count }));
}

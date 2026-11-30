import type { CruisingPlaces } from './api/cruising';
import { SPOT_TYPES, type CruisingSpotType } from './cruising';

/** The places pages' lists (architecture 10.5.1, point 2): ordering and the city page's type filter. */

type Country = CruisingPlaces['countries'][number];

/** Countries and, in each, cities with the most spots first; ties by name so the order is stable. */
export function sortPlaces(countries: readonly Country[], locale: string): Country[] {
  const collator = new Intl.Collator(locale);
  return countries
    .map((country) => ({
      ...country,
      cities: [...country.cities].sort(
        (a, b) => b.count - a.count || collator.compare(a.city, b.city),
      ),
    }))
    .sort((a, b) => b.count - a.count || a.countryCode.localeCompare(b.countryCode));
}

/** How many cities a country shows on /places before "all the cities". */
export const CITIES_PER_COUNTRY = 8;

/** A country with more cities than this takes a whole row of /places. */
export const WIDE_FROM = 3;

/** The types a city has, with how many spots each, in the order of `SPOT_TYPES`. */
export function typeCounts(
  spots: readonly { type: CruisingSpotType }[],
): { type: CruisingSpotType; count: number }[] {
  return SPOT_TYPES.map((type) => ({
    type,
    count: spots.filter((spot) => spot.type === type).length,
  })).filter((entry) => entry.count > 0);
}

/** The `?type=` of the city page: a known type, else null (an unknown value is ignored). */
export function cityTypeFilter(value: string | string[] | undefined): CruisingSpotType | null {
  const first = Array.isArray(value) ? value[0] : value;
  return SPOT_TYPES.find((type) => type === first) ?? null;
}

/** The address of a city page filtered by type (no JavaScript needed: a plain link). */
export function cityFilterHref(base: string, type: CruisingSpotType | null): string {
  return type ? `${base}?type=${type}` : base;
}

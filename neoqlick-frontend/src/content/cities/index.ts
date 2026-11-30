import { barcelona } from './barcelona';
import { madrid } from './madrid';
import type { CityContent } from './types';

export type { CityContent, CityText } from './types';

/** The cities with their own text, by `country/slug` in lower case; add one here to give it. */
const CITIES: Record<string, CityContent> = {
  'es/madrid': madrid,
  'es/barcelona': barcelona,
};

export const CITY_CONTENT_KEYS = Object.keys(CITIES);

/** The own content of a city, or null: every other city's page stays as it was. */
export function cityContent(countryCode: string, citySlug: string): CityContent | null {
  return CITIES[`${countryCode.toLowerCase()}/${citySlug}`] ?? null;
}

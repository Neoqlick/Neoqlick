import { SPOT_TYPES, type CruisingSpotType } from './cruising';
import { typeCounts } from './cruising-places';
import { isCityIndexable, usableCount } from './cruising-indexing';

/**
 * What a city page can say from the data alone: counts by type and of reviews, the best rated
 * spot and the testing centres of the city. Public, LIVE data only; nothing about members, check-ins
 * or presence.
 */

/** How many testing centres a city page names (the rest are on the health page). */
export const CITY_CENTERS_SHOWN = 5;

/** The country's other cities a city page links when it has no configured nearby list. */
export const CITY_ELSEWHERE = 6;

type ListedSpot = {
  name: string;
  type: CruisingSpotType;
  ratingAvg: number;
  ratingCount: number;
};

export type CityFacts = {
  total: number;
  reviews: number;
  types: { type: CruisingSpotType; count: number }[];
  /** The best rated spot with at least one review, else null. */
  best: { name: string; ratingAvg: number; ratingCount: number } | null;
  centers: number;
};

/** What the API counts for the whole city, which can be more than the spots it lists. */
export type WholeCity = {
  count?: unknown;
  reviewCount?: unknown;
  typeCounts?: unknown;
};

const count = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : undefined;

/** The whole city's spots per type, in the order of the types; undefined when it is not usable. */
function wholeTypes(value: unknown): { type: CruisingSpotType; count: number }[] | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const found = SPOT_TYPES.flatMap((type) => {
    const n = count((value as Record<string, unknown>)[type]);
    return n ? [{ type, count: n }] : [];
  });
  return found.length > 0 ? found : undefined;
}

/**
 * The numbers of a city's page: the whole city's figures when the API gave them, else those of the
 * spots the page lists. `reviews` is the sum of the LIVE reviews; `best` is the highest average (more reviews, then name, break ties so the answer is
 * stable). `centers` is how many testing centres the city has.
 */
export function cityFacts(
  spots: readonly ListedSpot[],
  centers = 0,
  whole: WholeCity = {},
): CityFacts {
  const rated = spots.filter((spot) => spot.ratingCount > 0);
  const best =
    [...rated].sort(
      (a, b) =>
        b.ratingAvg - a.ratingAvg || b.ratingCount - a.ratingCount || a.name.localeCompare(b.name),
    )[0] ?? null;
  return {
    total: count(whole.count) ?? spots.length,
    reviews: count(whole.reviewCount) ?? rated.reduce((sum, spot) => sum + spot.ratingCount, 0),
    types: wholeTypes(whole.typeCounts) ?? typeCounts(spots),
    best: best
      ? { name: best.name, ratingAvg: best.ratingAvg, ratingCount: best.ratingCount }
      : null,
    centers,
  };
}

/** The wording of the generated FAQ: the page's translator, its type names and its list format. */
export type FaqWords = {
  text: (key: string, values: Record<string, string | number>) => string;
  type: (type: CruisingSpotType) => string;
  list: (items: string[]) => string;
  rating: (value: number) => string;
};

/**
 * The FAQ of a city that has no hand-written text: up to five questions whose answers are the
 * numbers above and nothing else. A question with no data behind it (no review, no testing centre)
 * is not asked. The same array is rendered and sent as `FAQPage` JSON-LD.
 */
export function generatedFaq(
  facts: CityFacts,
  city: string,
  words: FaqWords,
): { q: string; a: string }[] {
  const faq: { q: string; a: string }[] = [];
  if (facts.total === 0) return faq;
  faq.push({
    q: words.text('faqCountQ', { city }),
    a: words.text(facts.reviews > 0 ? 'faqCountReviewsA' : 'faqCountA', {
      city,
      count: facts.total,
      reviews: facts.reviews,
    }),
  });
  faq.push({
    q: words.text('faqTypesQ', { city }),
    a: words.text('faqTypesA', {
      city,
      count: facts.types.length,
      types: words.list(facts.types.map((entry) => `${words.type(entry.type)} (${entry.count})`)),
    }),
  });
  if (facts.best) {
    faq.push({
      q: words.text('faqBestQ', { city }),
      a: words.text('faqBestA', {
        name: facts.best.name,
        rating: words.rating(facts.best.ratingAvg),
        count: facts.best.ratingCount,
      }),
    });
  }
  if (facts.centers > 0) {
    faq.push({
      q: words.text('faqCentersQ', { city }),
      a: words.text('faqCentersA', { city, count: facts.centers }),
    });
  }
  return faq;
}

type CenterRef = { countryCode: string; citySlug: string; name: string };

/**
 * The testing centres of a city: the ones whose country and city slug are the city's. An exact
 * match, never by distance or by text: the centres and the spots take the slug from the same
 * function in the API. By name, so the list is stable.
 */
export function centersInCity<T extends CenterRef>(
  centers: readonly T[],
  countryCode: string,
  citySlug: string,
): T[] {
  const country = countryCode.toUpperCase();
  return centers
    .filter(
      (center) => center.countryCode.toUpperCase() === country && center.citySlug === citySlug,
    )
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** The cities of a list that are indexed themselves: the ones worth linking as "nearby". */
export function indexedOnly<T extends { indexableCount?: unknown; count?: unknown }>(
  cities: readonly T[],
): T[] {
  return cities.filter((city) => isCityIndexable(usableCount(city.indexableCount, city.count)));
}

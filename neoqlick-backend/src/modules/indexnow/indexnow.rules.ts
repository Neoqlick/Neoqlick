import {
  isCityIndexable,
  isCountryIndexable,
  isSpotIndexable,
} from '../cruising/cruising-indexing.js';

/**
 * The languages of Cruising's pages (the website's `routing.locales`; a test keeps them equal), the
 * ones every address is sent in. A new language is one line here.
 */
export const CRUISING_PAGE_LOCALES = ['en', 'es', 'fr', 'de', 'it', 'pt', 'pt-br'] as const;

/** The languages that were sent before the stored set existed (the six before `pt-br`). */
export const LEGACY_PAGE_LOCALES: readonly string[] = ['en', 'es', 'fr', 'de', 'it', 'pt'];

/** The languages in `now` that `before` did not have. */
export function addedLocales(before: readonly string[], now: readonly string[]): string[] {
  return now.filter((locale) => !before.includes(locale));
}

/** Whether two language lists hold the same languages, in any order. */
export function sameLocales(a: readonly string[], b: readonly string[]): boolean {
  return (
    a.length === b.length && addedLocales(a, b).length === 0 && addedLocales(b, a).length === 0
  );
}

/** What the public sitemap says about a LIVE spot (`GET /cruising/sitemap`). */
export interface SitemapSpot {
  slug: string;
  countryCode: string;
  citySlug: string;
  descriptionLength: number;
  reviewCount: number;
  /** `YYYY-MM-DD`: the spot's content day. */
  updatedAt: string;
}

/** A row of the job's memory. */
export interface StoredPage {
  path: string;
  modified: string;
  listed: boolean;
}

/** A change to remember, and so to send. */
export interface PageChange {
  path: string;
  modified: string;
  listed: boolean;
}

/** IndexNow takes at most this many URLs in one request. */
export const MAX_URLS_PER_REQUEST = 10_000;

/** How often the sitemap is read again. */
export const SCAN_EVERY_MS = 10 * 60 * 1000;

/** The first retry waits this long, then twice as long each time, up to `MAX_RETRY_MS`. */
export const FIRST_RETRY_MS = 60 * 1000;
export const MAX_RETRY_MS = 60 * 60 * 1000;

const later = (a: string, b: string): string => (a >= b ? a : b);

/**
 * The addresses the sitemap lists now, each with its content day, by the same rules as the website:
 * an indexable spot; a city with `MIN_CITY_SPOTS` indexable spots; a country with an indexed city or
 * `MIN_COUNTRY_SPOTS` indexable spots. A city's and a country's day is the latest of all its spots,
 * the thin ones included (a new spot changes the page). A thin spot is never listed.
 */
export function listedPages(spots: readonly SitemapSpot[]): Map<string, string> {
  const countries = new Map<
    string,
    { day: string; cities: Map<string, { indexable: number; day: string }> }
  >();
  const listed = new Map<string, string>();
  for (const spot of spots) {
    const code = spot.countryCode.toLowerCase();
    const country = countries.get(code) ?? { day: spot.updatedAt, cities: new Map() };
    country.day = later(country.day, spot.updatedAt);
    const city = country.cities.get(spot.citySlug) ?? { indexable: 0, day: spot.updatedAt };
    city.day = later(city.day, spot.updatedAt);
    if (isSpotIndexable(spot)) {
      city.indexable += 1;
      listed.set(`/spots/${spot.slug}`, spot.updatedAt);
    }
    country.cities.set(spot.citySlug, city);
    countries.set(code, country);
  }
  for (const [code, country] of countries) {
    const cities = [...country.cities];
    if (isCountryIndexable(cities.map(([, city]) => city.indexable))) {
      listed.set(`/places/${code}`, country.day);
    }
    for (const [slug, city] of cities) {
      if (isCityIndexable(city.indexable)) listed.set(`/places/${code}/${slug}`, city.day);
    }
  }
  return listed;
}

/**
 * What differs between the sitemap now and what was remembered: an address that is new, whose day
 * moved or that is listed again; an address that was listed and is gone (kept with its last day).
 */
export function changesBetween(
  now: ReadonlyMap<string, string>,
  stored: readonly StoredPage[],
): PageChange[] {
  const known = new Map(stored.map((page) => [page.path, page]));
  const changes: PageChange[] = [];
  for (const [path, modified] of now) {
    const before = known.get(path);
    if (!before || !before.listed || before.modified !== modified) {
      changes.push({ path, modified, listed: true });
    }
  }
  for (const page of stored) {
    if (page.listed && !now.has(page.path)) {
      changes.push({ path: page.path, modified: page.modified, listed: false });
    }
  }
  return changes;
}

/** An address in every language of the host. */
export function urlsOf(
  origin: string,
  path: string,
  locales: readonly string[] = CRUISING_PAGE_LOCALES,
): string[] {
  return locales.map((locale) => `${origin}/${locale}${path}`);
}

/** How many paths go in one request, so that their URLs (a path in every language) fit. */
export function pathsPerRequest(locales: readonly string[] = CRUISING_PAGE_LOCALES): number {
  return Math.max(1, Math.floor(MAX_URLS_PER_REQUEST / locales.length));
}

export function chunk<T>(items: readonly T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let at = 0; at < items.length; at += size) chunks.push(items.slice(at, at + size));
  return chunks;
}

/** The wait after the `failures`-th failure in a row (1, 2, 4... minutes, at most an hour). */
export function retryDelayMs(failures: number): number {
  return Math.min(MAX_RETRY_MS, FIRST_RETRY_MS * 2 ** Math.max(0, failures - 1));
}

/** What the endpoint's answer means: sent, to try again later, or refused for good. */
export function outcomeOf(status: number): 'sent' | 'retry' | 'refused' {
  if (status === 200 || status === 202) return 'sent';
  if (status === 429 || status >= 500) return 'retry';
  return 'refused';
}

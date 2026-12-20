import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  MIN_CITY_SPOTS,
  MIN_COUNTRY_SPOTS,
  MIN_SPOT_DESCRIPTION,
} from '../cruising/cruising-indexing.js';
import {
  CRUISING_PAGE_LOCALES,
  LEGACY_PAGE_LOCALES,
  addedLocales,
  sameLocales,
  MAX_URLS_PER_REQUEST,
  changesBetween,
  chunk,
  listedPages,
  outcomeOf,
  pathsPerRequest,
  retryDelayMs,
  urlsOf,
  type SitemapSpot,
} from './indexnow.rules.js';

const LONG = 40;
const spot = (slug: string, over: Partial<SitemapSpot> = {}): SitemapSpot => ({
  slug,
  countryCode: 'ES',
  citySlug: 'madrid',
  descriptionLength: LONG,
  reviewCount: 0,
  updatedAt: '2026-11-01',
  ...over,
});
const thin = (slug: string, over: Partial<SitemapSpot> = {}) =>
  spot(slug, { descriptionLength: 39, ...over });

/** Pages of `n` cities with one indexable spot each, in Spain. */
const spread = (n: number) =>
  listedPages(Array.from({ length: n }, (_, i) => spot(`s${i}`, { citySlug: `city-${i}` })));

describe('listedPages (what the sitemap lists)', () => {
  it('lists an indexable spot, a city of three and the country', () => {
    const pages = listedPages([spot('a'), spot('b'), spot('c')]);
    expect([...pages.keys()].toSorted()).toEqual([
      '/places/es',
      '/places/es/madrid',
      '/spots/a',
      '/spots/b',
      '/spots/c',
    ]);
  });

  it('never lists a thin spot, and a thin spot counts for no threshold', () => {
    const pages = listedPages([spot('a'), spot('b'), thin('c')]);
    expect([...pages.keys()]).toEqual(['/spots/a', '/spots/b']);
  });

  it('lists a spot with a review and a short description', () => {
    expect(listedPages([thin('a', { reviewCount: 1 })]).has('/spots/a')).toBe(true);
  });

  it('lists a country of three indexable spots in three cities, and none of two', () => {
    expect(spread(3).has('/places/es')).toBe(true);
    expect(spread(2).has('/places/es')).toBe(false);
    expect([...spread(3).keys()].some((path) => path.startsWith('/places/es/'))).toBe(false);
  });

  it('dates a city and a country by the latest of all their spots, thin ones too', () => {
    const pages = listedPages([
      spot('a', { updatedAt: '2026-11-01' }),
      spot('b', { updatedAt: '2026-11-02' }),
      spot('c', { updatedAt: '2026-11-03' }),
      thin('d', { updatedAt: '2026-12-05' }),
    ]);
    expect(pages.get('/spots/c')).toBe('2026-11-03');
    expect(pages.get('/places/es/madrid')).toBe('2026-12-05');
    expect(pages.get('/places/es')).toBe('2026-12-05');
  });

  it('lower-cases the country in the path', () => {
    expect(listedPages([spot('a', { countryCode: 'PT' })]).size).toBe(1);
    const pages = listedPages(
      [spot('a'), spot('b'), spot('c')].map((s) => ({ ...s, countryCode: 'PT' })),
    );
    expect(pages.has('/places/pt')).toBe(true);
  });
});

const now = (entries: [string, string][]) => new Map(entries);

describe('changesBetween (what is to be sent)', () => {
  it('queues a new address, a changed day and an address listed again', () => {
    const stored = [
      { path: '/spots/same', modified: '2026-11-01', listed: true },
      { path: '/spots/moved', modified: '2026-11-01', listed: true },
      { path: '/spots/back', modified: '2026-11-01', listed: false },
    ];
    const changes = changesBetween(
      now([
        ['/spots/same', '2026-11-01'],
        ['/spots/moved', '2026-11-09'],
        ['/spots/back', '2026-11-01'],
        ['/spots/new', '2026-11-02'],
      ]),
      stored,
    );
    expect(changes).toEqual([
      { path: '/spots/moved', modified: '2026-11-09', listed: true },
      { path: '/spots/back', modified: '2026-11-01', listed: true },
      { path: '/spots/new', modified: '2026-11-02', listed: true },
    ]);
  });

  it('queues the removal of an address that left the sitemap, once', () => {
    const stored = [
      { path: '/spots/gone', modified: '2026-11-01', listed: true },
      { path: '/spots/already', modified: '2026-11-01', listed: false },
    ];
    expect(changesBetween(now([]), stored)).toEqual([
      { path: '/spots/gone', modified: '2026-11-01', listed: false },
    ]);
  });

  it('sends nothing when nothing changed', () => {
    expect(
      changesBetween(now([['/spots/a', '2026-11-01']]), [
        { path: '/spots/a', modified: '2026-11-01', listed: true },
      ]),
    ).toEqual([]);
  });
});

describe('urls, batches and waits', () => {
  it('writes an address in every language of the account', () => {
    expect(urlsOf('https://cruising.neoqlick.com', '/spots/a')).toEqual(
      CRUISING_PAGE_LOCALES.map((locale) => `https://cruising.neoqlick.com/${locale}/spots/a`),
    );
  });

  it('writes the Brazilian pages in lower case, as the sitemap does', () => {
    expect(urlsOf('https://cruising.neoqlick.com', '/spots/a')).toContain(
      'https://cruising.neoqlick.com/pt-br/spots/a',
    );
    expect(pathsPerRequest()).toBe(1428);
  });

  it('keeps a request within 10,000 URLs whatever the number of languages', () => {
    expect(pathsPerRequest() * CRUISING_PAGE_LOCALES.length).toBeLessThanOrEqual(
      MAX_URLS_PER_REQUEST,
    );
    expect(pathsPerRequest(['en'])).toBe(10_000);
    expect(pathsPerRequest(Array.from({ length: 20_000 }, String))).toBe(1);
  });

  it('cuts a list into runs', () => {
    expect(chunk([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
    expect(chunk([], 2)).toEqual([]);
  });

  it('waits 1, 2, 4 minutes and no more than an hour', () => {
    expect([1, 2, 3, 4].map(retryDelayMs)).toEqual([60_000, 120_000, 240_000, 480_000]);
    expect(retryDelayMs(40)).toBe(3_600_000);
  });

  it('reads the answer: 200 and 202 sent, 429 and 5xx later, other refused', () => {
    expect([200, 202, 429, 500, 503, 400, 403, 422].map(outcomeOf)).toEqual([
      'sent',
      'sent',
      'retry',
      'retry',
      'retry',
      'refused',
      'refused',
      'refused',
    ]);
  });
});

/**
 * The website's source, in the same repository. `npm test` inside the API's container sees only
 * `neoqlick-backend/`, so these checks are skipped there (and say why); CI has the whole tree.
 */
const SITE_SRC = join(import.meta.dirname, '../../../../neoqlick-frontend/src');
const hasSite = existsSync(join(SITE_SRC, 'i18n/routing.ts'));
const site = (file: string) => readFileSync(join(SITE_SRC, file), 'utf8');

describe.skipIf(!hasSite)(
  'what the website holds too (skipped: neoqlick-frontend/src is not next to the API)',
  () => {
    it('sends in the website routing languages, so a new language fails here until added', () => {
      const match = /locales:\s*\[([^\]]+)\]/.exec(site('i18n/routing.ts'));
      const locales = [...(match?.[1] ?? '').matchAll(/'([^']+)'/g)].map((m) => m[1]);
      expect([...CRUISING_PAGE_LOCALES]).toEqual(locales);
    });

    it("uses the website's thresholds, as the API's constants have them", () => {
      const text = site('lib/cruising-indexing.ts');
      const number = (name: string) =>
        Number(new RegExp(`export const ${name} = (\\d+);`).exec(text)?.[1]);
      expect(number('MIN_CITY_SPOTS')).toBe(MIN_CITY_SPOTS);
      expect(number('MIN_COUNTRY_SPOTS')).toBe(MIN_COUNTRY_SPOTS);
      expect(number('MIN_SPOT_DESCRIPTION')).toBe(MIN_SPOT_DESCRIPTION);
    });
  },
);

describe('the language set that was sent', () => {
  it('finds the added languages and compares sets in any order', () => {
    expect(addedLocales(LEGACY_PAGE_LOCALES, CRUISING_PAGE_LOCALES)).toEqual(['pt-br']);
    expect(addedLocales(CRUISING_PAGE_LOCALES, ['en'])).toEqual([]);
    expect(sameLocales(['en', 'es'], ['es', 'en'])).toBe(true);
    expect(sameLocales(['en'], ['en', 'es'])).toBe(false);
    expect(sameLocales(['en', 'es'], ['en', 'fr'])).toBe(false);
  });
});

import { isCityIndexable, thinPageRobots, usableCount } from '@/lib/cruising-indexing';
import type { CityText } from '@/content/cities';
import { htmlLangOf } from '@/i18n/routing';

type Faq = CityText['faq'];

/**
 * Whether a city page shows its own long text (and the FAQ JSON-LD): not on a filtered view
 * (`?type=`), which is the same page, `noindex` and canonical to the city, so repeating it there
 * would only duplicate it.
 */
export function showsCityContent(typeParam: string | string[] | undefined): boolean {
  return typeParam === undefined;
}

/**
 * A filtered view of a city is not indexed (its canonical stays the city's); neither is a city
 * with fewer indexable spots than the index threshold. The plain page of any other is.
 */
export function cityRobots(
  typeParam: string | string[] | undefined,
  city: CityIndexCounts,
): ReturnType<typeof thinPageRobots> {
  return thinPageRobots(isCityPageIndexed(typeParam, city));
}

/**
 * What the city page judges by: `indexableCount` is the whole city's (the API's), and `items` the
 * spots listed, whose number stands in when the API sent no usable count.
 */
export type CityIndexCounts = { indexableCount?: unknown; items: readonly unknown[] };

/**
 * Whether the city page is indexed: the plain page of a city with enough indexable spots. The same answer
 * decides its `robots` and whether it carries structured data (a `noindex` page carries none).
 */
export function isCityPageIndexed(
  typeParam: string | string[] | undefined,
  city: CityIndexCounts,
): boolean {
  return (
    showsCityContent(typeParam) &&
    isCityIndexable(usableCount(city.indexableCount, city.items.length))
  );
}

/** FAQPage structured data built from the very questions the page renders, so they cannot differ. */
export function faqJsonLd(faq: Faq, locale: string, url: string): Record<string, unknown> {
  return {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    '@id': `${url}#faq`,
    inLanguage: htmlLangOf(locale),
    mainEntity: faq.map(({ q, a }) => ({
      '@type': 'Question',
      name: q,
      acceptedAnswer: { '@type': 'Answer', text: a },
    })),
  };
}

/**
 * The cities to link under a city's text: its nearby ones the data has, else (when the content asks
 * for it) the country's largest by count, never the city itself.
 */
export function relatedCities(
  content: { nearby: readonly string[]; elsewhere?: number },
  cities: readonly { city: string; citySlug: string; count: number }[],
  currentSlug: string,
): { kind: 'nearby' | 'country'; cities: { city: string; citySlug: string }[] } {
  const others = cities.filter((entry) => entry.citySlug !== currentSlug);
  const near = nearbyCities(content.nearby, others);
  if (near.length > 0 || !content.elsewhere) return { kind: 'nearby', cities: near };
  const largest = [...others].sort((a, b) => b.count - a.count || a.city.localeCompare(b.city));
  return { kind: 'country', cities: largest.slice(0, content.elsewhere) };
}

/** The nearby cities of a city's content that the places list has, in the content's order. */
export function nearbyCities(
  nearby: readonly string[],
  cities: readonly { city: string; citySlug: string }[],
): { city: string; citySlug: string }[] {
  return nearby.flatMap((slug) => cities.filter((entry) => entry.citySlug === slug));
}

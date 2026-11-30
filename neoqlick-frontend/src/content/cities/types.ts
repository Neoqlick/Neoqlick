import type { AppLocale } from '@/i18n/routing';

/**
 * The own text of a city page (architecture 6.3, "Own content for some cities"): written by hand,
 * general and checkable, with no number in it (counts come from the data) and nothing about a
 * venue. A city is one file with its text in every language, so none can ship incomplete.
 */
export type CityText = {
  /** Two short paragraphs under the title. */
  intro: readonly string[];
  /** How the city's places are grouped; the page adds the types and their counts after it. */
  grouping: string;
  /** Four safety and respect notes. */
  safety: readonly { title: string; text: string }[];
  /** Five questions; also sent as FAQPage JSON-LD, so a question is plain text. */
  faq: readonly { q: string; a: string }[];
};

export type CityContent = {
  /** Slugs of truly nearby cities in the same country; the page links those the data has. */
  nearby: readonly string[];
  /** With none nearby: how many of the country's largest cities (by the data) to link instead. */
  elsewhere?: number;
  text: Record<AppLocale, CityText>;
};

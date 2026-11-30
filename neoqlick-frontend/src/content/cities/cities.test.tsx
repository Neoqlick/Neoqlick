import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { CityFaq } from '@/components/cruising/CityContent';
import { routing } from '@/i18n/routing';
import {
  cityRobots,
  faqJsonLd,
  nearbyCities,
  relatedCities,
  showsCityContent,
} from '@/lib/city-content';
import { CITY_CONTENT_KEYS, cityContent, type CityText } from '.';

const KEYS = ['es/madrid', 'es/barcelona'];

/** The slugs Spain has in production today: a configured slug that is not here would never show. */
const SPAIN_SLUGS = [
  'barcelona',
  'torremolinos',
  'maspalomas',
  'alicante',
  'madrid',
  'benidorm',
  'ibiza',
  'granada',
  'murcia',
  'bilbao',
  'palma',
  'sevilla',
  'cordoba',
  'sitges',
  'vera',
  'zaragoza',
  'cartagena',
  'donostia-san-sebastian',
  'elche',
  'gijon',
  'jerez-de-la-frontera',
  'lleida',
  'malaga',
  'puerto-de-la-cruz',
  'reus',
  'santiago-de-compostela',
  'torrevieja',
  'valencia',
  'vigo',
];

function strings(text: CityText): string[] {
  return [
    ...text.intro,
    text.grouping,
    ...text.safety.flatMap((note) => [note.title, note.text]),
    ...text.faq.flatMap((item) => [item.q, item.a]),
  ];
}

/** Runs of six words, to catch a sentence copied from one city to the other. */
function shingles(text: CityText): Set<string> {
  const found = new Set<string>();
  for (const value of strings(text)) {
    const words = value
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s]/gu, '')
      .split(/\s+/);
    for (let i = 0; i + 6 <= words.length; i += 1) found.add(words.slice(i, i + 6).join(' '));
  }
  return found;
}

describe('cities with own content', () => {
  it('are Madrid and Barcelona', () => {
    expect([...CITY_CONTENT_KEYS].sort()).toEqual([...KEYS].sort());
  });

  for (const key of KEYS) {
    const [country, slug] = key.split('/') as [string, string];
    const content = cityContent(country, slug);

    for (const locale of routing.locales) {
      it(`${key} is complete in ${locale}`, () => {
        const text = content?.text[locale];
        expect(text).toBeDefined();
        if (!text) return;
        expect(text.intro).toHaveLength(2);
        expect(text.safety).toHaveLength(4);
        expect(text.faq.length).toBeGreaterThanOrEqual(4);
        expect(text.faq.length).toBeLessThanOrEqual(6);
        for (const value of strings(text)) {
          expect(value.trim()).toBe(value);
          expect(value.length).toBeGreaterThan(8);
          expect(value).not.toMatch(/codeqlick/i);
          // Counts come from the data: the only numbers are the age and the 24 hours.
          expect(value.replace(/\b(18|24)\b/g, '')).not.toMatch(/\d/);
        }
        // The questions are JSON-LD names: plain text, no markup, no duplicates.
        expect(new Set(text.faq.map((item) => item.q)).size).toBe(text.faq.length);
        for (const item of text.faq) expect(`${item.q}${item.a}`).not.toMatch(/[<>]/);
      });
    }
  }

  for (const locale of routing.locales) {
    it(`do not repeat each other in ${locale}`, () => {
      const a = cityContent('ES', 'madrid')?.text[locale];
      const b = cityContent('ES', 'barcelona')?.text[locale];
      if (!a || !b) throw new Error('missing');
      const first = new Set(strings(a));
      for (const value of strings(b)) expect(first.has(value), value).toBe(false);
      const shared = [...shingles(a)].filter((run) => shingles(b).has(run));
      expect(shared.length, shared.join(' | ')).toBeLessThanOrEqual(2);
    });
  }

  for (const key of KEYS) {
    it(`${key} links only slugs that exist`, () => {
      const [country, slug] = key.split('/') as [string, string];
      const content = cityContent(country, slug);
      for (const near of content?.nearby ?? []) {
        expect(SPAIN_SLUGS, near).toContain(near);
        expect(near).not.toBe(slug);
      }
    });
  }

  it('leave every other city as it was', () => {
    expect(cityContent('ES', 'valencia')).toBeNull();
    expect(cityContent('FR', 'madrid')).toBeNull();
    expect(cityContent('ES', 'madrid-centro')).toBeNull();
    expect(cityContent('es', 'madrid')).not.toBeNull();
  });
});

describe('FAQ structured data', () => {
  for (const key of KEYS) {
    for (const locale of routing.locales) {
      it(`${key} ${locale}: the JSON-LD is the visible text`, () => {
        const [country, slug] = key.split('/') as [string, string];
        const faq = cityContent(country, slug)?.text[locale].faq ?? [];
        const html = renderToStaticMarkup(<CityFaq faq={faq} />);
        const decode = (value: string) =>
          value
            .replaceAll('&#x27;', "'")
            .replaceAll('&quot;', '"')
            .replaceAll('&lt;', '<')
            .replaceAll('&gt;', '>')
            .replaceAll('&amp;', '&');
        const summaries = [...html.matchAll(/<summary>(.*?)<\/summary>/g)].map((m) =>
          decode(m[1] ?? ''),
        );
        const answers = [...html.matchAll(/<\/summary><p>(.*?)<\/p>/g)].map((m) =>
          decode(m[1] ?? ''),
        );
        const data = faqJsonLd(faq, locale, 'https://cruising.neoqlick.com/x') as {
          '@type': string;
          inLanguage: string;
          mainEntity: { name: string; acceptedAnswer: { text: string } }[];
        };
        expect(data['@type']).toBe('FAQPage');
        expect(data.inLanguage).toBe(locale);
        expect(data.mainEntity.map((item) => item.name)).toEqual(summaries);
        expect(data.mainEntity.map((item) => item.acceptedAnswer.text)).toEqual(answers);
        expect(html).toContain('<details');
      });
    }
  }
});

describe('filtered views and nearby cities', () => {
  it('keep the filter noindex and drop the long text', () => {
    expect(cityRobots('PARK')).toEqual({ robots: { index: false, follow: true } });
    expect(cityRobots(['PARK'])).toEqual({ robots: { index: false, follow: true } });
    expect(cityRobots(undefined)).toEqual({});
    expect(showsCityContent(undefined)).toBe(true);
    expect(showsCityContent('SAUNA')).toBe(false);
  });

  it('falls back to the largest cities of the country, never the city itself', () => {
    const cities = [
      { city: 'Madrid', citySlug: 'madrid', count: 9 },
      { city: 'Sevilla', citySlug: 'sevilla', count: 4 },
      { city: 'Bilbao', citySlug: 'bilbao', count: 6 },
      { city: 'Vigo', citySlug: 'vigo', count: 1 },
    ];
    const madrid = cityContent('ES', 'madrid');
    if (!madrid) throw new Error('missing');
    const related = relatedCities(madrid, cities, 'madrid');
    expect(related.kind).toBe('country');
    expect(related.cities.map((c) => c.citySlug)).toEqual(['bilbao', 'sevilla', 'vigo']);
    const barcelona = cityContent('ES', 'barcelona');
    if (!barcelona) throw new Error('missing');
    expect(relatedCities(barcelona, cities, 'barcelona')).toEqual({ kind: 'nearby', cities: [] });
    const withSitges = [...cities, { city: 'Sitges', citySlug: 'sitges', count: 2 }];
    expect(relatedCities(barcelona, withSitges, 'barcelona').cities).toEqual([
      { city: 'Sitges', citySlug: 'sitges', count: 2 },
    ]);
  });

  it('links only the nearby cities the data has, in the content order', () => {
    const cities = [
      { city: 'Toledo', citySlug: 'toledo' },
      { city: 'Getafe', citySlug: 'getafe' },
      { city: 'Elsewhere', citySlug: 'elsewhere' },
    ];
    expect(nearbyCities(['alcala-de-henares', 'getafe', 'toledo'], cities)).toEqual([
      cities[1],
      cities[0],
    ]);
    expect(nearbyCities(['girona'], cities)).toEqual([]);
  });
});

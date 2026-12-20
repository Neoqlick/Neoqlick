import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { CityFaq } from '@/components/cruising/CityContent';
import { createTranslator } from 'use-intl';
import { formatRating } from '@/lib/cruising';
import { generatedFaq, type CityFacts } from '@/lib/city-data';
import { HTML_LANG, routing, type AppLocale } from '@/i18n/routing';
import de from '@/messages/de.json';
import en from '@/messages/en.json';
import es from '@/messages/es.json';
import fr from '@/messages/fr.json';
import it_ from '@/messages/it.json';
import pt from '@/messages/pt.json';
import ptBr from '@/messages/pt-br.json';
import {
  cityRobots,
  faqJsonLd,
  isCityPageIndexed,
  nearbyCities,
  relatedCities,
  showsCityContent,
} from '@/lib/city-content';
import { CITY_CONTENT_KEYS, cityContent, type CityText } from '.';

const KEYS = ['es/madrid', 'es/barcelona'];

const MESSAGES: Record<AppLocale, Pick<typeof en, 'Cruising' | 'CruisingSafety'>> = {
  en,
  es,
  fr,
  de,
  it: it_,
  pt,
  'pt-br': ptBr,
};

/** What the text must not say in each language: Cruising speaks to a person as tu, du and tu. */
const WRONG_REGISTER: Partial<Record<AppLocale, RegExp>> = {
  fr: /(?<![-\w])(vous|votre|vos|[Rr]espectez|[Dd]emandez)\b/,
  de: /\b(Sie|Ihre?[mnrs]?|Ihnen)\b/,
  pt: /\b(você|vocês|os seus contactos|o seu telemóvel|a sua conta|a sua mensagem|a sua resposta|a sua data)\b/,
  // Brazilian Portuguese speaks to a person as você: never the European tu.
  'pt-br': /\b(tu|teu|tua|teus|tuas|tens|estás|podes|queres|contigo|telemóvel|contactos)\b/,
};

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

/** Spaces before a question mark are non-breaking in the messages and plain in the texts. */
function squash(value: string): string {
  return value.replace(/[  ]/g, ' ');
}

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

  for (const locale of routing.locales) {
    it(`use the product's own labels in ${locale}`, () => {
      const m = MESSAGES[locale];
      const madrid = cityContent('ES', 'madrid')?.text[locale];
      const barcelona = cityContent('ES', 'barcelona')?.text[locale];
      if (!madrid || !barcelona) throw new Error('missing');
      const timer = m.CruisingSafety.timer.title;
      const faq = madrid.faq.map((item) => item.a).join(' ');
      expect(madrid.faq[4]?.a, 'timer').toContain(timer);
      expect(madrid.faq[4]?.a, 'section').toContain(m.Cruising.me.sections.safety);
      expect(madrid.faq[4]?.a, 'page').toContain(m.Cruising.me.title);
      expect(faq).toContain(m.Cruising.report.correctionOpen);
      expect(squash(faq)).toContain(squash(m.Cruising.spot.reportTitle));
      expect(madrid.safety[3]?.text).toContain(timer);
      expect(barcelona.safety[0]?.text).toContain(timer);
    });

    it(`speak to the reader in the register of ${locale}`, () => {
      const wrong = WRONG_REGISTER[locale];
      if (!wrong) return;
      for (const key of KEYS) {
        const [country, slug] = key.split('/') as [string, string];
        const text = cityContent(country, slug)?.text[locale];
        if (!text) throw new Error('missing');
        for (const value of strings(text)) expect(value, value).not.toMatch(wrong);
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
        expect(data.inLanguage).toBe(HTML_LANG[locale]);
        expect(data.mainEntity.map((item) => item.name)).toEqual(summaries);
        expect(data.mainEntity.map((item) => item.acceptedAnswer.text)).toEqual(answers);
        expect(html).toContain('<details');
      });
    }
  }
});

describe('filtered views and nearby cities', () => {
  it('keep the filter noindex and drop the long text', () => {
    const city = (indexableCount: number) => ({ indexableCount, items: [{}, {}, {}, {}, {}] });
    const noindex = { robots: { index: false, follow: true } };
    expect(cityRobots('PARK', city(9))).toEqual(noindex);
    expect(cityRobots(['PARK'], city(9))).toEqual(noindex);
    expect(cityRobots(undefined, city(9))).toEqual({});
    expect(cityRobots(undefined, city(2))).toEqual(noindex);
    expect(cityRobots(undefined, city(3))).toEqual({});
    // The structured data follows the same answer as robots: a noindex page carries none.
    for (const [type, count] of [
      ['PARK', 9],
      [undefined, 9],
      [undefined, 2],
      [undefined, 3],
    ] as const) {
      expect(isCityPageIndexed(type, city(count))).toBe(
        Object.keys(cityRobots(type, city(count))).length === 0,
      );
    }
    expect(isCityPageIndexed('PARK', city(9))).toBe(false);
    expect(isCityPageIndexed(undefined, city(2))).toBe(false);
    expect(isCityPageIndexed(undefined, city(3))).toBe(true);
    // The whole city's count decides, not the spots listed: 2 indexable of 5 listed is thin.
    expect(isCityPageIndexed(undefined, city(2))).toBe(false);
    // A missing or odd count falls back to the LIVE spots listed (the old rule).
    expect(isCityPageIndexed(undefined, { items: [{}, {}, {}] })).toBe(true);
    expect(isCityPageIndexed(undefined, { items: [{}, {}] })).toBe(false);
    expect(isCityPageIndexed(undefined, { indexableCount: '9', items: [{}, {}] })).toBe(false);
    expect(isCityPageIndexed(undefined, { indexableCount: Number.NaN, items: [{}, {}, {}] })).toBe(
      true,
    );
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

describe('the generated FAQ of a city without text', () => {
  const FACTS: CityFacts = {
    total: 7,
    reviews: 12,
    types: [
      { type: 'SAUNA', count: 4 },
      { type: 'BAR_CLUB', count: 3 },
    ],
    best: { name: 'Sauna Norte', ratingAvg: 4.46, ratingCount: 9 },
    centers: 2,
  };

  for (const locale of routing.locales) {
    it(`does not repeat the hand-written texts in ${locale}`, () => {
      const messages = MESSAGES[locale];
      const text = createTranslator({ locale, messages, namespace: 'Cruising.places' } as never);
      const types = createTranslator({ locale, messages, namespace: 'Cruising.types' } as never);
      const faq = generatedFaq(FACTS, 'Valencia', {
        text: (key, values) => (text as (k: string, v: object) => string)(key, values),
        type: (type) => (types as (k: string) => string)(type),
        list: (items) => new Intl.ListFormat(locale, { type: 'conjunction' }).format(items),
        rating: formatRating,
      });
      const generated = faq.flatMap((item) => [item.q, item.a]);
      const runs = (values: string[]) => {
        const found = new Set<string>();
        for (const value of values) {
          const words = value
            .toLowerCase()
            .replace(/[^\p{L}\p{N}\s]/gu, '')
            .split(/\s+/);
          for (let i = 0; i + 6 <= words.length; i += 1) found.add(words.slice(i, i + 6).join(' '));
        }
        return found;
      };
      for (const key of KEYS) {
        const [country, slug] = key.split('/') as [string, string];
        const written = cityContent(country, slug)?.text[locale];
        if (!written) throw new Error('missing');
        const own = new Set(strings(written).map(squash));
        for (const value of generated) expect(own.has(squash(value)), value).toBe(false);
        const shared = [...runs(generated.map(squash))].filter((run) =>
          runs(strings(written).map(squash)).has(run),
        );
        expect(shared.length, shared.join(' | ')).toBeLessThanOrEqual(2);
      }
    });
  }
});

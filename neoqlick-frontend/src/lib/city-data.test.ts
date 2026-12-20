import { createTranslator } from 'use-intl';
import { describe, expect, it } from 'vitest';
import { routing, type AppLocale } from '@/i18n/routing';
import de from '@/messages/de.json';
import en from '@/messages/en.json';
import es from '@/messages/es.json';
import fr from '@/messages/fr.json';
import it_ from '@/messages/it.json';
import pt from '@/messages/pt.json';
import ptBr from '@/messages/pt-br.json';
import { ptBrViolations } from './pt-br-style';
import { formatRating } from './cruising';
import {
  centersInCity,
  cityFacts,
  generatedFaq,
  indexedOnly,
  type CityFacts,
  type FaqWords,
} from './city-data';

const MESSAGES = { en, es, fr, de, it: it_, pt, 'pt-br': ptBr } as const;

const spot = (name: string, type: string, ratingAvg = 0, ratingCount = 0) =>
  ({ name, type, ratingAvg, ratingCount }) as Parameters<typeof cityFacts>[0][number];

describe('cityFacts', () => {
  it('counts the spots, the types in the order of the types and the LIVE reviews', () => {
    const facts = cityFacts([
      spot('A', 'BAR_CLUB', 4, 2),
      spot('B', 'SAUNA', 5, 1),
      spot('C', 'SAUNA'),
      spot('D', 'BEACH', 3, 4),
    ]);
    expect(facts.total).toBe(4);
    expect(facts.reviews).toBe(7);
    expect(facts.types).toEqual([
      { type: 'BEACH', count: 1 },
      { type: 'SAUNA', count: 2 },
      { type: 'BAR_CLUB', count: 1 },
    ]);
  });

  it('names the best rated spot, ties by reviews and then by name, and none without a review', () => {
    expect(cityFacts([spot('A', 'SAUNA'), spot('B', 'PARK')]).best).toBeNull();
    const best = cityFacts([
      spot('Zed', 'SAUNA', 4.5, 2),
      spot('Abe', 'PARK', 4.5, 2),
      spot('Few', 'PARK', 4.5, 1),
      spot('Low', 'PARK', 3, 9),
    ]).best;
    expect(best).toEqual({ name: 'Abe', ratingAvg: 4.5, ratingCount: 2 });
  });

  it('carries the testing centres it was given', () => {
    expect(cityFacts([], 3).centers).toBe(3);
    expect(cityFacts([]).centers).toBe(0);
  });
});

describe('cityFacts of a city with more spots than are listed', () => {
  const listed = [spot('A', 'BAR_CLUB', 4, 2), spot('B', 'SAUNA', 5, 1)];

  it('takes the whole-city figures the API gives, whatever the list holds', () => {
    const facts = cityFacts(listed, 0, {
      count: 201,
      reviewCount: 203,
      typeCounts: { SAUNA: 1, BEACH: 200 },
    });
    expect(facts.total).toBe(201);
    expect(facts.reviews).toBe(203);
    expect(facts.types).toEqual([
      { type: 'BEACH', count: 200 },
      { type: 'SAUNA', count: 1 },
    ]);
  });

  it('falls back to the list for an API without them, or with odd values', () => {
    for (const whole of [{}, { count: '9', reviewCount: -1, typeCounts: 'x' }]) {
      const facts = cityFacts(listed, 0, whole);
      expect(facts.total).toBe(2);
      expect(facts.reviews).toBe(3);
      expect(facts.types).toHaveLength(2);
    }
  });
});

describe('centersInCity', () => {
  const centers = [
    { id: '1', name: 'Zeta', countryCode: 'ES', citySlug: 'madrid' },
    { id: '2', name: 'Alfa', countryCode: 'ES', citySlug: 'madrid' },
    { id: '3', name: 'Other city', countryCode: 'ES', citySlug: 'madrid-norte' },
    { id: '4', name: 'Other country', countryCode: 'FR', citySlug: 'madrid' },
  ];

  it('takes the centres whose country and city slug are the city, by name', () => {
    expect(centersInCity(centers, 'ES', 'madrid').map((c) => c.name)).toEqual(['Alfa', 'Zeta']);
    expect(centersInCity(centers, 'es', 'madrid')).toHaveLength(2);
  });

  it('never matches a slug that only contains the city or another country', () => {
    expect(centersInCity(centers, 'ES', 'madrid-norte').map((c) => c.id)).toEqual(['3']);
    expect(centersInCity(centers, 'ES', 'mad')).toEqual([]);
    expect(centersInCity(centers, 'PT', 'madrid')).toEqual([]);
  });
});

describe('indexedOnly', () => {
  it('keeps the cities with 3 or more indexable spots, by the indexable count when there is one', () => {
    const cities = [
      { city: 'A', count: 9, indexableCount: 2 },
      { city: 'B', count: 3, indexableCount: 3 },
      { city: 'C', count: 3 },
      { city: 'D', count: 2 },
    ];
    expect(indexedOnly(cities).map((c) => c.city)).toEqual(['B', 'C']);
  });
});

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

function wordsFor(locale: AppLocale): FaqWords {
  const t = createTranslator({
    locale,
    messages: MESSAGES[locale],
    namespace: 'Cruising.places',
  } as never) as unknown as FaqWords['text'];
  const types = createTranslator({
    locale,
    messages: MESSAGES[locale],
    namespace: 'Cruising.types',
  } as never) as unknown as (key: string) => string;
  return {
    text: t,
    type: (type) => types(type),
    list: (items) => new Intl.ListFormat(locale, { type: 'conjunction' }).format(items),
    rating: formatRating,
  };
}

describe('generatedFaq', () => {
  for (const locale of routing.locales) {
    it(`answers from the numbers, in ${locale}`, () => {
      const faq = generatedFaq(FACTS, 'Valencia', wordsFor(locale));
      expect(faq).toHaveLength(4);
      const text = faq.map((item) => `${item.q} ${item.a}`).join(' ');
      expect(text).toContain('Valencia');
      expect(text).toContain('7');
      expect(text).toContain('12');
      expect(text).toContain('Sauna Norte');
      expect(text).toContain('4.5');
      // Each type with its count, as the data has it.
      expect(text).toMatch(/\(4\)/);
      expect(text).toMatch(/\(3\)/);
      for (const item of faq) {
        expect(item.q.trim()).toBe(item.q);
        expect(item.q.length).toBeGreaterThan(15);
        expect(item.a.length).toBeGreaterThan(25);
        // Plain text: it goes into JSON-LD as it is, with no markup, no placeholder left over.
        expect(`${item.q}${item.a}`).not.toMatch(/[<>{}]/);
        expect(`${item.q}${item.a}`).not.toMatch(/codeqlick/i);
      }
      expect(new Set(faq.map((item) => item.q)).size).toBe(faq.length);
      expect(new Set(faq.map((item) => item.a)).size).toBe(faq.length);
      // Nothing about people: no member, check-in, room, meetup or "here now".
      expect(text).not.toMatch(/check-?in|meetup|here now|chat|room|quedada|sala/i);
      if (locale === 'pt-br') expect(ptBrViolations(text)).toEqual([]);
    });
  }

  it('leaves out a question that has no data behind it', () => {
    const none = generatedFaq(
      { ...FACTS, best: null, centers: 0, reviews: 0 },
      'Valencia',
      wordsFor('en'),
    );
    expect(none).toHaveLength(2);
    expect(none.map((item) => item.a).join(' ')).not.toMatch(/review|testing/i);
    expect(generatedFaq({ ...FACTS, total: 0, types: [] }, 'Valencia', wordsFor('en'))).toEqual([]);
  });

  it('is another text for a city with other data', () => {
    for (const locale of routing.locales) {
      const a = generatedFaq(FACTS, 'Valencia', wordsFor(locale));
      const b = generatedFaq(
        {
          total: 3,
          reviews: 0,
          types: [{ type: 'PARK', count: 3 }],
          best: null,
          centers: 0,
        },
        'Sevilla',
        wordsFor(locale),
      );
      const answers = new Set(a.map((item) => item.a));
      for (const item of b) expect(answers.has(item.a), `${locale}: ${item.a}`).toBe(false);
    }
  });

  it('uses the singular for one spot, one review and one centre', () => {
    const one = generatedFaq(
      {
        total: 1,
        reviews: 1,
        types: [{ type: 'SAUNA', count: 1 }],
        best: { name: 'Solo', ratingAvg: 5, ratingCount: 1 },
        centers: 1,
      },
      'Valencia',
      wordsFor('en'),
    );
    expect(one[0]?.a).toBe(
      'Neoqlick lists 1 cruising spot in Valencia, with 1 review from members.',
    );
    expect(one[1]?.a).toBe('The type listed in Valencia is: Sauna (1).');
    expect(one[2]?.a).toContain('5.0 out of 5 from 1 review');
    expect(one[3]?.a).toMatch(/^1 testing centre is listed in Valencia/);
  });
});

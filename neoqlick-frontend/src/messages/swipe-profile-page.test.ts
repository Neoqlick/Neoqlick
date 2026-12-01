import { describe, expect, it } from 'vitest';
import { swipeLegalDocument } from '@/content/legal/swipe';
import en from './en.json';
import es from './es.json';

const LANGUAGES = { en: en.Swipe, es: es.Swipe } as const;
const OWNER = { name: 'Owner Name', taxId: 'X1234567Z', address: 'Calle 1, Madrid' };

describe("Swipe texts of a person's profile", () => {
  it('has every text in both languages, none empty, and the same ones', () => {
    const keys = Object.keys(en.Swipe.profileView).toSorted();
    expect(keys.length).toBeGreaterThan(20);
    expect(Object.keys(es.Swipe.profileView).toSorted()).toEqual(keys);
    for (const [lang, swipe] of Object.entries(LANGUAGES)) {
      for (const [key, value] of Object.entries(swipe.profileView)) {
        expect(value, `${lang} ${key}`).toBeTruthy();
      }
    }
  });

  it.each(Object.entries(LANGUAGES))('%s: the texts that take values name them', (_, swipe) => {
    expect(swipe.profileView.age).toContain('{age}');
    expect(swipe.profileView.blockLead).toContain('{nickname}');
    expect(swipe.profileView.viewProfileOf).toContain('{nickname}');
  });

  it.each(Object.entries(LANGUAGES))('%s: the block says what it ends', (lang, swipe) => {
    const apps = lang === 'en' ? /Cruising, Swipe or Videochat/ : /Cruising, Swipe y Videochat/;
    expect(swipe.profileView.blockLead).toMatch(apps);
  });

  it.each(Object.entries(LANGUAGES))(
    '%s: the FAQ says what others see, and never the year',
    (lang, swipe) => {
      const question = swipe.landing.faq.find((item) =>
        lang === 'en' ? /What do other people see/.test(item.q) : /Qué ven los demás/.test(item.q),
      );
      expect(question).toBeDefined();
      expect(question!.a).toMatch(lang === 'en' ? /year itself is never shown/ : /año en sí nunca/);
      // What they look for is not shown: it would say whom they like.
      expect(question!.a).toMatch(lang === 'en' ? /look for is never shown/ : /buscas tampoco/);
    },
  );

  it.each(Object.entries(LANGUAGES))(
    '%s: the short privacy note says the age is shown',
    (lang, swipe) => {
      expect(swipe.rules.privacy).toMatch(
        lang === 'en' ? /show your age \(never the year\)/ : /mostrar tu edad \(nunca el año\)/,
      );
    },
  );
});

describe('Swipe legal texts: the new use of the birth year', () => {
  for (const [lang, never, shown] of [
    ['en', /never the year/, /on your card and on your profile/],
    ['es', /nunca el año/, /en tu tarjeta y en tu perfil/],
  ] as const) {
    it(`${lang}: the privacy policy says the age is shown to other members, never the year`, () => {
      const privacy = swipeLegalDocument('swipe-privacy', OWNER, lang).markdown;
      expect(privacy).toMatch(never);
      expect(privacy).toMatch(shown);
    });

    it(`${lang}: the terms say what other members see and that they can block`, () => {
      const terms = swipeLegalDocument('swipe-terms', OWNER, lang).markdown;
      expect(terms).toMatch(
        lang === 'en' ? /your age, gender and country/ : /tu edad, género y país/,
      );
      expect(terms).toMatch(
        lang === 'en'
          ? /never the year you were born or whom you look for/
          : /nunca el año en que naciste ni lo que buscas/,
      );
      expect(terms).toMatch(
        lang === 'en'
          ? /block anyone from their profile/
          : /bloquear a cualquier persona desde su perfil/,
      );
    });
  }
});

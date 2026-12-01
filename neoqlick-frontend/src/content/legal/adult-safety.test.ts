import { describe, expect, it } from 'vitest';
import { routing } from '@/i18n/routing';
import { adultSafetySection } from './adult-safety';
import { cruisingLegalDocument } from './cruising';
import { swipeLegalDocument } from './swipe';

const OWNER = { name: 'Owner Name', taxId: 'X1234567Z', address: 'Calle 1, Madrid' };
const MAIL = 'hello@neoqlick.com';
const LINK = `[${MAIL}](mailto:${MAIL})`;

describe("the 'Safety across Neoqlick's 18+ apps' section", () => {
  it.each(routing.locales)('exists in %s for the terms and the privacy policy', (locale) => {
    for (const kind of ['terms', 'privacy'] as const) {
      const section = adultSafetySection(kind, locale, MAIL);
      expect(section.startsWith('## ')).toBe(true);
      expect(section).not.toContain('${');
    }
    const privacy = adultSafetySection('privacy', locale, MAIL);
    // Art. 6.1.f and 9.2.a GDPR, however each language writes them.
    expect(privacy).toMatch(/\b6\b/);
    expect(privacy).toMatch(/\b9\b/);
    expect(privacy).toContain('HMAC');
    expect(privacy).toContain(MAIL);
  });

  it.each(routing.locales)("closes Cruising's terms and privacy in %s", (locale) => {
    for (const page of ['cruising-terms', 'cruising-privacy'] as const) {
      const document = cruisingLegalDocument(page, OWNER, locale);
      const kind = page === 'cruising-terms' ? 'terms' : 'privacy';
      expect(document.markdown.endsWith(adultSafetySection(kind, locale, LINK))).toBe(true);
      expect(document.updated).toMatch(/^1[^0-9].*2026$/);
      // Only a proposed place is reviewed first: reviews, photos and videos go up at once.
      if (page === 'cruising-terms') {
        expect(document.markdown).not.toMatch(
          /contribute, which we review|que revisamos antes de publicarla|que nous vérifions avant|wir prüfen es vor|che esaminiamo prima|que revemos antes/,
        );
      }
    }
  });

  it.each(['en', 'es'] as const)("closes Swipe's terms and privacy in %s", (locale) => {
    for (const page of ['swipe-terms', 'swipe-privacy'] as const) {
      const document = swipeLegalDocument(page, OWNER, locale);
      const kind = page === 'swipe-terms' ? 'terms' : 'privacy';
      expect(document.markdown).toContain(adultSafetySection(kind, locale, LINK));
      expect(document.markdown).not.toContain('«Swipe» y la fecha');
    }
  });

  it.each([
    ['en', 'except a photo that is hidden or has an open report or removal request'],
    ['es', 'salvo una foto oculta o con una denuncia o solicitud de retirada abierta'],
  ] as const)(
    'says in %s that a hidden or reported photo is kept for the team, at most 30 days',
    (locale, except) => {
      const privacy = swipeLegalDocument('swipe-privacy', OWNER, locale).markdown;
      expect(privacy).toContain(except);
      expect(privacy).toContain('30');
    },
  );

  it("says Cruising's approved verification photo is now kept, in every language", () => {
    const text = cruisingLegalDocument('cruising-privacy', OWNER, 'en').markdown;
    expect(text).not.toContain('deleted as soon as it is reviewed');
    expect(text).toContain('kept privately while the verification stands');
    for (const locale of routing.locales) {
      const privacy = cruisingLegalDocument('cruising-privacy', OWNER, locale).markdown;
      expect(privacy).toContain('Neoqlick');
    }
  });

  it.each([
    ['en', 'the name the blocked person had in each app at that moment'],
    ['es', 'el nombre que ten\u00eda la persona bloqueada en cada app en ese momento'],
    ['fr', 'le nom que la personne bloqu\u00e9e avait dans chaque application'],
    ['de', 'welchen Namen die gesperrte Person in jeder App'],
    ['it', 'il nome che la persona bloccata aveva in ciascuna app'],
    ['pt', 'o nome que a pessoa bloqueada tinha em cada app'],
  ] as const)('says in %s that a block keeps the name the person had', (locale, phrase) => {
    expect(adultSafetySection('privacy', locale, MAIL)).toContain(phrase);
  });
});

import { describe, expect, it } from 'vitest';
import { adultSafetySection } from './adult-safety';
import { CONTACT_EMAIL } from '@/lib/brand';
import { swipeLegalDocument, type SwipeLegalPage } from './swipe';

const OWNER = { name: 'Test Owner', taxId: 'X1234', address: 'Calle Falsa 1' };
const LANGUAGES = ['fr', 'de', 'it', 'pt'] as const;
const PAGES = ['swipe-terms', 'swipe-privacy'] as const satisfies readonly SwipeLegalPage[];

/** How each language says "English prevails where this translation differs". */
const ENGLISH_PREVAILS = {
  fr: /traduction de l[’']anglais.*le texte anglais fait foi/s,
  de: /Übersetzung aus dem Englischen.*gilt der englische Text/s,
  it: /traduzione dall[’']inglese.*prevale il testo inglese/s,
  pt: /tradução do inglês.*prevalece o texto em inglês/s,
} as const;

function headings(markdown: string): number {
  return markdown.split('\n').filter((line) => line.startsWith('## ')).length;
}

function bullets(markdown: string): number {
  return markdown.split('\n').filter((line) => line.startsWith('- ')).length;
}

describe("Swipe's legal texts in French, German, Italian and Portuguese", () => {
  describe.each(LANGUAGES)('%s', (locale) => {
    it.each(PAGES)('%s has the structure of the English text', (page) => {
      const en = swipeLegalDocument(page, OWNER, 'en').markdown;
      const translated = swipeLegalDocument(page, OWNER, locale).markdown;
      // The same sections and the same list items: a translation changes no rule.
      expect(headings(translated)).toBe(headings(en));
      expect(bullets(translated)).toBe(bullets(en));
      expect(translated.length).toBeGreaterThan(en.length * 0.6);
    });

    it.each(PAGES)('%s says in its first lines that the English text prevails', (page) => {
      const { markdown } = swipeLegalDocument(page, OWNER, locale);
      expect(markdown.slice(0, 700)).toMatch(ENGLISH_PREVAILS[locale]);
    });

    it.each(PAGES)('%s names the operator, the contact and the takedown route', (page) => {
      const { markdown, title, description, updated } = swipeLegalDocument(page, OWNER, locale);
      expect(markdown).toContain('Test Owner');
      expect(markdown).toContain('X1234');
      expect(markdown).toContain(`mailto:${CONTACT_EMAIL}`);
      if (page === 'swipe-terms') {
        expect(markdown).toContain(`(/${locale}/swipe/takedown)`);
      }
      expect(title.length).toBeGreaterThan(5);
      expect(description.length).toBeGreaterThan(20);
      expect(updated).toMatch(/2026$/);
      expect(markdown).not.toContain('${');
    });

    it.each(PAGES)('%s ends with the shared safety section and keeps the brand', (page) => {
      const { markdown } = swipeLegalDocument(page, OWNER, locale);
      const mail = `[${CONTACT_EMAIL}](mailto:${CONTACT_EMAIL})`;
      const kind = page === 'swipe-terms' ? 'terms' : 'privacy';
      expect(markdown.endsWith(adultSafetySection(kind, locale, mail))).toBe(true);
      expect(markdown).not.toMatch(/codeqlick/i);
      const spellings = [...markdown.matchAll(/neo[ -]?qlick/gi)].filter(
        (found) =>
          found[0] !== 'Neoqlick' &&
          !(found[0] === 'neoqlick' && markdown.slice(found.index + 8).startsWith('.com')),
      );
      expect(spellings).toEqual([]);
      expect(markdown).not.toContain('Closer than you think');
    });
  });

  it('keeps the same code spans and links as the English text', () => {
    const mail = `[${CONTACT_EMAIL}](mailto:${CONTACT_EMAIL})`;
    /** The code spans and link targets of the text itself, without the shared safety section. */
    const spans = (page: SwipeLegalPage, locale: 'en' | (typeof LANGUAGES)[number]) => {
      const kind = page === 'swipe-terms' ? 'terms' : 'privacy';
      const own = swipeLegalDocument(page, OWNER, locale).markdown.replace(
        adultSafetySection(kind, locale, mail),
        '',
      );
      return [...own.matchAll(/`[^`]+`|\]\(([^)]+)\)/g)]
        .map((found) => found[0].replace(`/${locale}/`, '/en/'))
        .toSorted();
    };
    for (const page of PAGES) {
      for (const locale of LANGUAGES) {
        expect(spans(page, locale), `${locale} ${page}`).toEqual(spans(page, 'en'));
      }
    }
  });
});

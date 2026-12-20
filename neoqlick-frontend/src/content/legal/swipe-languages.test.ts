import { describe, expect, it } from 'vitest';
import { callsAndSafetySections } from './adult-safety';
import { CONTACT_EMAIL } from '@/lib/brand';
import fr from '../../messages/fr.json';
import de from '../../messages/de.json';
import itMessages from '../../messages/it.json';
import pt from '../../messages/pt.json';
import ptBr from '../../messages/pt-br.json';
import { routing } from '@/i18n/routing';
import { swipeLegalDocument, type SwipeLegalPage } from './swipe';

const OWNER = { name: 'Test Owner', taxId: 'X1234', address: 'Calle Falsa 1' };
const LANGUAGES = ['fr', 'de', 'it', 'pt', 'pt-br'] as const;
const CATALOGUES = { fr, de, it: itMessages, pt, 'pt-br': ptBr };
const PAGES = ['swipe-terms', 'swipe-privacy'] as const satisfies readonly SwipeLegalPage[];

/** The sentence each language's Videochat rules end their intro with: English prevails. */
const ENGLISH_PREVAILS = {
  fr: 'Ce texte est une traduction de l’anglais : en cas de différence, le texte anglais fait foi.',
  de: 'Dieser Text ist eine Übersetzung aus dem Englischen: Wo er abweicht, gilt der englische Text.',
  it: 'Questo testo è una traduzione dall’inglese: dove differisce, prevale il testo inglese.',
  pt: 'Este texto é uma tradução do inglês: onde diferir, prevalece o texto em inglês.',
  'pt-br': 'Este texto é uma tradução do inglês: onde houver diferença, vale o texto em inglês.',
} as const;

function headings(markdown: string): number {
  return markdown.split('\n').filter((line) => line.startsWith('## ')).length;
}

function bold(markdown: string): number {
  return (markdown.match(/\*\*/g) ?? []).length;
}

function bullets(markdown: string): number {
  return markdown.split('\n').filter((line) => line.startsWith('- ')).length;
}

it('covers every language that is translated, not written (all but English and Spanish)', () => {
  expect([...LANGUAGES].sort()).toEqual(
    routing.locales.filter((l) => l !== 'en' && l !== 'es').sort(),
  );
});

describe("Swipe's legal texts in the translated languages", () => {
  describe.each(LANGUAGES)('%s', (locale) => {
    it.each(PAGES)('%s has the structure of the English text', (page) => {
      const en = swipeLegalDocument(page, OWNER, 'en').markdown;
      const translated = swipeLegalDocument(page, OWNER, locale).markdown;
      // The same sections and the same list items: a translation changes no rule.
      expect(headings(translated)).toBe(headings(en));
      expect(bullets(translated)).toBe(bullets(en));
      expect(bold(translated)).toBe(bold(en));
      expect(translated.length).toBeGreaterThan(en.length * 0.6);
    });

    it.each(PAGES)('%s starts with the line that the English text prevails', (page) => {
      const { markdown } = swipeLegalDocument(page, OWNER, locale);
      expect(markdown.startsWith(`${ENGLISH_PREVAILS[locale]}\n\n## `)).toBe(true);
    });

    it("says it too at the end of Swipe's rules and the same as Videochat's", () => {
      const messages = CATALOGUES[locale];
      expect(messages.Videochat.rules.intro.endsWith(ENGLISH_PREVAILS[locale])).toBe(true);
      expect(messages.Swipe.rules.lead.endsWith(` ${ENGLISH_PREVAILS[locale]}`)).toBe(true);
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
      expect(markdown.endsWith(callsAndSafetySections(kind, locale, mail))).toBe(true);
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
        callsAndSafetySections(kind, locale, mail),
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

import { describe, expect, it } from 'vitest';
import de from './de.json';
import en from './en.json';
import es from './es.json';
import fr from './fr.json';
import itMessages from './it.json';
import pt from './pt.json';
import ptBr from './pt-br.json';
import { DESCRIPTION_MAX, TITLE_MAX } from '@/lib/seo-text';
import { VIDEOCHAT_PAGES, VIDEOCHAT_PAGE_PATH } from '@/lib/videochat-pages';
import { ptBrViolations } from '@/lib/pt-br-style';

/*
 * The text of the Videochat's supporting pages, in the seven languages: complete, long enough,
 * different from page to page, short enough in the search result, SFW, and naming no other service.
 */
type Page = {
  crumb: string;
  metaTitle: string;
  metaDescription: string;
  title: string;
  lead: string;
  linkTitle: string;
  linkBody: string;
  sections: { title: string; body: string }[];
  faq: { q: string; a: string }[];
};
type Pages = Record<(typeof VIDEOCHAT_PAGES)[number], Page> & Record<string, unknown>;

const CATALOGUES: Record<string, Pages> = {
  en: en.Videochat.pages as unknown as Pages,
  es: es.Videochat.pages as unknown as Pages,
  fr: fr.Videochat.pages as unknown as Pages,
  de: de.Videochat.pages as unknown as Pages,
  it: itMessages.Videochat.pages as unknown as Pages,
  pt: pt.Videochat.pages as unknown as Pages,
  'pt-br': ptBr.Videochat.pages as unknown as Pages,
};
const LOCALES = Object.keys(CATALOGUES);

/** Every string of a tree. */
function strings(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.flatMap(strings);
  if (value && typeof value === 'object') return Object.values(value).flatMap(strings);
  return [];
}

/** The words a visitor reads in the body: the lead, the sections and the FAQ. */
function content(page: Page): string {
  return [
    page.lead,
    ...page.sections.flatMap((s) => [s.title, s.body]),
    ...page.faq.flatMap((f) => [f.q, f.a]),
  ].join(' ');
}
const words = (text: string) => text.split(/\s+/).filter(Boolean);

/** The brands this site never names: the two the owner banned, in any case and inside any word. */
export const BANNED = /omegle|chatroulette|chat ?roulette|o\s?m\s?e\s?g\s?l\s?e/i;
export const bannedIn = (texts: string[]) => texts.filter((text) => BANNED.test(text));

describe('the detector of other services’ names', () => {
  it.each([
    'Omegle',
    'OMEGLE',
    'omegle',
    'Like omegle but safer',
    'Chatroulette',
    'CHATROULETTE',
    'ChatRoulette',
    'chat roulette',
    'omegleclone',
    'O M E G L E',
  ])('flags %j', (text) => {
    expect(bannedIn([text])).toEqual([text]);
  });

  it('lets the text of the pages’ own words through', () => {
    expect(bannedIn(['Random video chat with strangers', 'Videochat gay aleatorio'])).toEqual([]);
  });
});

/** The phrase for sexual orientation in each language: the gay page says it is never asked. */
const ORIENTATION =
  /sexual orientation|orientaci[oó]n sexual|orientation sexuelle|sexuelle Orientierung|orientamento sessuale|orienta[çc][ãa]o sexual/gi;

describe.each(LOCALES)('the supporting pages in %s', (locale) => {
  const pages = CATALOGUES[locale]!;

  it.each(VIDEOCHAT_PAGES)('has the whole of the %s page', (key) => {
    const page = pages[key];
    for (const text of [
      page.crumb,
      page.metaTitle,
      page.metaDescription,
      page.title,
      page.lead,
      page.linkTitle,
      page.linkBody,
    ]) {
      expect(text.trim().length).toBeGreaterThan(0);
    }
    expect(page.sections).toHaveLength(5);
    expect(page.faq).toHaveLength(4);
    for (const section of page.sections) {
      expect(section.title.trim()).not.toBe('');
      expect(section.body.trim()).not.toBe('');
    }
    for (const { q, a } of page.faq) {
      expect(q.trim()).not.toBe('');
      expect(a.trim()).not.toBe('');
    }
  });

  it.each(VIDEOCHAT_PAGES)('has at least 400 words of its own on the %s page', (key) => {
    expect(words(content(pages[key])).length).toBeGreaterThanOrEqual(400);
  });

  it.each(VIDEOCHAT_PAGES)('has a title and a description that fit a search result: %s', (key) => {
    const page = pages[key];
    expect(page.metaTitle.length).toBeLessThanOrEqual(TITLE_MAX);
    expect(page.metaTitle).toMatch(/18/);
    expect(page.metaDescription.length).toBeLessThanOrEqual(DESCRIPTION_MAX);
    expect(page.metaDescription.length).toBeGreaterThan(60);
  });

  it('shares no run of six words between two pages (more than two would be copied text)', () => {
    const runs = (page: Page) => {
      const found = new Set<string>();
      const list = words(
        content(page)
          .toLowerCase()
          .replace(/[.,;:!?¿¡“”«»"()]/g, ''),
      );
      for (let i = 0; i + 6 <= list.length; i += 1) found.add(list.slice(i, i + 6).join(' '));
      return found;
    };
    const [a, b, c] = VIDEOCHAT_PAGES.map((key) => runs(pages[key]));
    for (const [x, y, name] of [
      [a!, b!, 'random/safe'],
      [a!, c!, 'random/gay'],
      [b!, c!, 'safe/gay'],
    ] as const) {
      const shared = [...x].filter((run) => y.has(run));
      expect(shared.length, `${name}: ${shared.join(' | ')}`).toBeLessThanOrEqual(2);
    }
  });

  it('names no other service, in any letter case', () => {
    expect(bannedIn(strings(pages))).toEqual([]);
  });

  it('stays SFW: no nudity and no explicit wording', () => {
    const explicit =
      /\bsex(?:o|e|y|ual(?:ly)?)?\b(?! ?orientation)|porn|\bnud|naked|nackt|desnud|\bxxx\b|explicit|explícit|esplicit|erotic|erótic/i;
    // "sexual orientation" is the one place the word belongs to the topic: the pages say it is not asked.
    const text = strings(pages).join('\n').replace(ORIENTATION, '');
    expect(text.match(explicit)?.[0] ?? null).toBeNull();
  });

  it('writes Neoqlick and Videochat as their names and never the old name', () => {
    const text = strings(pages).join('\n');
    expect(text).not.toMatch(/codeqlick/i);
    expect(text).not.toMatch(/neoQlick|NEOQLICK/);
  });
});

describe('the pages’ addresses name no other service', () => {
  it('has English slugs of the page’s own words', () => {
    expect(bannedIn(Object.values(VIDEOCHAT_PAGE_PATH))).toEqual([]);
    expect(VIDEOCHAT_PAGE_PATH).toEqual({
      random: '/random-video-chat',
      safe: '/safe-video-chat',
      gay: '/gay-video-chat',
    });
  });
});

describe('the Brazilian text of the pages', () => {
  it('has no form that only European Portuguese uses', () => {
    const flagged = strings(CATALOGUES['pt-br']).flatMap((text) =>
      ptBrViolations(text).map((rule) => `${rule} in "${text.slice(0, 80)}"`),
    );
    expect(flagged).toEqual([]);
  });

  it('is not the European text', () => {
    for (const key of VIDEOCHAT_PAGES) {
      expect(CATALOGUES['pt-br']![key].lead).not.toBe(CATALOGUES.pt![key].lead);
    }
  });
});

describe('what the landing says about the video', () => {
  it.each(LOCALES)(
    'does not say browser to browser in %s: the video goes through the relay',
    (locale) => {
      const catalogue = {
        en,
        es,
        fr,
        de,
        it: itMessages,
        pt,
        'pt-br': ptBr,
      }[locale as 'en']!.Videochat.landing;
      const text = `${catalogue.safety1} ${catalogue.faq[4]!.a}`;
      expect(text).not.toMatch(
        /browser to browser|navegador a navegador|d’un navigateur à l’autre|von Browser zu Browser|da browser a browser|navegador para navegador|de um navegador para o outro|your browser to the other|tu navegador al de la otra|ton navigateur à celui|deinem Browser zu dem|tuo browser a quello|teu navegador para o da outra|seu navegador para o da outra/i,
      );
    },
  );
});

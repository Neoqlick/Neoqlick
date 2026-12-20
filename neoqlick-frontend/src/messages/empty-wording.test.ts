import { describe, expect, it } from 'vitest';
import de from './de.json';
import en from './en.json';
import es from './es.json';
import fr from './fr.json';
import it_ from './it.json';
import pt from './pt.json';

/*
 * The wording of an empty state is friendly and calm: no exclamation mark, in any language, and a
 * title for every empty list of the signed-in screens in the six languages (the admin has two).
 */

const LANGUAGES = { en, es, fr, de, it: it_, pt } as Record<string, unknown>;

type Tree = { [key: string]: Tree | string };

function leaves(tree: Tree, prefix = ''): [string, string][] {
  return Object.entries(tree).flatMap(([key, value]) =>
    typeof value === 'string' ? [[`${prefix}${key}`, value]] : leaves(value, `${prefix}${key}.`),
  );
}

const EMPTY_KEY =
  /(^|\.)(empty|emptyTitle|emptyBody|emptyHint|emptyAction|noneTitle|none|nothingHere|noCitiesTitle|noMatchTitle|noMatchBody|noResults)(\.|$)/;

/** The titles added for the empty lists, with the languages that must have them. */
const TITLES: [key: string, languages: string[]][] = [
  ['Swipe.flash.mine.emptyTitle', ['en', 'es', 'fr', 'de', 'it', 'pt']],
  ['Swipe.archive.emptyTitle', ['en', 'es', 'fr', 'de', 'it', 'pt']],
  ['Swipe.highlights.noneTitle', ['en', 'es', 'fr', 'de', 'it', 'pt']],
  ['Swipe.now.emptyTitle', ['en', 'es', 'fr', 'de', 'it', 'pt']],
  ['Swipe.now.noCitiesTitle', ['en', 'es', 'fr', 'de', 'it', 'pt']],
  ['Swipe.matches.emptyTitle', ['en', 'es', 'fr', 'de', 'it', 'pt']],
  ['Cruising.search.emptyHint', ['en', 'es', 'fr', 'de', 'it', 'pt']],
  ['Admin.nothingHere', ['en', 'es']],
];

function at(tree: unknown, path: string): unknown {
  return path.split('.').reduce<unknown>((node, key) => (node as Tree | undefined)?.[key], tree);
}

describe('the wording of empty states', () => {
  for (const [language, tree] of Object.entries(LANGUAGES)) {
    it(`${language}: no exclamation mark in an empty state`, () => {
      const loud = leaves(tree as Tree)
        .filter(([key]) => EMPTY_KEY.test(key))
        .filter(([, value]) => /[!¡]/.test(value))
        .map(([key]) => key);
      expect(loud).toEqual([]);
    });
  }

  it.each(TITLES)('%s is written, not empty', (key, languages) => {
    for (const language of languages) {
      const value = at(LANGUAGES[language], key);
      expect(typeof value, `${language} ${key}`).toBe('string');
      expect((value as string).trim().length, `${language} ${key}`).toBeGreaterThan(2);
    }
  });
});

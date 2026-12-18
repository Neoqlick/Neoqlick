import { parse, TYPE } from '@formatjs/icu-messageformat-parser';
import { describe, expect, it } from 'vitest';
import de from './de.json';
import en from './en.json';
import es from './es.json';
import fr from './fr.json';
import it_ from './it.json';
import pt from './pt.json';

type Tree = { [key: string]: string | Tree };

/** The account host speaks all six languages, so the inbox does too. */
const LANGUAGES = { en, es, fr, de, it: it_, pt } as const;

const leaves = (node: string | Tree, prefix = ''): [string, string][] =>
  typeof node === 'string'
    ? [[prefix, node]]
    : Object.entries(node).flatMap(([key, value]) =>
        leaves(value, prefix ? `${prefix}.${key}` : key),
      );

function needs(message: string): string[] {
  const found = new Set<string>();
  const walk = (elements: ReturnType<typeof parse>) => {
    for (const element of elements) {
      if ('value' in element && element.type !== TYPE.literal) {
        found.add(`${element.type}:${String(element.value)}`);
      }
      if ('children' in element) walk(element.children);
      if ('options' in element) {
        for (const option of Object.values(element.options)) walk(option.value);
      }
    }
  };
  walk(parse(message));
  return [...found].toSorted();
}

const pieces = (messages: typeof en): [string, string][] => [
  ...leaves(messages.AccountSite.inbox as Tree, 'AccountSite.inbox'),
  ['AccountSite.nav.inbox', messages.AccountSite.nav.inbox],
  ['AccountSite.overview.inbox', messages.AccountSite.overview.inbox],
  ['Swipe.matches.allMessages', messages.Swipe.matches.allMessages],
  ['Cruising.messages.allMessages', messages.Cruising.messages.allMessages],
];

describe('the inbox texts, in the six languages of the account host', () => {
  const english = pieces(en);

  it.each(Object.entries(LANGUAGES))(
    '%s has every key, none empty, as ICU with the values of English',
    (code, messages) => {
      const own = new Map(pieces(messages as typeof en));
      expect([...own.keys()], code).toEqual(english.map(([key]) => key));
      for (const [key, message] of english) {
        const text = own.get(key)!;
        expect(text.trim(), `${code} ${key}`).not.toBe('');
        expect(needs(text), `${code} ${key}`).toEqual(needs(message));
      }
    },
  );

  it('never writes a text to show in the list: the inbox has no preview key', () => {
    expect(Object.keys(en.AccountSite.inbox)).not.toContain('preview');
  });
});

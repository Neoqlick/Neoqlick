import { parse, TYPE } from '@formatjs/icu-messageformat-parser';
import { describe, expect, it } from 'vitest';
import de from './de.json';
import en from './en.json';
import es from './es.json';
import fr from './fr.json';
import it_ from './it.json';
import pt from './pt.json';

type Tree = { [key: string]: string | Tree };

/** The account host and Cruising speak all six languages (Swipe's page uses English and Spanish). */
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
    }
  };
  walk(parse(message));
  return [...found].toSorted();
}

describe('the linked profiles texts, in the six languages of the account host', () => {
  const english = leaves(en.LinkedProfiles as Tree, 'LinkedProfiles');

  it.each(Object.entries(LANGUAGES))(
    '%s has every key, none empty, as ICU with the values of English',
    (code, messages) => {
      const own = new Map(leaves(messages.LinkedProfiles as Tree, 'LinkedProfiles'));
      expect([...own.keys()], code).toEqual(english.map(([key]) => key));
      for (const [key, message] of english) {
        const text = own.get(key)!;
        expect(text.trim(), `${code} ${key}`).not.toBe('');
        expect(needs(text), `${code} ${key}`).toEqual(needs(message));
      }
    },
  );

  it('names no app but Cruising and Swipe', () => {
    const all = english.map(([, message]) => message).join('\n');
    expect(all).not.toMatch(/videochat/i);
  });
});

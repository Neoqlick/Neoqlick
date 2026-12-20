import { parse, TYPE } from '@formatjs/icu-messageformat-parser';
import { describe, expect, it } from 'vitest';
import de from '../messages/de.json';
import en from '../messages/en.json';
import es from '../messages/es.json';
import fr from '../messages/fr.json';
import itMessages from '../messages/it.json';
import pt from '../messages/pt.json';
import ptBr from '../messages/pt-br.json';
import { routing } from './routing';
import { TRANSLATED_NAMESPACES, withFallback, type Messages } from './messages';

const EN = en as unknown as Messages;

const TRANSLATIONS = { fr, de, it: itMessages, pt, 'pt-br': ptBr } as unknown as Record<
  string,
  Messages
>;

it('checks every translated language of the routing', () => {
  expect(Object.keys(TRANSLATIONS).sort()).toEqual(
    routing.locales.filter((l) => l !== 'en' && l !== 'es').sort(),
  );
});

/** The part of a catalogue a namespace path (`Cruising`, `Videochat.push`) names. */
function at(messages: Messages, path: string): Messages | string | undefined {
  let node: Messages | string | undefined = messages;
  for (const key of path.split('.')) node = typeof node === 'object' ? node[key] : undefined;
  return node;
}

/** Every leaf key of a subtree, dotted. */
function keys(node: Messages | string | undefined, prefix = ''): string[] {
  if (typeof node !== 'object') return [prefix];
  return Object.entries(node).flatMap(([key, value]) =>
    keys(value, prefix ? `${prefix}.${key}` : key),
  );
}

function leaves(node: Messages | string | undefined, prefix = ''): [string, string][] {
  if (node === undefined) return [];
  if (typeof node === 'string') return [[prefix, node]];
  return Object.entries(node).flatMap(([key, value]) =>
    leaves(value, prefix ? `${prefix}.${key}` : key),
  );
}

/** The arguments and tags of an ICU message, to compare a translation with its source. */
function argumentsOf(message: string): string[] {
  const found = new Set<string>();
  const walk = (elements: ReturnType<typeof parse>) => {
    for (const element of elements) {
      if (element.type === TYPE.pound) found.add('pound');
      if ('value' in element && element.type !== TYPE.literal) {
        found.add(`${element.type}:${String(element.value)}`);
      }
      if ('options' in element) {
        const selector = 'value' in element ? String(element.value) : '';
        found.add(`options:${selector}:${Object.keys(element.options).toSorted().join(',')}`);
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

describe('the four languages', () => {
  it.each(Object.keys(TRANSLATIONS))(
    '%s has exactly the keys of en.json it translates',
    (locale) => {
      const messages = TRANSLATIONS[locale]!;
      for (const path of TRANSLATED_NAMESPACES) {
        expect(keys(at(messages, path)), `${locale} ${path}`).toEqual(keys(at(EN, path)));
      }
      // Nothing else: the rest falls back to English.
      const translated = new Set(TRANSLATED_NAMESPACES.map((path) => path.split('.')[0]));
      expect(Object.keys(messages).filter((key) => !translated.has(key))).toEqual([]);
    },
  );

  it.each(Object.keys(TRANSLATIONS))(
    '%s parses as ICU, with the placeholders and tags of English',
    (locale) => {
      for (const path of TRANSLATED_NAMESPACES) {
        const source = new Map(leaves(at(EN, path), path));
        for (const [key, message] of leaves(at(TRANSLATIONS[locale]!, path), path)) {
          expect(() => parse(message), `${locale} ${key}`).not.toThrow();
          expect(argumentsOf(message), `${locale} ${key}`).toEqual(argumentsOf(source.get(key)!));
          expect(message.trim(), `${locale} ${key}`).not.toBe('');
        }
      }
    },
  );

  it.each(Object.keys(TRANSLATIONS))(
    '%s has no Codeqlick and spells Neoqlick as the brand does',
    (locale) => {
      for (const path of TRANSLATED_NAMESPACES) {
        for (const [key, message] of leaves(at(TRANSLATIONS[locale]!, path), path)) {
          expect(message, `${locale} ${key}`).not.toMatch(/codeqlick/i);
          // Only "Neoqlick", or lowercase in a host or an email address (neoqlick.com).
          const spellings = [...message.matchAll(/neo[ -]?qlick/gi)].filter(
            (found) =>
              found[0] !== 'Neoqlick' &&
              !(found[0] === 'neoqlick' && message.slice(found.index + 8).startsWith('.com')),
          );
          expect(spellings, `${locale} ${key}`).toEqual([]);
        }
      }
    },
  );

  it('keeps English and Spanish complete', () => {
    expect(keys(es as unknown as Messages)).toEqual(keys(EN));
  });

  it('fills what a language lacks from English, deep', () => {
    const merged = withFallback(TRANSLATIONS.fr!, EN);
    expect(keys(merged)).toEqual(keys(EN));
    expect(at(merged, 'Cruising.me.title')).toBe(at(TRANSLATIONS.fr!, 'Cruising.me.title'));
    expect(at(merged, 'Videochat.push.title')).toBe(at(TRANSLATIONS.fr!, 'Videochat.push.title'));
    expect(at(merged, 'Videochat.room.next')).toBe(at(TRANSLATIONS.fr!, 'Videochat.room.next'));
    expect(at(merged, 'Swipe.deck.skip')).toBe(at(TRANSLATIONS.fr!, 'Swipe.deck.skip'));
    expect(at(merged, 'SwipeTabs.now')).toBe(at(TRANSLATIONS.fr!, 'SwipeTabs.now'));
    // Not translated: the admin panel's texts are English.
    expect(at(merged, 'Admin')).toEqual(at(EN, 'Admin'));
    expect(withFallback({ a: { b: 'B' } }, { a: { b: 'b', c: 'c' }, d: 'd' })).toEqual({
      a: { b: 'B', c: 'c' },
      d: 'd',
    });
  });

  it('keeps a list a list: the language’s own replaces the English one whole', () => {
    const merged = withFallback(
      { rules: { sections: [{ title: 'Un' }, { title: 'Deux' }] } } as unknown as Messages,
      {
        rules: { sections: [{ title: 'One' }, { title: 'Two' }, { title: 'Three' }] },
      } as unknown as Messages,
    );
    expect(Array.isArray((merged.rules as Messages).sections)).toBe(true);
    expect((merged.rules as Messages).sections).toEqual([{ title: 'Un' }, { title: 'Deux' }]);
    // A list the language lacks is English's own, still a list.
    const lacking = withFallback({ rules: {} }, {
      rules: { sections: ['One'] },
    } as unknown as Messages);
    expect((lacking.rules as Messages).sections).toEqual(['One']);
  });

  it('keeps every list of English a list in each language', () => {
    const lists = (node: unknown, path = ''): string[] =>
      Array.isArray(node)
        ? [path]
        : typeof node === 'object' && node !== null
          ? Object.entries(node).flatMap(([key, value]) =>
              lists(value, path ? `${path}.${key}` : key),
            )
          : [];
    const paths = lists(EN);
    expect(paths.length).toBeGreaterThan(0);
    for (const [name, translation] of Object.entries(TRANSLATIONS)) {
      const merged = withFallback(translation, EN) as unknown as Record<string, unknown>;
      for (const path of paths) {
        let node: unknown = merged;
        for (const key of path.split('.')) node = (node as Record<string, unknown>)?.[key];
        expect(Array.isArray(node), `${name} ${path}`).toBe(true);
      }
    }
  });
});

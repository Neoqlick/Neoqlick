import { parse, TYPE } from '@formatjs/icu-messageformat-parser';
import { describe, expect, it } from 'vitest';
import { FLASH_FILTERS } from '@/lib/flash-composer/filters';
import de from './de.json';
import en from './en.json';
import es from './es.json';
import fr from './fr.json';
import it_ from './it.json';
import pt from './pt.json';

type Tree = { [key: string]: string | Tree };
const ALL = { en, es, fr, de, it: it_, pt } as unknown as Record<string, Tree & { Swipe: Tree }>;

function leaves(node: string | Tree, prefix = ''): [string, string][] {
  if (typeof node === 'string') return [[prefix, node]];
  return Object.entries(node).flatMap(([key, value]) =>
    leaves(value, prefix ? `${prefix}.${key}` : key),
  );
}
const placeholders = (message: string) =>
  JSON.stringify(
    parse(message)
      .filter((element) => element.type !== TYPE.literal)
      .map((element) => ('value' in element ? String(element.value) : ''))
      .filter(Boolean)
      .toSorted(),
  );

const COMPOSER_ERRORS = [
  'rulesChanged',
  'cropTooSmall',
  'flashBusy',
  'uploadFailed',
  'sessionEnded',
  'overlayInvalid',
  'filterInvalid',
  'stickersInvalid',
  'textsInvalid',
  'altTextInvalid',
  'contactSharing',
] as const;

describe('the Flash composer’s words in the six languages', () => {
  const english = leaves(en.FlashComposer as unknown as Tree, 'FlashComposer');

  it.each(Object.keys(ALL))(
    '%s has the keys of English, none empty, with its placeholders',
    (code) => {
      const mine = new Map(leaves(ALL[code]!.FlashComposer as Tree, 'FlashComposer'));
      expect([...mine.keys()].toSorted()).toEqual(english.map(([key]) => key).toSorted());
      for (const [key, source] of english) {
        const text = mine.get(key)!;
        expect(text.trim(), `${code} ${key}`).not.toBe('');
        expect(() => parse(text), `${code} ${key}`).not.toThrow();
        expect(placeholders(text), `${code} ${key}`).toBe(placeholders(source));
      }
    },
  );

  it.each(Object.keys(ALL))('%s names every filter of the API', (code) => {
    const names = (ALL[code]!.FlashComposer as Tree).filters as Tree;
    for (const filter of FLASH_FILTERS)
      expect(names[filter], `${code} ${filter}`).toBeTypeOf('string');
  });

  it.each(Object.keys(ALL))('%s has the text of each new refusal and of My Flashes', (code) => {
    const flash = (ALL[code]!.Swipe as Tree).flash as Tree;
    for (const key of COMPOSER_ERRORS)
      expect((flash.errors as Tree)[key], `${code} errors.${key}`).toBeTypeOf('string');
    expect(((ALL[code]!.Swipe as Tree).me as Tree).myFlashesLink, code).toBeTypeOf('string');
    expect((flash.mine as Tree).newLink, code).toBeTypeOf('string');
  });

  it.each(Object.keys(ALL))('%s says the crop minimum the server asks for', (code) => {
    const flash = (ALL[code]!.Swipe as Tree).flash as Tree;
    expect((flash.errors as Tree).cropTooSmall).toMatch(/306/);
    expect((flash.errors as Tree).cropTooSmall).toMatch(/544/);
  });

  it.each(Object.keys(ALL))('%s keeps no key of the old form that was removed', (code) => {
    const form = (((ALL[code]!.Swipe as Tree).flash as Tree).form as Tree) ?? {};
    for (const gone of ['pick', 'choosePhoto', 'changePhoto', 'pickHint', 'submit', 'sending'])
      expect(form[gone], `${code} form.${gone}`).toBeUndefined();
  });
});

import { parse, TYPE } from '@formatjs/icu-messageformat-parser';
import { describe, expect, it } from 'vitest';
import { routing } from '@/i18n/routing';
import de from './de.json';
import en from './en.json';
import es from './es.json';
import fr from './fr.json';
import it_ from './it.json';
import pt from './pt.json';
import ptBr from './pt-br.json';

const CATALOGUES = { en, es, fr, de, it: it_, pt, 'pt-br': ptBr };
const texts = (locale: keyof typeof CATALOGUES): Record<string, string> =>
  CATALOGUES[locale].Swipe.me.hiddenWords;

function placeholders(message: string): string[] {
  return parse(message)
    .filter((element) => element.type === TYPE.argument)
    .map((element) => ('value' in element ? String(element.value) : ''))
    .toSorted();
}

describe('the hidden words of Swipe’s settings, in every language of the site', () => {
  it('covers every language the site has', () => {
    expect(Object.keys(CATALOGUES).toSorted()).toEqual([...routing.locales].toSorted());
  });

  it.each(Object.keys(CATALOGUES) as (keyof typeof CATALOGUES)[])(
    '%s has every key of English, none empty and none left in English',
    (locale) => {
      const english = texts('en');
      expect(Object.keys(texts(locale)).toSorted()).toEqual(Object.keys(english).toSorted());
      for (const [key, value] of Object.entries(texts(locale))) {
        expect(value.trim(), `${locale} ${key}`).not.toBe('');
        if (locale !== 'en') expect(value, `${locale} ${key}`).not.toBe(english[key]);
        expect(placeholders(value), `${locale} ${key}`).toEqual(placeholders(english[key]!));
        expect(value).not.toMatch(/codeqlick/i);
      }
    },
  );

  it('names the word in the cross, in the “added” and in the “removed” lines', () => {
    for (const locale of Object.keys(CATALOGUES) as (keyof typeof CATALOGUES)[]) {
      for (const key of ['remove', 'added', 'removed']) {
        expect(texts(locale)[key], `${locale} ${key}`).toContain('{word}');
      }
    }
  });

  it('says the words the specification names, in English and in Spanish', () => {
    expect(texts('en')).toMatchObject({
      title: 'Hidden words',
      add: 'Add',
      more: 'Show more',
      note: 'In your Lives, a comment with one of these words is shown only to the person who wrote it.',
    });
    expect(texts('es')).toMatchObject({
      title: 'Palabras ocultas',
      add: 'Añadir',
      more: 'Ver más',
    });
  });
});

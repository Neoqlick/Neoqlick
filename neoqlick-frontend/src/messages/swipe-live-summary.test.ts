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
type Locale = keyof typeof CATALOGUES;
const summary = (locale: Locale): Record<string, string> => CATALOGUES[locale].Swipe.live.summary;
const PLURALS = ['people', 'hearts', 'comments', 'matches'];

describe('the summary of a Live that ended, in every language of the site', () => {
  it('covers every language the site has', () => {
    expect(Object.keys(CATALOGUES).toSorted()).toEqual([...routing.locales].toSorted());
  });

  it.each(Object.keys(CATALOGUES) as Locale[])('%s has every line, none empty', (locale) => {
    expect(Object.keys(summary(locale)).toSorted()).toEqual(Object.keys(summary('en')).toSorted());
    for (const [key, value] of Object.entries(summary(locale))) {
      expect(value.trim(), `${locale} ${key}`).not.toBe('');
      expect(value).not.toMatch(/codeqlick/i);
    }
  });

  it.each(Object.keys(CATALOGUES) as Locale[])(
    '%s says the counted lines in the singular and the plural',
    (locale) => {
      for (const key of PLURALS) {
        const [element] = parse(summary(locale)[key]!);
        expect(element?.type, `${locale} ${key}`).toBe(TYPE.plural);
        if (element?.type === TYPE.plural) {
          expect(Object.keys(element.options), `${locale} ${key}`).toEqual(
            expect.arrayContaining(['one', 'other']),
          );
        }
      }
    },
  );
});

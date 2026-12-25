import { describe, expect, it } from 'vitest';
import de from './de.json';
import en from './en.json';
import es from './es.json';
import fr from './fr.json';
import it_ from './it.json';
import pt from './pt.json';
import ptBr from './pt-br.json';
import { LOOKS } from '@/lib/live-looks';

const CATALOGUES = { en, es, fr, de, it: it_, pt, 'pt-br': ptBr };

describe('looks in a Live, in every language of the site', () => {
  it.each(Object.keys(CATALOGUES) as (keyof typeof CATALOGUES)[])(
    '%s has the word, and the Flash’s name for every look',
    (locale) => {
      const catalogue = CATALOGUES[locale];
      expect(catalogue.Swipe.live.looks.title.trim()).not.toBe('');
      expect(Object.keys(catalogue.Swipe.live.looks).toSorted()).toEqual(['names', 'title']);
      // The names are the Flash's own words, said again here so a Live's page needs not its messages.
      expect(catalogue.Swipe.live.looks.names).toEqual(catalogue.FlashComposer.filters);
      for (const look of LOOKS) {
        expect(catalogue.Swipe.live.looks.names[look].trim(), `${locale} ${look}`).not.toBe('');
      }
      expect(catalogue.Swipe.live.looks.title).not.toMatch(/codeqlick/i);
    },
  );

  it('is the Flash’s own word for the group in every language but English', () => {
    for (const [locale, catalogue] of Object.entries(CATALOGUES)) {
      if (locale === 'en') continue;
      expect(catalogue.Swipe.live.looks.title, locale).toBe(catalogue.FlashComposer.editor.filters);
    }
  });
});

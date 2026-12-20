import { describe, expect, it } from 'vitest';
import de from './de.json';
import en from './en.json';
import es from './es.json';
import fr from './fr.json';
import it_ from './it.json';
import pt from './pt.json';

/*
 * The map's two selects share one row at 390 px, each about 170 px wide: what a select shows when
 * closed must fit ("4 estrellas o más" was cut off in Portuguese and German). The label stays the
 * accessible name, so only the options are short.
 */
const LANGUAGES = { de, en, es, fr, it: it_, pt } as const;
const LONGEST = 15;

describe('the map rating filter, in the six languages', () => {
  for (const [language, messages] of Object.entries(LANGUAGES)) {
    it(`${language}: "any" and "n stars" are short enough for half a phone row`, () => {
      const map = messages.Cruising.map;
      expect(map.anyRating.length).toBeLessThanOrEqual(LONGEST);
      const other = /other \{(.*)\}\}$/.exec(map.ratingAtLeast)?.[1] ?? '';
      const atLeast = other.replace('{rating}', '4');
      expect(map.ratingAtLeast).toMatch(/select, 5 \{5 /);
      expect(atLeast).not.toContain('{');
      expect(atLeast.length).toBeLessThanOrEqual(LONGEST);
    });
  }
});

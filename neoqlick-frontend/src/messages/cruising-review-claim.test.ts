import { describe, expect, it } from 'vitest';
import de from './de.json';
import en from './en.json';
import es from './es.json';
import fr from './fr.json';
import itMessages from './it.json';
import pt from './pt.json';

/**
 * The team's own imports skip the review queue (architecture, Seeding), so Cruising must not say
 * that every place is reviewed: the team reviews every PROPOSAL. These are the old formulations,
 * per language; a sentence about a member's own proposal is fine and not matched.
 */
const CLAIMS: Record<string, RegExp> = {
  en: /every (spot|place)\b[^.]{0,40}\b(checked|reviewed)|(checks?|reviews?) every (spot|place)\b/i,
  es: /cada lugar\b[^.]{0,40}\brevis|revisamos cada lugar|revisa cada lugar/i,
  fr: /chaque lieu\b[^.]{0,40}\bvérifi|vérifions? chaque lieu|vérifie chaque lieu/i,
  de: /jeder Ort\b[^.]{0,40}\bgeprüft|prüft?\w* jeden Ort/i,
  it: /ogni luogo\b[^.]{0,40}\b(verificato|controllato)|controll\w+ ogni luogo/i,
  pt: /(cada local|todos os locais)\b[^.]{0,40}\b(verificado|revistos?)|rev(emos|ê) cada local/i,
};

const CATALOGUES = { en, es, fr, de, it: itMessages, pt } as Record<
  string,
  { Cruising: Record<string, unknown> }
>;

type Landing = Record<string, string>;

describe('Cruising does not claim that every place is reviewed', () => {
  for (const [locale, claim] of Object.entries(CLAIMS)) {
    it(`${locale}: public texts only promise to review proposals`, () => {
      const cruising = CATALOGUES[locale]!.Cruising;
      const landing = cruising.landing as Landing;
      const map = cruising.map as Landing;
      const created = cruising.new as Landing;
      const texts = [
        cruising.metaDescription as string,
        ...Object.values(landing),
        map.proposeNote!,
        created.lead!,
      ];
      for (const text of texts) expect(text).not.toMatch(claim);
    });
  }
});

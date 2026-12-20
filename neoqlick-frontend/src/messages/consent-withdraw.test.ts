import { describe, expect, it } from 'vitest';
import de from './de.json';
import en from './en.json';
import es from './es.json';
import fr from './fr.json';
import it_ from './it.json';
import pt from './pt.json';

const LANGUAGES = { en, es, fr, de, it: it_, pt } as const;

describe('the consent to special category data in the three gates', () => {
  for (const [code, messages] of Object.entries(LANGUAGES)) {
    for (const app of ['Swipe', 'Cruising', 'Videochat'] as const) {
      it(`says in ${code} how to withdraw it, apart from the legal reference (${app})`, () => {
        const { consentHint, consentWithdraw } = messages[app].onboarding as {
          consentHint: string;
          consentWithdraw: string;
        };
        expect(consentWithdraw.length).toBeGreaterThan(20);
        expect(consentHint).toMatch(/9/);
        expect(consentHint).not.toContain(consentWithdraw);
      });
    }
  }
});

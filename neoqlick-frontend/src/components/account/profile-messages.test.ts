import { describe, expect, it } from 'vitest';
import de from '@/messages/de.json';
import en from '@/messages/en.json';
import es from '@/messages/es.json';
import fr from '@/messages/fr.json';
import it_ from '@/messages/it.json';
import pt from '@/messages/pt.json';

const six = { en, es, fr, de, it: it_, pt };
const KEYS = [
  'sharedLead',
  'publicTitle',
  'publicLead',
  'privateTitle',
  'privateLead',
  'profilesTitle',
  'profilesLead',
  'profilesNone',
  'edit',
  'see',
  'otherTitle',
  'otherLead',
  'nowActive',
] as const;

// "in any app’s settings", in each language.
const ANY_APP =
  /any app|cualquier app|n’importe quelle appli|jeder App|qualsiasi app|qualquer app/i;

describe('the account’s profile texts', () => {
  it('are written in the six languages, none empty and none copied from English', () => {
    for (const [locale, messages] of Object.entries(six)) {
      const profile: Record<string, unknown> = messages.AccountSite.profile;
      for (const key of KEYS) {
        expect(profile[key], `${locale}.${key}`).toBeTruthy();
        if (locale !== 'en')
          expect(profile[key], `${locale}.${key}`).not.toBe(en.AccountSite.profile[key]);
      }
      expect(profile.edit, locale).toContain('{app}');
    }
  });

  it('say the shared fields are changed in the account, not “in any app”', () => {
    for (const [locale, messages] of Object.entries(six)) {
      expect(messages.AccountSite.profile.sharedLead, locale).not.toMatch(ANY_APP);
    }
  });

  it('say what to do when Now is on: stop it in Swipe first', () => {
    for (const [locale, messages] of Object.entries(six)) {
      const text = messages.AccountSite.profile.nowActive;
      expect(text, locale).toContain('Now');
      expect(text, locale).toContain('Swipe');
    }
  });
});

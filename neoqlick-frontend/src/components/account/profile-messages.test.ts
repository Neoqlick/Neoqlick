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
      // The text names the tab as Swipe's own catalogue does, in each language.
      expect(text, locale).toContain(messages.SwipeTabs.now);
      expect(text, locale).toContain('Swipe');
    }
  });

  it('promise nothing the apps do not do: the year is never shown, the age only where it is', () => {
    const always =
      /see your age, never|ven tu edad, nunca|voient ton âge, jamais|sehen dein alter, nie|vedono la tua età, mai|veem a tua idade, nunca/i;
    const onlyName =
      /only your username|solo (se muestra|se ve) tu nombre|que (votre|ton) nom d|nur dein benutzername|solo il tuo nome utente|só o teu nome/i;
    for (const [locale, messages] of Object.entries(six)) {
      expect(messages.AccountSite.profile.birthYear, locale).not.toMatch(always);
      expect(messages.AccountSite.profile.lead, locale).not.toMatch(onlyName);
    }
  });
});

// The note under the account's Language setting: emails stay English and Spanish, in each language.
const EMAIL_NOTE = {
  en: 'Some emails are only written in English or Spanish; in another language they come in English.',
  es: 'Algunos correos solo se escriben en inglés o en español; en otro idioma te llegan en inglés.',
  fr: 'Certains e-mails ne sont rédigés qu’en anglais ou en espagnol ; dans une autre langue, ils te parviennent en anglais.',
  de: 'Einige E-Mails gibt es nur auf Englisch oder Spanisch; in einer anderen Sprache bekommst du sie auf Englisch.',
  it: 'Alcune email sono scritte solo in inglese o in spagnolo; in un’altra lingua le ricevi in inglese.',
  pt: 'Alguns emails só são escritos em inglês ou em espanhol; noutro idioma chegam-te em inglês.',
} as const;

describe('the account’s Language setting', () => {
  it.each(Object.keys(six) as (keyof typeof six)[])('says in %s that emails stay in two', (l) => {
    expect(six[l].AccountSite.profile.languageEmails).toBe(EMAIL_NOTE[l]);
    // The title is no longer "of our emails": the setting is the account's language.
    expect(six[l].AccountSite.profile.languageTitle).toBe(six[l].AccountSite.profile.languageLabel);
  });
});

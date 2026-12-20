import { describe, expect, it } from 'vitest';
import { routing, type AppLocale } from '@/i18n/routing';
import { callsAndSafetySections } from './adult-safety';
import { cruisingLegalDocument } from './cruising';
import { neoqlickLegalDocument } from './neoqlick';
import { swipeLegalDocument } from './swipe';

const OWNER = { name: 'Owner Name', taxId: 'X1234567Z', address: 'Calle 1, Madrid' };
const MAIL = 'hello@neoqlick.com';

/**
 * The sentences the notification centre's promises are made of, as written in each language:
 * what the centre keeps (with who, where one person caused it), the 30 days, the push text that
 * names nothing and the device that may still show the site. A reworded text must be reworded here
 * on purpose.
 */
const SENTENCES: Record<
  AppLocale,
  { keeps: string; days: string; who: string; push: string; device: string }
> = {
  en: {
    keeps: 'the notification centre keeps',
    days: '**for 30 days, read or not, and then deletes it**',
    who: 'and, where one person caused it, who,',
    push: 'never names the app, a person or the content: it only says that you have something new.',
    device: '**Your device may still show which site or installed app sent it.**',
  },
  es: {
    keeps: 'el centro de notificaciones guarda',
    days: '**durante 30 días, leída o no, y luego la borra**',
    who: 'y, cuando la causó una persona, quién,',
    push: 'nunca nombra la app, a una persona ni el contenido: solo dice que tienes algo nuevo.',
    device: '**Tu dispositivo puede mostrar igualmente qué sitio o app instalada la envió.**',
  },
  fr: {
    keeps: 'conserve, pour chacune',
    days: '**pendant 30 jours, lue ou non, puis la supprime**',
    who: 'et, lorsqu’une personne en est à l’origine, de qui il s’agit,',
    push: 'ne nomme jamais l’app, une personne ni le contenu',
    device: 'peut tout de même afficher quel site ou quelle app installée l’a envoyée.**',
  },
  de: {
    keeps: 'Das Benachrichtigungscenter speichert',
    days: '**30 Tage lang, gelesen oder nicht, und löscht sie dann**',
    who: 'und, wenn eine Person sie ausgelöst hat, wer,',
    push: 'nennt nie die App, eine Person oder den Inhalt',
    device:
      '**Dein Gerät kann trotzdem anzeigen, welche Website oder installierte App sie gesendet hat.**',
  },
  it: {
    keeps: 'il centro notifiche conserva',
    days: '**per 30 giorni, letta o no, e poi la elimina**',
    who: 'e, quando l’ha causata una persona, chi,',
    push: 'non nomina mai l’app, una persona o il contenuto',
    device:
      '**Il tuo dispositivo può comunque mostrare quale sito o app installata l’ha inviata.**',
  },
  pt: {
    keeps: 'o centro de notificações guarda',
    days: '**durante 30 dias, lida ou não, e depois apaga-a**',
    who: 'e, quando foi causada por uma pessoa, quem,',
    push: 'nunca nomeia a app, uma pessoa nem o conteúdo',
    device:
      '**O teu dispositivo pode mostrar na mesma qual o site ou a app instalada que a enviou.**',
  },
  'pt-br': {
    keeps: 'o centro de notificações guarda',
    days: '**durante 30 dias, lida ou não, e depois a apaga**',
    who: 'e, quando foi causada por uma pessoa, quem,',
    push: 'nunca nomeia a app, uma pessoa nem o conteúdo',
    device:
      '**O seu dispositivo pode mostrar na mesma qual o site ou a app instalada que a enviou.**',
  },
};

/** The languages Swipe's policy is served in: all six (the four translations and the two written). */
const SWIPE_LOCALES = routing.locales;

function expectPromise(markdown: string, locale: AppLocale) {
  const t = SENTENCES[locale];
  const flat = markdown.replace(/\s+/g, ' ');
  // The first words open a sentence in the account policy and follow a colon elsewhere.
  expect(flat.toLowerCase(), locale).toContain(t.keeps.toLowerCase());
  for (const part of [t.days, t.who, t.push, t.device]) {
    expect(flat, `${locale}: ${part}`).toContain(part);
  }
  expect(markdown).not.toContain('${');
  expect(markdown).not.toMatch(/codeqlick/i);
}

describe('the notification centre in the privacy policies', () => {
  it.each(routing.locales)("is in Cruising's policy in %s", (locale) => {
    expectPromise(cruisingLegalDocument('cruising-privacy', OWNER, locale).markdown, locale);
  });

  it.each(routing.locales)("is in the account's policy in %s", (locale) => {
    expectPromise(neoqlickLegalDocument('privacy', OWNER, locale).markdown, locale);
  });

  it.each(SWIPE_LOCALES)("is in Swipe's policy in %s", (locale) => {
    expectPromise(swipeLegalDocument('swipe-privacy', OWNER, locale).markdown, locale);
  });

  it('speaks to the reader as the rest of the French account policy does (vous)', () => {
    const markdown = neoqlickLegalDocument('privacy', OWNER, 'fr').markdown;
    const section = markdown.slice(markdown.indexOf('## Notifications push'));
    const text = section.slice(0, section.indexOf('## Cookies'));
    expect(text).toMatch(/\bvous\b/);
    expect(text).not.toMatch(/\b(tu|ton|ta|tes|te)\b/i);
  });

  it.each(routing.locales)(
    'says in %s that a block removes the pending notifications',
    (locale) => {
      const privacy = callsAndSafetySections('privacy', locale, MAIL);
      const blocks = privacy
        .split('\n')
        .find((line) => /^- \*\*(Blocks|Bloqueos|Blocages|Sperren|Blocchi|Bloqueios)/.test(line));
      expect(blocks).toMatch(/notific|Benachrichtigung/i);
      expect(callsAndSafetySections('terms', locale, MAIL)).not.toMatch(
        /notific|Benachrichtigung/i,
      );
    },
  );
});

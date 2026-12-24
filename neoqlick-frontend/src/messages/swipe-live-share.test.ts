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

/** Every text of sharing a Live in a chat: the card, the sheet and the preview of the chat list. */
const groups = (locale: Locale): Record<string, Record<string, string>> => ({
  card: CATALOGUES[locale].Swipe.chat.liveCard,
  sheet: CATALOGUES[locale].Swipe.live.share,
  preview: { sharedLive: CATALOGUES[locale].Swipe.matches.sharedLive },
});

const placeholders = (message: string) =>
  parse(message)
    .filter((element) => element.type === TYPE.argument)
    .map((element) => ('value' in element ? String(element.value) : ''))
    .toSorted();

describe('sharing a Live in a chat, in every language of the site', () => {
  it('covers every language the site has', () => {
    expect(Object.keys(CATALOGUES).toSorted()).toEqual([...routing.locales].toSorted());
  });

  it.each(Object.keys(CATALOGUES) as Locale[])(
    '%s has every key of English, none empty, and the same placeholders',
    (locale) => {
      const english = groups('en');
      for (const [group, texts] of Object.entries(groups(locale))) {
        expect(Object.keys(texts).toSorted(), `${locale} ${group}`).toEqual(
          Object.keys(english[group]!).toSorted(),
        );
        for (const [key, value] of Object.entries(texts)) {
          expect(value.trim(), `${locale} ${group}.${key}`).not.toBe('');
          expect(placeholders(value), `${locale} ${group}.${key}`).toEqual(
            placeholders(english[group]![key]!),
          );
          expect(value).not.toMatch(/codeqlick/i);
        }
      }
    },
  );

  it.each((Object.keys(CATALOGUES) as Locale[]).filter((locale) => locale !== 'en'))(
    '%s has the texts that are words in its own language',
    (locale) => {
      const english = groups('en');
      for (const group of ['sheet', 'preview'])
        for (const [key, value] of Object.entries(groups(locale)[group]!)) {
          // Short words may be the same in two languages ("LIVE" is one); a sentence is not.
          if (value.length > 12)
            expect(value, `${locale} ${group}.${key}`).not.toBe(english[group]![key]);
        }
    },
  );

  it('has the Spanish texts the owner reads', () => {
    expect(es.Swipe.matches.sharedLive).toBe('Directo compartido');
    expect(es.Swipe.live.share.more).toBe('Más');
    expect(es.Swipe.live.share.share).toBe('Compartir');
    expect(es.Swipe.live.share.send).toBe('Enviar');
    expect(es.Swipe.live.share.sent).toBe('Enviado');
    expect(es.Swipe.chat.liveCard.ended).toBe('Directo terminado');
  });
});

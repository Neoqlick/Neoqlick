import { parse, TYPE } from '@formatjs/icu-messageformat-parser';
import { describe, expect, it } from 'vitest';
import de from './de.json';
import en from './en.json';
import es from './es.json';
import fr from './fr.json';
import it_ from './it.json';
import pt from './pt.json';
import ptBr from './pt-br.json';

const CATALOGUES = { en, es, fr, de, it: it_, pt, 'pt-br': ptBr };
type Locale = keyof typeof CATALOGUES;

const placeholders = (message: string) =>
  parse(message)
    .filter((element) => element.type !== TYPE.literal && element.type !== TYPE.pound)
    .map((element) => ('value' in element ? String(element.value) : ''))
    .toSorted();

describe('scheduled Lives, in every language of the site', () => {
  it.each(Object.keys(CATALOGUES) as Locale[])(
    '%s has every key of English, none empty, the same placeholders, and no other product',
    (locale) => {
      const english: Record<string, string> = en.Swipe.live.schedule;
      const texts: Record<string, string> = CATALOGUES[locale].Swipe.live.schedule;
      expect(Object.keys(texts).toSorted()).toEqual(Object.keys(english).toSorted());
      for (const [key, value] of Object.entries(texts)) {
        expect(value.trim(), `${locale} ${key}`).not.toBe('');
        expect(placeholders(value), `${locale} ${key}`).toEqual(placeholders(english[key]!));
        expect(value).not.toMatch(/codeqlick/i);
        if (locale !== 'en' && value.length > 24) {
          expect(value, `${locale} ${key}`).not.toBe(english[key]);
        }
      }
    },
  );

  it('names the host and the time in the "Remind me" toggle, and has the Spanish words the owner reads', () => {
    for (const locale of Object.keys(CATALOGUES) as Locale[]) {
      const texts = CATALOGUES[locale].Swipe.live.schedule;
      expect(placeholders(texts.remindNamed), locale).toEqual(['name', 'time']);
    }
    const live = es.Swipe.live.schedule;
    expect(live.title).toBe('Programar un directo');
    expect(live.remindMe).toBe('Avisarme');
    expect(live.reminderOn).toBe('Aviso activado');
    expect(live.comingUp).toBe('Próximamente');
  });

  it('has the team’s texts in English and Spanish', () => {
    for (const catalogue of [en, es]) {
      for (const key of ['scheduled', 'reminders', 'onAir', 'startsAt', 'removeSchedule']) {
        expect((catalogue.AdminSwipe.lives as Record<string, string>)[key], key).toBeTruthy();
      }
      expect(catalogue.AdminSwipe.confirm.removeSchedule).toBeTruthy();
    }
    expect(placeholders(en.AdminSwipe.lives.reminders)).toEqual(['count']);
    expect(placeholders(es.AdminSwipe.lives.reminders)).toEqual(['count']);
  });
});

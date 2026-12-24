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

/** Every text of questions and moderators in a Live's room. */
const groups = (locale: Locale): Record<string, Record<string, string>> => {
  const live = CATALOGUES[locale].Swipe.live;
  return {
    ask: live.ask,
    questions: live.questions,
    notes: live.notes,
    moderator: live.moderator,
    single: {
      questionShown: live.questionShown,
      reportCommentGone: live.viewer.reportCommentGone,
    },
  };
};

const placeholders = (message: string) =>
  parse(message)
    .filter((element) => element.type !== TYPE.literal && element.type !== TYPE.pound)
    .map((element) => ('value' in element ? String(element.value) : ''))
    .toSorted();

describe('questions and moderators in a Live’s room, in every language of the site', () => {
  it.each(Object.keys(CATALOGUES) as Locale[])(
    '%s has every key of English, none empty, the same placeholders, and no other product',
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
          // Short words that are the same in two languages ("Moderator") are fine; a sentence is not.
          if (locale !== 'en' && value.length > 24 && key !== 'dotQuestions') {
            expect(value, `${locale} ${group}.${key}`).not.toBe(english[group]![key]);
          }
        }
      }
    },
  );

  it('has the Spanish texts the owner reads', () => {
    const live = es.Swipe.live;
    expect(live.ask.title).toBe('Hacer una pregunta');
    expect(live.notes.questionSent).toBe('Pregunta enviada');
    expect(live.notes.moderatorOn).toBe('Ahora eres moderador');
    expect(live.notes.moderatorOff).toBe('Ya no eres moderador');
    expect(live.moderator.make).toBe('Hacer moderador');
    expect(live.moderator.unmake).toBe('Quitar moderador');
    expect(live.questions.show).toBe('Mostrar');
    expect(live.questions.done).toBe('Hecho');
    expect(live.questions.title).toBe('Preguntas');
  });

  it('says "N questions" and "N requests to join" in the plural in every language', () => {
    for (const locale of Object.keys(CATALOGUES) as Locale[]) {
      for (const key of ['dotAsks', 'dotQuestions'] as const) {
        const [element] = parse(CATALOGUES[locale].Swipe.live.questions[key]);
        expect(element?.type, `${locale} ${key}`).toBe(TYPE.plural);
      }
    }
  });
});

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

/*
 * The recording of Lives in every language of the site: every word is there, the three sentences
 * by the start button say three different things, and the words that said nothing is recorded are
 * nowhere any more.
 */
const CATALOGUES = { en, es, fr, de, it: it_, pt, 'pt-br': ptBr };
type Locale = keyof typeof CATALOGUES;
const LOCALES = Object.keys(CATALOGUES) as Locale[];
const live = (locale: Locale) => CATALOGUES[locale].Swipe.live;
const page = (locale: Locale): Record<string, string> => CATALOGUES[locale].Swipe.recordings;

/** What the Lives list and its screens said when nothing was recorded, per language. */
const OLD_WORDS: Record<Locale, string[]> = {
  en: ['Nothing is recorded.', 'Live only: video and audio are never recorded or stored.'],
  es: ['Nunca se graba nada.', 'Solo en directo: ni el vídeo ni el audio se graban ni se guardan.'],
  fr: [
    'Rien n’est enregistré.',
    'En direct uniquement : la vidéo et le son ne sont jamais enregistrés ni conservés.',
  ],
  de: [
    'Nichts wird aufgezeichnet.',
    'Nur live: Video und Ton werden nie aufgezeichnet oder gespeichert.',
  ],
  it: [
    'Non viene registrato nulla.',
    'Solo in diretta: video e audio non vengono mai registrati né conservati.',
  ],
  pt: ['Nada é gravado.', 'Só em direto: o vídeo e o áudio nunca são gravados nem guardados.'],
  'pt-br': ['Nada é gravado.', 'Só ao vivo: o vídeo e o áudio nunca são gravados nem armazenados.'],
};

const RECORDING_KEYS = ['link', 'notNow', 'turnOff', 'turnOn'];
const PAGE_KEYS = [
  'back',
  'daysLeft',
  'delete',
  'deleteBody',
  'deleteCancel',
  'deleteConfirm',
  'deleteError',
  'deleteQuestion',
  'deleting',
  'download',
  'empty',
  'lead',
  'loadError',
  'more',
  'open',
  'playerLabel',
  'preparing',
  'title',
  'untitled',
];

describe('the recording of Lives, in every language of the site', () => {
  it('covers every language the site has', () => {
    expect(LOCALES.toSorted()).toEqual([...routing.locales].toSorted());
  });

  it.each(LOCALES)('%s has every word, none empty', (locale) => {
    const l = live(locale);
    expect(Object.keys(l.recording).toSorted()).toEqual(RECORDING_KEYS);
    expect(Object.keys(page(locale)).toSorted()).toEqual(PAGE_KEYS);
    const words = [
      ...Object.values(l.recording),
      ...Object.values(page(locale)),
      l.recordedWord,
      l.notes.recorded,
      l.guest.recordedNote,
      l.viewer.reload,
      l.studio.declaration,
      l.studio.declarationOff,
      l.studio.declarationCannot,
      l.lead,
    ];
    for (const word of words) {
      expect(word.trim()).not.toBe('');
      expect(word).not.toMatch(/codeqlick/i);
    }
  });

  it.each(LOCALES)('%s says three different things by the start button', (locale) => {
    const { declaration, declarationOff, declarationCannot } = live(locale).studio;
    expect(new Set([declaration, declarationOff, declarationCannot]).size).toBe(3);
    // The recorded one says for how long; the other two say that nothing is kept, and not the days.
    expect(declaration).toContain('30');
    expect(declarationOff).not.toContain('30');
    expect(declarationCannot).not.toContain('30');
    // The first and the last sentence are the same in the three.
    const [head] = declaration.split('. ');
    expect(declarationOff.startsWith(head!)).toBe(true);
    expect(declarationCannot.startsWith(head!)).toBe(true);
    expect(declarationOff.endsWith(declaration.split('. ').at(-1)!)).toBe(true);
    expect(declarationCannot.endsWith(declaration.split('. ').at(-1)!)).toBe(true);
  });

  it.each(LOCALES)('%s counts the days left as a plural with its number', (locale) => {
    const [argument] = parse(page(locale).daysLeft!);
    expect(argument?.type).toBe(TYPE.plural);
    expect(page(locale).daysLeft).toContain('#');
  });

  it.each(LOCALES)('%s still says the recording is the host’s own and private', (locale) => {
    // The line the viewers read, and the one a guest reads, name what is recorded and what is not.
    expect(live(locale).notes.recorded).not.toBe(live(locale).guest.recordedNote);
    expect(live(locale).recordedWord.length).toBeLessThan(20);
  });

  it.each(LOCALES)('%s has none of the words that said that nothing is recorded', (locale) => {
    const l = live(locale) as Record<string, unknown>;
    expect(l).not.toHaveProperty('noRecordingHint');
    const everything = JSON.stringify(CATALOGUES[locale]);
    for (const old of OLD_WORDS[locale]) expect(everything, old).not.toContain(old);
    // And its Lives list says they are recorded unless the host turns it off.
    expect(live(locale).lead).not.toBe(OLD_WORDS[locale][0]);
    expect(live(locale).lead).not.toContain(OLD_WORDS[locale][0]);
  });

  it('keeps the old sentence out of every language, whichever catalogue it was in', () => {
    const all = JSON.stringify(Object.values(CATALOGUES));
    for (const words of Object.values(OLD_WORDS)) {
      for (const old of words) expect(all, old).not.toContain(old);
    }
  });

  it('keeps the host’s archive in the team’s languages: English and Spanish', () => {
    for (const catalogue of [en, es]) {
      const admin = catalogue.AdminSwipe;
      expect(admin.tabs.recordings.trim()).not.toBe('');
      expect(admin.stats.heldRecordings.trim()).not.toBe('');
      expect(admin.confirm.releaseRecording.trim()).not.toBe('');
      expect(admin.confirm.deleteRecording.trim()).not.toBe('');
      expect(Object.keys(admin.recordings).toSorted()).toEqual(
        ['deleted', 'delete', 'empty', 'ended', 'heldSince', 'lead', 'open', 'release'].toSorted(),
      );
    }
  });
});

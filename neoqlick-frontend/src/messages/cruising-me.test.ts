import { parse, TYPE } from '@formatjs/icu-messageformat-parser';
import { describe, expect, it } from 'vitest';
import { ME_SECTIONS, PROFILE_GAPS } from '@/lib/cruising-profile';
import de from './de.json';
import en from './en.json';
import es from './es.json';
import fr from './fr.json';
import italian from './it.json';
import pt from './pt.json';

type Tree = { [key: string]: string | Tree };

const LANGUAGES = { en, es, fr, de, it: italian, pt } as const;

function leaves(node: string | Tree, prefix = ''): [string, string][] {
  if (typeof node === 'string') return [[prefix, node]];
  return Object.entries(node).flatMap(([key, value]) =>
    leaves(value, prefix ? `${prefix}.${key}` : key),
  );
}

/** The values a message asks for (`{count}`…) and its tags (`<link>`). */
function needs(message: string): string[] {
  const found = new Set<string>();
  const walk = (elements: ReturnType<typeof parse>) => {
    for (const element of elements) {
      if ('value' in element && element.type !== TYPE.literal) {
        found.add(`${element.type}:${String(element.value)}`);
      }
      if ('children' in element) walk(element.children);
      if ('options' in element) {
        for (const option of Object.values(element.options)) walk(option.value);
      }
    }
  };
  walk(parse(message));
  return [...found].toSorted();
}

describe('Cruising’s “My profile” texts, in the six languages', () => {
  const english = leaves(en.Cruising.me as Tree);

  it('has the same keys in all six, none empty, each asking for the same values', () => {
    for (const [language, catalogue] of Object.entries(LANGUAGES)) {
      const mine = new Map(leaves(catalogue.Cruising.me as Tree));
      expect([...mine.keys()], language).toEqual(english.map(([key]) => key));
      for (const [key, value] of english) {
        expect(mine.get(key)!.trim(), `${language} ${key}`).not.toBe('');
        expect(needs(mine.get(key)!), `${language} ${key}`).toEqual(needs(value));
      }
    }
  });

  it('has a name and a lead for each section, and words for each gap', () => {
    for (const [language, { Cruising }] of Object.entries(LANGUAGES)) {
      for (const section of ME_SECTIONS) {
        expect(Cruising.me.sections[section], `${language} ${section}`).toBeTruthy();
        expect(Cruising.me.sectionLeads[section], `${language} ${section}`).toBeTruthy();
      }
      expect(Object.keys(Cruising.me.gaps).toSorted(), language).toEqual(
        Object.keys(PROFILE_GAPS).toSorted(),
      );
    }
  });

  it('has the state texts of the sections’ list, with a state for each verification status', () => {
    for (const [language, { Cruising }] of Object.entries(LANGUAGES)) {
      const { states } = Cruising.me;
      for (const key of [
        'profileEmpty',
        'profileNoName',
        'bio',
        'lookingFor',
        'media',
        'emailOn',
        'emailOff',
        'timerOn',
        'timerOff',
        'blockedUnknown',
        'blockedNone',
        'blocked',
      ]) {
        expect(Object.keys(states), `${language} ${key}`).toContain(key);
      }
      expect(Object.keys(states.verification).toSorted(), language).toEqual([
        'APPROVED',
        'NONE',
        'PENDING',
        'REJECTED',
      ]);
    }
  });

  it('offers the badge as optional, with a link, and the account’s facts with their link', () => {
    for (const [language, { Cruising }] of Object.entries(LANGUAGES)) {
      expect(needs(Cruising.me.badgeOffer), language).toContain(`${TYPE.tag}:link`);
      expect(Cruising.me.badgeTitle, language).toMatch(/\(.+\)/);
      expect(Cruising.me.shared.link, language).toBeTruthy();
    }
  });

  it('has no text left for the country field, the old completeness or the old overview button', () => {
    for (const [language, { Cruising }] of Object.entries(LANGUAGES)) {
      for (const key of [
        'country',
        'countryNone',
        'countryShared',
        'countryInvalid',
        'yourName',
        'viewProfile',
      ]) {
        expect(Cruising.me, `${language} ${key}`).not.toHaveProperty(key);
      }
      expect(Cruising.me.gaps, language).not.toHaveProperty('verification');
    }
  });

  it('has a lead and a state for a member with no name yet, apart from "nothing added"', () => {
    for (const [language, { Cruising }] of Object.entries(LANGUAGES)) {
      expect(Cruising.me.sectionLeads.profileNoName, language).not.toBe(
        Cruising.me.sectionLeads.profile,
      );
      expect(Cruising.me.states.profileNoName, language).not.toBe(Cruising.me.states.profileEmpty);
    }
  });

  it('writes the rejected photo as a photo, in the languages that gender it', () => {
    for (const [language, pattern] of [
      ['es', /^Foto no aprobada: /],
      ['fr', /^Photo non approuvée : /],
      ['it', /^Foto non approvata: /],
      ['pt', /^Foto não aprovada: /],
    ] as const) {
      const { Cruising } = LANGUAGES[language];
      expect(Cruising.me.states.verification.REJECTED, language).toMatch(pattern);
    }
  });

  it('says "from your account" in French, and starts the German lead with a noun', () => {
    expect(fr.Cruising.me.shared.title).toBe('De ton compte');
    expect(de.Cruising.me.shared.lead).toMatch(/^Diese Angaben sind /);
  });

  it('has no tour text left for a country field or a form step', () => {
    for (const [language, { Cruising }] of Object.entries(LANGUAGES)) {
      for (const key of ['countryHint', 'saveAndContinue']) {
        expect(Cruising.tour, `${language} ${key}`).not.toHaveProperty(key);
      }
      expect(Cruising.tour.nicknameLink, language).toBeTruthy();
    }
  });
});

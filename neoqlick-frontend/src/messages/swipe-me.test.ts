import { parse, TYPE } from '@formatjs/icu-messageformat-parser';
import { describe, expect, it } from 'vitest';
import { SWIPE_ME_SECTIONS } from '@/lib/swipe-me';
import en from './en.json';
import es from './es.json';

type Tree = { [key: string]: string | Tree };

const LANGUAGES = { en: en.Swipe.me, es: es.Swipe.me } as const;

function leaves(node: string | Tree, prefix = ''): [string, string][] {
  if (typeof node === 'string') return [[prefix, node]];
  return Object.entries(node).flatMap(([key, value]) =>
    leaves(value, prefix ? `${prefix}.${key}` : key),
  );
}

/** The values a message asks for (`{count}`, `{max}`…) and its tags (`<link>`). */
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

describe('Swipe’s “My profile” texts, English and Spanish', () => {
  const english = leaves(en.Swipe.me as Tree);

  it('has the same keys in both languages, none empty', () => {
    const spanish = leaves(es.Swipe.me as Tree);
    expect(spanish.map(([key]) => key)).toEqual(english.map(([key]) => key));
    expect(english.length).toBeGreaterThan(100);
    for (const [language, tree] of Object.entries(LANGUAGES)) {
      for (const [key, value] of leaves(tree as Tree)) {
        expect(value.trim(), `${language} ${key}`).not.toBe('');
      }
    }
  });

  it('asks each text for the same values in both languages', () => {
    const spanish = new Map(leaves(es.Swipe.me as Tree));
    for (const [key, value] of english) {
      expect(needs(spanish.get(key)!), key).toEqual(needs(value));
    }
  });

  it('has a title and a lead for each section of the profile, and a state text for each', () => {
    for (const tree of Object.values(LANGUAGES)) {
      for (const section of SWIPE_ME_SECTIONS) {
        expect(tree.sections[section].title).toBeTruthy();
        expect(tree.sections[section].lead).toBeTruthy();
      }
      for (const key of [
        'bio',
        'interests',
        'profileEmpty',
        'everyone',
        'ages',
        'blurOn',
        'blurOff',
        'emailOn',
        'emailOff',
        'blockedNone',
        'blocked',
        'blockedUnknown',
      ]) {
        expect(Object.keys(tree.states), key).toContain(key);
      }
      for (const status of ['NONE', 'PENDING', 'APPROVED', 'REJECTED']) {
        expect(Object.keys(tree.states.verification)).toContain(status);
      }
    }
  });

  it('says what NOW_ACTIVE means in plain words, in the person’s language', () => {
    expect(en.Swipe.me.save.nowActive).toMatch(/Now is on/);
    expect(en.Swipe.me.save.nowActive).not.toMatch(/NOW_ACTIVE|409|error code/i);
    expect(es.Swipe.me.save.nowActive).toMatch(/Tienes Ahora activado/);
    expect(es.Swipe.me.save.nowActive).not.toMatch(/NOW_ACTIVE|409/);
  });

  it('says to try again in a few minutes when the API cannot save', () => {
    expect(en.Swipe.me.save.tryLater).toMatch(/few minutes/);
    expect(es.Swipe.me.save.tryLater).toMatch(/unos minutos/);
  });

  it('has the menu entry “My profile” and no entry for the old page', () => {
    expect(en.Swipe.nav.me).toBe('My profile');
    expect(es.Swipe.nav.me).toBe('Mi perfil');
    expect(en.Swipe.nav).not.toHaveProperty('photos');
    expect(es.Swipe.nav).not.toHaveProperty('photos');
  });

  it('points the matches’ empty text to My profile, not to the old page', () => {
    expect(en.Swipe.matches.leadNoPhotos).toContain('My profile');
    expect(es.Swipe.matches.leadNoPhotos).toContain('Mi perfil');
  });
});

describe('the sentences the old pages said and the new ones must not lose', () => {
  it('says that the name and email are never shown, and that album photos are live at once', () => {
    expect(en.Swipe.me.lead).toContain('We never show your name or email.');
    expect(es.Swipe.me.lead).toContain('Nunca mostramos tu nombre ni tu correo.');
    expect(en.Swipe.me.photos.albumLead).toContain(
      'live as soon as you upload them, like the public ones',
    );
    expect(es.Swipe.me.photos.albumLead).toContain(
      'Se publican en cuanto las subes, como las públicas',
    );
  });

  it('speaks of the photos I see where the blur is about the photos of others', () => {
    expect(en.Swipe.me.states.blurOn).toBe('The photos you see start blurred');
    expect(es.Swipe.me.states.blurOn).toBe('Las fotos que ves empiezan borrosas');
    expect(en.Swipe.me.sections.privacy.lead).toContain('the photos you see');
    expect(es.Swipe.me.sections.privacy.lead).toContain('las fotos que ves');
    expect(en.Swipe.me.states.blurOff).toContain('The photos you see');
    expect(es.Swipe.me.states.blurOff).toContain('Las fotos que ves');
  });
});

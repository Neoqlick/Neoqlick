import { parse, TYPE } from '@formatjs/icu-messageformat-parser';
import { describe, expect, it } from 'vitest';
import {
  FLASH_AUDIENCES,
  FLASH_MODES,
  publishRefusal,
  REACTION_KINDS,
  type FlashStatus,
} from '@/lib/swipe-flash';
import en from './en.json';
import es from './es.json';

type Tree = { [key: string]: string | Tree };

const LANGUAGES = { en: en.Swipe.flash, es: es.Swipe.flash } as const;

function leaves(node: string | Tree, prefix = ''): [string, string][] {
  if (typeof node === 'string') return [[prefix, node]];
  return Object.entries(node).flatMap(([key, value]) =>
    leaves(value, prefix ? `${prefix}.${key}` : key),
  );
}

/** The values a message asks for (`{count}`, `{name}`…) and its tags (`<link>`). */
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

const has = (tree: Tree, path: string) =>
  path.split('.').reduce<string | Tree | undefined>((node, key) => {
    return typeof node === 'object' ? node[key] : undefined;
  }, tree);

describe('the texts of Flash, create and My Flashes, in Swipe’s two languages', () => {
  const english = leaves(en.Swipe.flash as Tree);

  it('has the same keys in both languages, none empty', () => {
    const spanish = leaves(es.Swipe.flash as Tree);
    expect(spanish.map(([key]) => key)).toEqual(english.map(([key]) => key));
    for (const [key, message] of [...english, ...spanish]) {
      expect(message.trim(), key).not.toBe('');
    }
  });

  it.each(Object.keys(LANGUAGES))(
    '%s parses as ICU with the values and tags of English',
    (code) => {
      const own = new Map(leaves(LANGUAGES[code as keyof typeof LANGUAGES] as Tree));
      for (const [key, message] of english) {
        expect(() => parse(own.get(key)!), `${code} ${key}`).not.toThrow();
        expect(needs(own.get(key)!), `${code} ${key}`).toEqual(needs(message));
      }
    },
  );

  it.each(Object.entries(LANGUAGES))(
    '%s has a text for every state, choice and answer',
    (_code, tree) => {
      const flash = tree as Tree;
      const statuses: FlashStatus[] = ['LIVE', 'HIDDEN', 'HELD', 'REMOVED', 'EXPIRED'];
      for (const status of statuses) {
        expect(has(flash, `mine.status.${status}`), status).toBeTypeOf('string');
        expect(has(flash, `mine.stateText.${status}`), status).toBeTypeOf('string');
      }
      for (const value of FLASH_AUDIENCES) {
        expect(has(flash, `form.audience.${value}.label`)).toBeTypeOf('string');
        expect(has(flash, `form.audience.${value}.hint`)).toBeTypeOf('string');
        expect(has(flash, `mine.audience.${value}`)).toBeTypeOf('string');
      }
      for (const value of FLASH_MODES) {
        expect(has(flash, `form.mode.${value}.label`)).toBeTypeOf('string');
        expect(has(flash, `form.mode.${value}.hint`)).toBeTypeOf('string');
        expect(has(flash, `mine.mode.${value}`)).toBeTypeOf('string');
      }
      for (const kind of REACTION_KINDS) {
        expect(has(flash, `viewers.reactions.${kind}`), kind).toBeTypeOf('string');
      }
      // Every refusal publishing can answer with has its own words (the account's goes to its page).
      const refusals = new Set(
        [
          [400, 'removed'],
          [400, ''],
          [413, ''],
          [403, 'suspended'],
          [403, ''],
          [409, 'live'],
          [409, 'Accept the rules'],
          [429, 'today'],
          [429, 'busy'],
          [429, ''],
          [507, ''],
          [503, ''],
        ].map(([status, detail]) => publishRefusal(status as number, detail as string, undefined)),
      );
      for (const refusal of refusals) {
        expect(has(flash, `errors.${refusal}`), refusal).toBeTypeOf('string');
      }
      for (const key of ['noFile', 'mustConsent', 'mustAcknowledge', 'chooseOne', 'tooBig']) {
        expect(has(flash, `errors.${key}`), key).toBeTypeOf('string');
      }
    },
  );

  it.each(Object.entries(LANGUAGES))('%s says the facts of the design, section 7', (code, tree) => {
    const all = leaves(tree as Tree)
      .map(([, message]) => message)
      .join('\n');
    const say = (pattern: RegExp, what: string) => expect(all, `${code}: ${what}`).toMatch(pattern);
    // 24 hours, anyone can capture it, everyone who opens it appears by name, only I, 18+.
    say(/24/, 'it lasts 24 hours');
    say(code === 'en' ? /screenshot/i : /captura/i, 'a screenshot can be taken');
    say(code === 'en' ? /by name/i : /por su nombre/i, 'the author sees who opened it by name');
    say(/18/, 'adults only');
    say(
      code === 'en' ? /Nothing is looked at before/ : /Nada se mira antes/,
      'nothing is looked at before it is published',
    );
    say(
      code === 'en' ? /team only sees/i : /equipo solo ve/i,
      'the team sees it only when reported, hidden, held, removed or kept',
    );
    say(code === 'en' ? /list is gone/i : /lista desaparece/i, 'the list goes at the end');
    say(/provisional/i, 'a hide is automatic, provisional and reviewed by a person');
  });

  it.each(Object.entries(LANGUAGES))(
    '%s promises nothing it cannot keep and names nothing else',
    (code, tree) => {
      for (const [key, message] of leaves(tree as Tree)) {
        const where = `${code} ${key}`;
        // Never that nobody knows who opened, reported or blocked.
        expect(message, where).not.toMatch(
          /(nobody|no one)[^.]*(will|can)[^.]*know|won.t (be )?(told|know)|anonym|nadie[^.]*(sabr|sabe|enterar)|an[oó]nim|no se enter/i,
        );
        // No verification state and no badge in these pages: it is a badge, never a rule.
        expect(message, where).not.toMatch(/verif/i);
        // No other product, and never the name of the product it was split from.
        expect(message, where).not.toMatch(
          /instagram|snapchat|tinder|grindr|whatsapp|telegram|tiktok|onlyfans|facebook|codeqlick/i,
        );
        // No gender in the words for a person: neutral Spanish and English.
        expect(message, where).not.toMatch(/\w\/a\b|\(a\)|\(o\)|\w@\w/);
        // The brand is written one way.
        expect(message, where).not.toMatch(/neoqlick/i);
      }
    },
  );

  it('names the app Flash in both languages and keeps the English words for what is shown', () => {
    expect(en.Swipe.flash.title).toBe('Flash');
    expect(es.Swipe.flash.title).toBe('Flash');
    expect(es.Swipe.flash.mine.title).toBe('Mis Flashes');
  });
});

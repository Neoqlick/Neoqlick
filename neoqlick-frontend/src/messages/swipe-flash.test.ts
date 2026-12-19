import { readFileSync } from 'node:fs';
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
          [400, 'IMAGE_REFUSED'],
          [400, 'IMAGE_INVALID'],
          [400, 'FILE_REQUIRED'],
          [400, 'CROP_TOO_SMALL'],
          [400, 'FILTER_INVALID'],
          [400, 'OVERLAY_INVALID'],
          [400, 'STICKERS_INVALID'],
          [400, 'TEXTS_INVALID'],
          [400, 'ALT_TEXT_INVALID'],
          [400, 'CONTACT_SHARING'],
          [403, 'ACCOUNT_SUSPENDED'],
          [403, 'TERMS_NOT_ACCEPTED'],
          [403, undefined],
          [409, 'FLASH_LIVE_FULL'],
          [413, undefined],
          [429, 'FLASH_DAY_FULL'],
          [429, undefined],
          [503, 'FLASH_SERVER_FULL'],
          [503, 'FLASH_BUSY'],
          [507, undefined],
          [500, undefined],
        ].map(([status, code]) => publishRefusal(status as number, code as string | undefined)),
      );
      for (const refusal of refusals) {
        expect(has(flash, `errors.${refusal}`), refusal).toBeTypeOf('string');
      }
      for (const key of ['sessionEnded', 'uploadFailed']) {
        expect(has(flash, `errors.${key}`), key).toBeTypeOf('string');
      }
    },
  );

  it.each(Object.entries(LANGUAGES))(
    '%s says each required fact where it belongs',
    (code, tree) => {
      const en = code === 'en';
      const said = (path: string, pattern: RegExp) => {
        expect(has(tree as Tree, path), `${code} ${path}`).toMatch(pattern);
      };
      said('form.facts.ends', /24/);
      said('form.facts.unseen', en ? /Nothing is looked at before/ : /No se revisa nada antes/);
      said('form.facts.capture', en ? /screenshot/i : /captura/i);
      said('form.facts.names', en ? /by name/i : /por su nombre/i);
      said('form.teamNote', en ? /only sees/i : /solo ve/i);
      said('viewers.lead', en ? /list is gone/i : /lista desaparece/i);
      said('viewer.cardNotice', en ? /each Flash/ : /cada Flash/);
      said('mine.stateText.HIDDEN', /provisional/i);
      said('mine.stateText.HIDDEN', en ? /person reviews/i : /persona (lo )?revisa/i);
      // Hidden can also come from the team or a suspension, never claim it was automatic.
      expect(has(tree as Tree, 'mine.stateText.HIDDEN'), `${code} HIDDEN`).not.toMatch(
        /autom[aá]tic/i,
      );
    },
  );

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

  it('the viewer uses every text of Swipe.flash.viewer and no text that is missing', () => {
    const sources = [
      '../components/swipe/FlashViewer.tsx',
      '../app/[locale]/swipe/flash/[id]/actions.ts',
      '../app/[locale]/swipe/flash/[id]/page.tsx',
    ].map((file) => readFileSync(new URL(file, import.meta.url), 'utf8'));
    const used = new Set(
      sources.flatMap((source) =>
        [...source.matchAll(/\bt\(\s*'([A-Za-z]+)'/g)].map((match) => match[1]!),
      ),
    );
    const defined = new Set(Object.keys(en.Swipe.flash.viewer));
    expect([...used].filter((key) => !defined.has(key)).toSorted()).toEqual([]);
    expect([...defined].filter((key) => !used.has(key)).toSorted()).toEqual([]);
  });
});

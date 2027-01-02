import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { routing } from '@/i18n/routing';

/**
 * Swipe puts no cap on how much a person uses it: no photos, Flashes, Highlights, loves or starts
 * a day, in any of its languages. What stays is said as what it is (a file's size, a text's length,
 * how long a Flash lasts, a wait of a minute).
 */
type Tree = { [key: string]: string | Tree | Tree[] | string[] };

const SWIPE_LANGUAGES = ['en', 'es', 'fr', 'de', 'it', 'pt', 'pt-br'] as const;

function load(locale: string): Tree {
  return JSON.parse(readFileSync(join(import.meta.dirname, `${locale}.json`), 'utf8')) as Tree;
}

function leaves(node: unknown, prefix = ''): [string, string][] {
  if (typeof node === 'string') return [[prefix, node]];
  if (Array.isArray(node)) return node.flatMap((item, i) => leaves(item, `${prefix}[${i}]`));
  if (node && typeof node === 'object') {
    return Object.entries(node).flatMap(([key, value]) =>
      leaves(value, prefix ? `${prefix}.${key}` : key),
    );
  }
  return [];
}

/** What a removed cap once had a text for: none of these keys may come back, in any language. */
const REMOVED_KEYS = [
  'Swipe.deck.noLovesLeft',
  'Swipe.me.photos.full',
  'Swipe.me.photos.albumFull',
  'Swipe.upload.tooMany',
  'Swipe.upload.tooManyToday',
  'Swipe.upload.albumFull',
  'Swipe.album.full',
  'Swipe.album.publicFull',
  'Swipe.flash.errors.liveFull',
  'Swipe.flash.errors.dayFull',
  'Swipe.flash.viewer.tooManyOpens',
  'Swipe.now.errors.dailyLimit',
  'Swipe.now.errors.choiceLimit',
  'Swipe.highlights.errors.limit',
  'Swipe.archive.highlightMax',
  'FlashComposer.camera.liveFull',
];

/** A number (or its word) next to what a person makes or uses, in the seven languages. */
const NUMBER =
  '(?<![\\p{L}\\d])(?:3|5|10|30|60|three|five|ten|tres|cinco|diez|trois|cinq|dix|drei|fünf|zehn|tre|cinque|dieci|três|dez)(?![\\p{L}\\d])';
const THING =
  '(?:photos?|fotos?|flashes|destacados|highlights|loves|me encanta|j’adore|adoro|amei|uploads?)';
const CAP_AMOUNT = new RegExp(`${NUMBER}\\W+(?:\\p{L}+\\W+){0,2}${THING}`, 'iu');
const CAP_OF = new RegExp(`\\b(?:of|de|sur|von|di|su)\\s+\\{max\\}`, 'iu');
/** What is left of a day's allowance. */
const ALLOWANCE =
  /(?:left|remaining|restante?s?|restant[es]?|übrig|rimast[oi]|resta|restam|quedan?)\W+(?:\p{L}+\W+){0,2}(?:today|hoy|aujourd|heute|oggi|hoje)/iu;
const ALLOWANCE_BEFORE =
  /(?:today|hoy|aujourd|heute|oggi|hoje)\W+(?:\p{L}+\W+){0,3}(?:left|used up|usadas?|épuis|aufgebraucht|esaur)/iu;
const COMES_BACK = /(?:tomorrow|mañana|demain|morgen|domani|amanhã)/iu;

/** Not caps: the shape of a thing (a picture's frame). */
const SHAPE = new Set(['Swipe.upload.cropArea']);

describe.each(SWIPE_LANGUAGES)('Swipe speaks of no cap on use, in %s', (locale) => {
  const messages = load(locale);
  const swipe = leaves(messages).filter(
    ([key]) => (key.startsWith('Swipe.') || key.startsWith('FlashComposer.')) && !SHAPE.has(key),
  );

  it('has none of the texts of the removed caps', () => {
    const keys = new Set(leaves(messages).map(([key]) => key));
    for (const removed of REMOVED_KEYS) expect(keys.has(removed), removed).toBe(false);
  });

  it('says no number of photos, Flashes, Highlights or loves a person may have', () => {
    for (const [key, text] of swipe) {
      // The Live's own texts, the rules of the composer's editor and the interests are other rows.
      if (key.startsWith('Swipe.live') || key.startsWith('Swipe.recordings')) continue;
      if (key.startsWith('FlashComposer.editor')) continue;
      expect(CAP_AMOUNT.test(text), `${key}: ${text}`).toBe(false);
    }
  });

  it('counts photos alone, with no "of {max}"', () => {
    for (const key of ['Swipe.me.photos.lead', 'Swipe.me.photos.albumLead']) {
      const text = leaves(messages).find(([k]) => k === key)![1];
      expect(text, key).toContain('{count');
      expect(text, key).not.toContain('{max}');
      expect(CAP_OF.test(text), key).toBe(false);
    }
  });

  it('never says what is left of a day, or that it comes back tomorrow', () => {
    for (const [key, text] of swipe) {
      if (key.startsWith('Swipe.live') || key.startsWith('Swipe.recordings')) continue;
      expect(ALLOWANCE.test(text) || ALLOWANCE_BEFORE.test(text), `${key}: ${text}`).toBe(false);
      expect(COMES_BACK.test(text), `${key}: ${text}`).toBe(false);
    }
  });

  it('has the love button with no counter', () => {
    const love = leaves(messages).find(([k]) => k === 'Swipe.deck.love')![1];
    expect(love).not.toContain('{');
  });

  it('tells a wait of a minute where a plain 429 can come back', () => {
    for (const key of [
      'Swipe.upload.waitAMinute',
      'Swipe.now.errors.waitAMinute',
      'Swipe.flash.viewer.waitAMinute',
      'Swipe.deck.waitAMinute',
    ]) {
      expect(leaves(messages).find(([k]) => k === key)?.[1], key).toBe(
        leaves(messages).find(([k]) => k === 'Swipe.flash.errors.slowDown')![1],
      );
    }
  });
});

describe('the languages of Swipe', () => {
  it('are the seven of the portal: none is left out of this check', () => {
    expect([...SWIPE_LANGUAGES].toSorted()).toEqual([...routing.locales].toSorted());
  });
});

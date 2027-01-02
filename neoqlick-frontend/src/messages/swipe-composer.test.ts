import { parse, TYPE } from '@formatjs/icu-messageformat-parser';
import { describe, expect, it } from 'vitest';
import { EMOJI_CATEGORIES } from '@/lib/flash-composer/emoji';
import {
  PALETTE,
  TEXT_ALIGNS,
  TEXT_BACKGROUNDS,
  TEXT_FONTS,
  TIME_STYLES,
} from '@/lib/flash-composer/elements';
import { FLASH_FILTERS } from '@/lib/flash-composer/filters';
import { DRAW_SIZES, DRAW_TOOLS } from '@/lib/flash-composer/strokes';
import { ptBrViolations } from '@/lib/pt-br-style';
import de from './de.json';
import en from './en.json';
import es from './es.json';
import fr from './fr.json';
import it_ from './it.json';
import pt from './pt.json';
import ptBr from './pt-br.json';

type Tree = { [key: string]: string | Tree };
const ALL = { en, es, fr, de, it: it_, pt, 'pt-br': ptBr } as unknown as Record<
  string,
  Tree & { Swipe: Tree }
>;

function leaves(node: string | Tree, prefix = ''): [string, string][] {
  if (typeof node === 'string') return [[prefix, node]];
  return Object.entries(node).flatMap(([key, value]) =>
    leaves(value, prefix ? `${prefix}.${key}` : key),
  );
}
const placeholders = (message: string) =>
  JSON.stringify(
    parse(message)
      .filter((element) => element.type !== TYPE.literal)
      .map((element) => ('value' in element ? String(element.value) : ''))
      .filter(Boolean)
      .toSorted(),
  );

const COMPOSER_ERRORS = [
  'rulesChanged',
  'cropTooSmall',
  'flashBusy',
  'uploadFailed',
  'sessionEnded',
  'overlayInvalid',
  'filterInvalid',
  'stickersInvalid',
  'placeInvalid',
  'textsInvalid',
  'altTextInvalid',
  'contactSharing',
] as const;

describe('the Flash composer’s words in the seven languages', () => {
  const english = leaves(en.FlashComposer as unknown as Tree, 'FlashComposer');

  it.each(Object.keys(ALL))(
    '%s has the keys of English, none empty, with its placeholders',
    (code) => {
      const mine = new Map(leaves(ALL[code]!.FlashComposer as Tree, 'FlashComposer'));
      expect([...mine.keys()].toSorted()).toEqual(english.map(([key]) => key).toSorted());
      for (const [key, source] of english) {
        const text = mine.get(key)!;
        expect(text.trim(), `${code} ${key}`).not.toBe('');
        expect(() => parse(text), `${code} ${key}`).not.toThrow();
        expect(placeholders(text), `${code} ${key}`).toBe(placeholders(source));
      }
    },
  );

  it.each(Object.keys(ALL))('%s names every filter of the API', (code) => {
    const names = (ALL[code]!.FlashComposer as Tree).filters as Tree;
    for (const filter of FLASH_FILTERS)
      expect(names[filter], `${code} ${filter}`).toBeTypeOf('string');
  });

  it.each(Object.keys(ALL))('%s has the text of each new refusal and of My Flashes', (code) => {
    const flash = (ALL[code]!.Swipe as Tree).flash as Tree;
    for (const key of COMPOSER_ERRORS)
      expect((flash.errors as Tree)[key], `${code} errors.${key}`).toBeTypeOf('string');
    expect(((ALL[code]!.Swipe as Tree).me as Tree).myFlashesLink, code).toBeTypeOf('string');
    expect((flash.mine as Tree).newLink, code).toBeTypeOf('string');
  });

  it.each(Object.keys(ALL))('%s says the crop minimum the server asks for', (code) => {
    const flash = (ALL[code]!.Swipe as Tree).flash as Tree;
    expect((flash.errors as Tree).cropTooSmall).toMatch(/306/);
    expect((flash.errors as Tree).cropTooSmall).toMatch(/544/);
  });

  it.each(Object.keys(ALL))('%s keeps no key of the old form that was removed', (code) => {
    const form = (((ALL[code]!.Swipe as Tree).flash as Tree).form as Tree) ?? {};
    for (const gone of ['pick', 'choosePhoto', 'changePhoto', 'pickHint', 'submit', 'sending'])
      expect(form[gone], `${code} form.${gone}`).toBeUndefined();
  });

  it.each(Object.keys(ALL))(
    '%s names every font, background, alignment, colour and time style',
    (code) => {
      const names = ALL[code]!.FlashComposer as Tree;
      const lists: [string, readonly string[]][] = [
        ['fonts', TEXT_FONTS],
        ['backgrounds', TEXT_BACKGROUNDS],
        ['aligns', TEXT_ALIGNS],
        ['colors', PALETTE.map((color) => color.key)],
        ['timeStyles', TIME_STYLES],
      ];
      for (const [group, keys] of lists) {
        for (const key of keys) {
          expect((names[group] as Tree)[key], `${code} ${group}.${key}`).toBeTypeOf('string');
        }
      }
      const tabs = (names.stickers as Tree).tabs as Tree;
      for (const key of [...EMOJI_CATEGORIES, 'time']) {
        expect(tabs[key], `${code} stickers.tabs.${key}`).toBeTypeOf('string');
      }
    },
  );

  it.each(Object.keys(ALL))('%s says what the meter, the limits and the keys do', (code) => {
    const editor = (ALL[code]!.FlashComposer as Tree).editor as Tree;
    expect(editor.textLimit, code).toMatch(/\{max\}/);
    expect(editor.elementsLimit, code).toMatch(/\{max\}/);
    expect(editor.meterValue, code).toMatch(/\{percent\}/);
    expect((editor.announce as Tree).scale, code).toMatch(/\{percent\}/);
    expect((editor.announce as Tree).rotate, code).toMatch(/\{degrees\}/);
    expect((editor.element as Tree).text as string, code).toMatch(/\{text\}/);
    expect((editor.element as Tree).emoji as string, code).toMatch(/\{emoji\}/);
    expect((editor.element as Tree).time as string, code).toMatch(/\{time\}/);
    expect(
      ((ALL[code]!.FlashComposer as Tree).stickers as Tree).timeChoice as string,
      code,
    ).toMatch(/\{style\}.*\{time\}|\{time\}.*\{style\}/);
  });

  it.each(Object.keys(ALL))(
    '%s names every drawing tool and size, and says drawing needs a pointer',
    (code) => {
      const composer = ALL[code]!.FlashComposer as Tree;
      const draw = composer.draw as Tree;
      for (const tool of DRAW_TOOLS)
        expect((draw.tools as Tree)[tool], `${code} ${tool}`).toBeTypeOf('string');
      for (const size of DRAW_SIZES)
        expect((draw.sizes as Tree)[size], `${code} ${size}`).toBeTypeOf('string');
      for (const key of ['hint', 'statement', 'title', 'tool', 'size', 'done']) {
        expect((draw[key] as string).trim(), `${code} draw.${key}`).not.toBe('');
      }
      // What the keyboard gets is a statement, not a promise: the hint and the statement differ.
      expect(draw.statement, code).not.toBe(draw.hint);
      const announce = (composer.editor as Tree).announce as Tree;
      for (const key of ['stroke', 'erased', 'noRoom', 'strokesLimit']) {
        expect(announce[key], `${code} announce.${key}`).toBeTypeOf('string');
      }
    },
  );

  it('gives Brazilian Portuguese no European form', () => {
    const texts = leaves(ptBr.FlashComposer as unknown as Tree).map(([, text]) => text);
    expect(texts.flatMap((text) => ptBrViolations(text).map((rule) => `${rule}: ${text}`))).toEqual(
      [],
    );
  });
});

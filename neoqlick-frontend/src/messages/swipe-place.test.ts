import { describe, expect, it } from 'vitest';
import de from './de.json';
import en from './en.json';
import es from './es.json';
import fr from './fr.json';
import it_ from './it.json';
import pt from './pt.json';
import ptBr from './pt-br.json';
import { KNOWN_KINDS } from '@/lib/swipe-places';

const ALL = { en, es, fr, de, it: it_, pt, 'pt-br': ptBr } as const;
type Tree = { [key: string]: string | Tree };

const leaves = (tree: Tree, prefix = ''): Record<string, string> =>
  Object.fromEntries(
    Object.entries(tree).flatMap(([name, value]) =>
      typeof value === 'string'
        ? [[`${prefix}${name}`, value]]
        : Object.entries(leaves(value, `${prefix}${name}.`)),
    ),
  );
const placeholders = (text: string) => [...text.matchAll(/\{(\w+)/g)].map((m) => m[1]).toSorted();

const PARTS: Record<string, (messages: typeof en) => Tree> = {
  'Swipe.place': (m) => m.Swipe.place as Tree,
  'Swipe.flash.viewer.placeLink': (m) => ({ placeLink: m.Swipe.flash.viewer.placeLink }),
  'Swipe.flash.errors.placeInvalid': (m) => ({ placeInvalid: m.Swipe.flash.errors.placeInvalid }),
  'FlashComposer.place': (m) => m.FlashComposer.place as Tree,
  'FlashComposer.stickers.tabs.place': (m) => ({ place: m.FlashComposer.stickers.tabs.place }),
  'FlashComposer.editor.element.place': (m) => ({ place: m.FlashComposer.editor.element.place }),
  'FlashComposer.editor.announce.placeAdded': (m) => ({
    placeAdded: m.FlashComposer.editor.announce.placeAdded,
  }),
};

describe('the texts of the Location sticker, in all seven languages', () => {
  it.each(Object.entries(PARTS))(
    '%s has the same keys and placeholders in every language',
    (_name, part) => {
      const reference = leaves(part(en));
      expect(Object.keys(reference).length).toBeGreaterThan(0);
      for (const [locale, messages] of Object.entries(ALL)) {
        const mine = leaves(part(messages as typeof en));
        expect(Object.keys(mine).toSorted(), locale).toEqual(Object.keys(reference).toSorted());
        for (const [key, text] of Object.entries(mine)) {
          expect(text.trim(), `${locale} ${key}`).not.toBe('');
          expect(placeholders(text), `${locale} ${key}`).toEqual(placeholders(reference[key]!));
        }
      }
    },
  );

  it('names every kind the page knows, in every language', () => {
    for (const [locale, messages] of Object.entries(ALL)) {
      expect(Object.keys(messages.FlashComposer.place.kinds).toSorted(), locale).toEqual(
        [...KNOWN_KINDS].toSorted(),
      );
    }
  });

  it('reads the credit with a link, and never names another product or misspells Neoqlick', () => {
    for (const [locale, messages] of Object.entries(ALL)) {
      expect(messages.FlashComposer.place.attribution, locale).toMatch(/<link>.+<\/link>/);
      const all = JSON.stringify([
        leaves(PARTS['Swipe.place']!(messages as typeof en)),
        leaves(PARTS['FlashComposer.place']!(messages as typeof en)),
      ]);
      expect(all, locale).not.toMatch(/codeqlick/i);
      expect(all, locale).not.toMatch(/neoqlik\b|neoqlic\b/i);
    }
  });
});

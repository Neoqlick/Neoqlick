import { readFileSync } from 'node:fs';
import { parse, TYPE } from '@formatjs/icu-messageformat-parser';
import { describe, expect, it } from 'vitest';
import { HIGHLIGHT_REFUSALS } from '@/lib/swipe-highlights';
import en from './en.json';
import es from './es.json';

type Tree = { [key: string]: string | Tree };

function leaves(node: string | Tree, prefix = ''): [string, string][] {
  if (typeof node === 'string') return [[prefix, node]];
  return Object.entries(node).flatMap(([key, value]) =>
    leaves(value, prefix ? `${prefix}.${key}` : key),
  );
}

/** The values a message asks for (`{count}`, `{title}`…): both languages must ask for the same. */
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

const NAMESPACES = [
  ['Swipe.highlights', en.Swipe.highlights, es.Swipe.highlights],
  ['Swipe.archive', en.Swipe.archive, es.Swipe.archive],
] as const;

describe.each(NAMESPACES)('%s, in Swipe’s two languages', (_name, english, spanish) => {
  const a = leaves(english as Tree);
  const b = leaves(spanish as Tree);

  it('has the same keys in both, none empty', () => {
    expect(b.map(([key]) => key)).toEqual(a.map(([key]) => key));
    for (const [key, message] of [...a, ...b]) expect(message.trim(), key).not.toBe('');
  });

  it('parses as ICU, asking for the same values in both', () => {
    for (const [index, [key, message]] of a.entries()) {
      expect(needs(b[index]![1]), key).toEqual(needs(message));
    }
  });

  it('is not the same text in both languages (nothing was left untranslated)', () => {
    const same = a.filter(([key, message], index) => {
      // Names that read the same in both: a Flash's number, and short labels.
      return message === b[index]![1] && !['coverOption', 'itemAlt', 'circleLabel'].includes(key);
    });
    expect(same.map(([key]) => key)).toEqual([]);
  });
});

describe('the words of the feature', () => {
  it('say "Highlight" in English and "Destacado" in Spanish, never the other product’s name', () => {
    expect(en.Swipe.highlights.title).toBe('Highlights');
    expect(es.Swipe.highlights.title).toBe('Destacados');
    expect(en.Swipe.highlights.button).toBe('Highlight');
    expect(es.Swipe.highlights.button).toBe('Destacar');
  });

  it('says in one line that nobody is told about a Destacado’s viewing', () => {
    expect(en.Swipe.highlights.nobodyTold).toBe('Nobody is told you watched this.');
    expect(es.Swipe.highlights.nobodyTold).toMatch(/Nadie/);
  });

  it('names every refusal the picker can show, in both languages', () => {
    for (const refusal of HIGHLIGHT_REFUSALS) {
      expect(en.Swipe.highlights.errors).toHaveProperty(refusal);
      expect(es.Swipe.highlights.errors).toHaveProperty(refusal);
    }
  });

  it('renames today’s pinned photo "Pinned photo" (Spanish "Foto fijada") everywhere the page said Highlight', () => {
    expect(en.Swipe.me.photos.highlightBadge).toBe('Pinned photo');
    expect(es.Swipe.me.photos.highlightBadge).toBe('Foto fijada');
    expect(en.Swipe.profileView.highlightsTitle).toBe('Pinned photos');
    expect(es.Swipe.profileView.highlightsTitle).toBe('Fotos fijadas');
    for (const language of [en, es]) {
      const pinned = [
        ...leaves(language.Swipe.me.photos as Tree),
        ...leaves(language.Swipe.profileView as Tree),
      ].filter(([key]) => /^(highlight|unhighlight|highlights)/i.test(key.split('.').at(-1)!));
      expect(pinned.length).toBeGreaterThan(5);
      for (const [key, message] of pinned) {
        expect(message, key).not.toMatch(/destacad|highlight(?!ing)/i);
      }
    }
  });

  it('has the profile switch and the share-step line in both languages', () => {
    for (const language of [en, es]) {
      expect(language.Swipe.me.privacy.keepArchive).toBeTruthy();
      expect(language.Swipe.me.privacy.keepArchiveHint).toBeTruthy();
      expect(language.Swipe.flash.form.archiveNote).toBeTruthy();
    }
    // Once-only Flashes are never archived: the note must say so.
    expect(en.Swipe.flash.form.archiveNote).toBe(
      'When it ends, its picture is saved to your private archive until you delete it, unless it can be opened once or you turned the archive off in your privacy settings.',
    );
    expect(es.Swipe.flash.form.archiveNote).toBe(
      'Cuando termine, su imagen se guarda en tu archivo privado hasta que la borres, salvo si es de una sola vista o has desactivado el archivo en tu privacidad.',
    );
    for (const language of [en, es]) {
      expect(language.Swipe.me.archiveLink).toBeTruthy();
      expect(language.Swipe.flash.mine.archiveLink).toBeTruthy();
    }
    expect(en.Swipe.me.privacy.keepArchive).toBe('Save my ended Flashes to a private archive');
  });

  it('the other four languages have the Highlights texts too, not served yet', () => {
    for (const language of ['fr', 'de', 'it', 'pt']) {
      const messages = JSON.parse(
        readFileSync(new URL(`./${language}.json`, import.meta.url), 'utf8'),
      ) as { Swipe?: { highlights?: Record<string, unknown> } };
      expect(Object.keys(messages.Swipe?.highlights ?? {}), language).toEqual(
        Object.keys(en.Swipe.highlights),
      );
      expect(messages.Swipe?.highlights?.retry, language).not.toBe(en.Swipe.highlights.retry);
    }
  });
});

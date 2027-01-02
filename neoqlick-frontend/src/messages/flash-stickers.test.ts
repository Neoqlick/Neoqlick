import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

type Tree = { [key: string]: string | Tree };
const LANGUAGES = ['en', 'es', 'fr', 'de', 'it', 'pt', 'pt-br'] as const;

const stickers = (locale: string): Tree => {
  const all = JSON.parse(readFileSync(join(import.meta.dirname, `${locale}.json`), 'utf8')) as {
    Swipe: { flash: { stickers: Tree } };
  };
  return all.Swipe.flash.stickers;
};

describe('what the viewer reads on an interactive sticker, in every language', () => {
  it.each(LANGUAGES)('%s tells the person whose eyes the answer goes to, by name', (locale) => {
    const notice = stickers(locale).notice as string;
    expect(notice).toContain('{name}');
    // The line is about the answer, not about having answered.
    expect(notice).not.toMatch(
      /answered|has respondido|as répondu|geantwortet|hai risposto|respondeste|respondeu|você respondeu/,
    );
  });

  it('is "will see your answer" in English', () => {
    expect(stickers('en').notice).toBe('{name} will see your answer');
  });

  it.each(LANGUAGES)('%s has a line for a withdrawal that did not go through', (locale) => {
    const line = stickers(locale).withdrawFailed as string;
    expect(line.length).toBeGreaterThan(10);
    expect(line).not.toBe(stickers(locale).withdrawn);
  });

  it.each(LANGUAGES)('%s keeps no key the screens no longer read', (locale) => {
    expect(Object.keys(stickers(locale))).not.toContain('yourChoice');
    expect(Object.keys(stickers(locale))).not.toContain('yourValue');
  });

  it.each([
    ['es', 'pegatina'],
    ['fr', 'autocollant'],
    ['de', 'Sticker'],
    ['it', 'sticker'],
    ['pt', 'autocolante'],
    ['pt-br', 'sticker'],
  ])(
    '%s says the composer’s refusal about contacts with the word the rest of the app uses',
    (locale, word) => {
      const all = JSON.parse(readFileSync(join(import.meta.dirname, `${locale}.json`), 'utf8')) as {
        Swipe: { flash: { errors: { contactSharing: string } } };
      };
      expect(all.Swipe.flash.errors.contactSharing).toContain(word);
    },
  );
});

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { THEME_COOKIE } from '@/lib/theme';

const LEGAL = import.meta.dirname;
const read = (file: string) => readFileSync(join(LEGAL, file), 'utf8');

describe('the theme cookie in the legal texts', () => {
  it.each(['en', 'es', 'fr', 'de', 'it', 'pt'])('Cruising names it in %s', (locale) => {
    expect(read(`cruising-texts/${locale}.ts`)).toContain(THEME_COOKIE);
  });

  it("the portal's privacy policy names it in each of its six languages", () => {
    expect(read('neoqlick-texts.ts').split(THEME_COOKIE)).toHaveLength(7);
  });

  it("Swipe's policy names it in English and Spanish", () => {
    expect(read('swipe.ts').split(THEME_COOKIE)).toHaveLength(3);
  });
});

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/*
 * Swipe and Videochat speak all six languages: nothing written for them may narrow a language to
 * English or Spanish again. The admin panel is the only host that stays at two.
 */
const root = process.cwd();
const APP_FOLDERS = [
  'src/app/[locale]/swipe',
  'src/app/[locale]/videochat',
  'src/components/swipe',
  'src/components/videochat',
];
const TWO_LANGUAGE_NAMES = /\b(resolveLocale|localeOrDefault|SiteLocale|SITE_LOCALES)\b/;
const TWO_LANGUAGE_LISTS = /\[\s*'en'\s*,\s*'es'\s*\]|'en'\s*\|\s*'es'|'es'\s*\|\s*'en'/;

function sources(dir: string): string[] {
  const path = join(root, dir);
  if (!existsSync(path)) return [];
  return readdirSync(path).flatMap((name) => {
    const child = join(path, name);
    if (statSync(child).isDirectory()) return sources(join(dir, name));
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [child] : [];
  });
}

describe('Swipe and Videochat in six languages', () => {
  it('keep no two-language narrowing in their pages, actions or components', () => {
    const offenders = APP_FOLDERS.flatMap(sources)
      .filter((file) => {
        const text = readFileSync(file, 'utf8');
        return TWO_LANGUAGE_NAMES.test(text) || TWO_LANGUAGE_LISTS.test(text);
      })
      .map((file) => file.slice(root.length + 1));
    expect(offenders).toEqual([]);
  });

  it('does not treat a locale as English or Spanish in an Open Graph tag', () => {
    for (const app of ['swipe', 'videochat']) {
      const layout = readFileSync(join(root, `src/app/[locale]/${app}/layout.tsx`), 'utf8');
      expect(layout, app).not.toMatch(/es_ES|en_US/);
      expect(layout, app).toContain('OG_LOCALES[locale]');
      // The switcher lists the host's languages.
      expect(layout, app).toContain(`locales={appLocales('${app}')}`);
    }
  });
});

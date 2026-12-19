import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/*
 * Swipe, Videochat and the account host speak all six languages: nothing written for them may
 * narrow a language to English or Spanish again. The admin panel is the only host that stays at
 * two. The one place a two-language value is right is a value that goes to the API's email copy
 * (English or Spanish): those files are listed below, each with why, and each may narrow once (one
 * `siteLocale(` call), so a second narrowing in the same file still fails.
 */
const root = process.cwd();
const APP_FOLDERS = [
  'src/app/[locale]/swipe',
  'src/app/[locale]/videochat',
  'src/components/swipe',
  'src/components/videochat',
];
const ACCOUNT_FOLDERS = [
  'src/app/[locale]/account',
  'src/app/[locale]/auth',
  'src/app/[locale]/confirm-email',
  'src/app/[locale]/forgot-password',
  'src/app/[locale]/login',
  'src/app/[locale]/register',
  'src/app/[locale]/reset-password',
  'src/components/account',
  'src/lib/auth',
];
const TWO_LANGUAGE_NAMES = /\b(resolveLocale|localeOrDefault|SiteLocale|SITE_LOCALES|siteLocale)\b/;
const TWO_LANGUAGE_LISTS =
  /\[\s*'en'\s*,\s*'es'\s*\]|'en'\s*\|\s*'es'|'es'\s*\|\s*'en'|===\s*'es'\s*\?\s*'es'\s*:\s*'en'/;

/** Files whose `siteLocale` narrows a value for an email the API writes in English or Spanish. */
const EMAIL_ONLY = new Set([
  // The takedown request's confirmation email.
  'src/app/[locale]/swipe/actions.ts',
  // The password reset email and the email-change confirmation.
  'src/app/[locale]/forgot-password/actions.ts',
  'src/lib/auth/account-actions.ts',
  // The link to the admin host, which speaks two.
  'src/app/[locale]/account/apps/page.tsx',
]);

function sources(dir: string): string[] {
  const path = join(root, dir);
  if (!existsSync(path)) return [];
  return readdirSync(path).flatMap((name) => {
    const child = join(path, name);
    if (statSync(child).isDirectory()) return sources(join(dir, name));
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [child] : [];
  });
}

const relative = (file: string) => file.slice(root.length + 1).replaceAll('\\', '/');

function offenders(folders: string[]): string[] {
  return folders
    .flatMap(sources)
    .filter((file) => {
      const name = relative(file);
      const text = readFileSync(file, 'utf8');
      const names = text.match(new RegExp(TWO_LANGUAGE_NAMES, 'g')) ?? [];
      const narrowed = names.some((word) => word !== 'siteLocale' || !EMAIL_ONLY.has(name));
      const calls = text.match(/\bsiteLocale\(/g) ?? [];
      return narrowed || calls.length > 1 || TWO_LANGUAGE_LISTS.test(text);
    })
    .map(relative);
}

describe('the hosts that speak six languages', () => {
  it.each([...APP_FOLDERS, ...ACCOUNT_FOLDERS])('has sources to scan in %s', (folder) => {
    expect(sources(folder).length).toBeGreaterThan(0);
  });

  it('keep no two-language narrowing in Swipe’s and Videochat’s pages, actions or components', () => {
    expect(offenders(APP_FOLDERS)).toEqual([]);
  });

  it('keep none in the account host, except for what an email is written in', () => {
    expect(offenders(ACCOUNT_FOLDERS)).toEqual([]);
  });

  it('name only files that exist in the allow-lists', () => {
    for (const file of EMAIL_ONLY) {
      expect(existsSync(join(root, file)), file).toBe(true);
    }
  });

  it('does not treat a locale as English or Spanish in an Open Graph tag', () => {
    for (const app of ['swipe', 'videochat']) {
      const layout = readFileSync(join(root, `src/app/[locale]/${app}/layout.tsx`), 'utf8');
      expect(layout, app).not.toMatch(/es_ES|en_US/);
      // The Open Graph tags come from the shared helper, which writes the page's own language.
      expect(layout, app).toContain('webappMetadata(');
      // The switcher lists the host's languages.
      expect(layout, app).toContain(`locales={appLocales('${app}')}`);
    }
  });
});

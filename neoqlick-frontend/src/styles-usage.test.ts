import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * The style sheets shared by several pages: every class a page uses must exist in the sheet it
 * imports it from (a moved or removed rule would leave `styles.x` undefined and nothing else would
 * notice), and every class of a sheet must be used by someone, so dead rules do not pile up. Read
 * from the sources, as text.
 */
const SRC = import.meta.dirname;

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter(
      (entry) => entry.isFile() && /\.(ts|tsx)$/.test(entry.name) && !/\.test\./.test(entry.name),
    )
    .map((entry) => join(entry.parentPath, entry.name));
}

const sources = sourceFiles(SRC).map((path) => readFileSync(path, 'utf8'));

function classesOf(sheet: string): string[] {
  const css = readFileSync(join(SRC, sheet), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  return [...new Set([...css.matchAll(/\.([a-zA-Z_][\w-]*)/g)].map((match) => match[1]!))];
}

/** The classes the sources use from a sheet, whatever name each file imports it as. */
function usedFrom(sheet: string): Set<string> {
  const base = sheet.split('/').pop()!.replace('.', '\\.');
  const found = new Set<string>();
  for (const text of sources) {
    for (const match of text.matchAll(
      new RegExp(`import\\s+(\\w+)\\s+from\\s+'[^']*${base}'`, 'g'),
    )) {
      const name = match[1]!;
      // `adult.module.css` in a comment is the file's name, not a class.
      const property = `\\b${name}\\.(?!module\\.css)([a-zA-Z_][\\w-]*)`;
      for (const use of text.matchAll(new RegExp(property, 'g'))) {
        found.add(use[1]!);
      }
      for (const use of text.matchAll(new RegExp(`\\b${name}\\['([\\w-]+)'\\]`, 'g'))) {
        found.add(use[1]!);
      }
    }
  }
  return found;
}

const SHEETS = [
  'components/app/MeSections.module.css',
  'components/swipe/SwipeMe.module.css',
  'components/adult/adult.module.css',
  'components/cruising/CruisingProfile.module.css',
];

describe.each(SHEETS)('%s', (sheet) => {
  it('has every class a page uses from it', () => {
    const defined = new Set(classesOf(sheet));
    expect([...usedFrom(sheet)].filter((name) => !defined.has(name))).toEqual([]);
  });

  it('has no class nothing uses', () => {
    const used = usedFrom(sheet);
    expect(classesOf(sheet).filter((name) => !used.has(name))).toEqual([]);
  });
});

describe('the two sheets of "My profile"', () => {
  it('do not both define the same class: each rule has one home', () => {
    const shared = new Set(classesOf('components/app/MeSections.module.css'));
    expect(classesOf('components/swipe/SwipeMe.module.css').filter((n) => shared.has(n))).toEqual(
      [],
    );
  });
});

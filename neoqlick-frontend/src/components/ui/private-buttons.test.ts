import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { describe, expect, it } from 'vitest';

/*
 * Every button is a `Button` ("Buttons" in "Brand and tokens" of the architecture): no stylesheet
 * defines a button class of its own (`.primary`, `.ghost`, `.secondary`, `.danger`,
 * `.primaryButton`), and no component puts one on an element. The one stylesheet that defines them
 * is the button's own; the badge's `.danger` is a colour of a badge, not a button.
 */

const SRC = join(import.meta.dirname, '..', '..');

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? files(path) : [path];
  });
}

const rel = (path: string) => relative(SRC, path).split(sep).join('/');

/** Where a stylesheet is allowed to define these classes, and why. */
const OWN_CLASSES_ALLOWED: Record<string, string> = {
  'components/ui/Button.module.css': 'the button itself',
  'components/ui/Badge.module.css': 'a colour of a badge, not a button',
};

const BUTTON_CLASS = /\.(primary|ghost|secondary|danger|primaryButton)(?![\w-])/;

/** The private button classes a stylesheet defines, as the selectors that name them. */
export function privateButtonSelectors(css: string): string[] {
  const source = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const found: string[] = [];
  for (const match of source.matchAll(/([^{}]+)\{/g)) {
    const selector = match[1]!.trim();
    if (selector.startsWith('@')) continue;
    for (const one of selector.split(',')) {
      if (BUTTON_CLASS.test(one)) found.push(one.trim());
    }
  }
  return found;
}

/** The private button classes a component takes from a stylesheet (`styles.primary`). */
export function privateButtonUses(source: string): string[] {
  return [...source.matchAll(/\b\w+\.(primary|ghost|secondary|danger|primaryButton)\b/g)]
    .map((match) => match[0])
    .filter((use) => /^(styles|\w*[sS]tyles)\./.test(use));
}

describe('no private button styles', () => {
  it("no stylesheet defines .primary, .ghost, .secondary or .danger but the button's own", () => {
    const found: string[] = [];
    for (const path of files(SRC).filter((one) => one.endsWith('.module.css'))) {
      if (rel(path) in OWN_CLASSES_ALLOWED) continue;
      for (const selector of privateButtonSelectors(readFileSync(path, 'utf8'))) {
        found.push(`${rel(path)} | ${selector}`);
      }
    }
    expect(found).toEqual([]);
  });

  it('no component puts one of those classes on an element', () => {
    const found: string[] = [];
    for (const path of files(SRC).filter(
      (one) => one.endsWith('.tsx') && !one.includes('.test.'),
    )) {
      for (const use of privateButtonUses(readFileSync(path, 'utf8'))) {
        found.push(`${rel(path)} | ${use}`);
      }
    }
    expect(found).toEqual([]);
  });

  it('every allowed stylesheet still exists (a stale entry is removed)', () => {
    const present = new Set(files(SRC).map(rel));
    expect(Object.keys(OWN_CLASSES_ALLOWED).filter((key) => !present.has(key))).toEqual([]);
  });

  it('sees a private button in a stylesheet and a component', () => {
    expect(
      privateButtonSelectors(
        '.row .primary:hover, .ghost { color: red } @media (x) { .danger {} }',
      ),
    ).toEqual(['.row .primary:hover', '.ghost', '.danger']);
    expect(privateButtonSelectors('.primaryAction { color: red } .panel { color: blue }')).toEqual(
      [],
    );
    expect(privateButtonUses('<button className={styles.primary}>')).toEqual(['styles.primary']);
    expect(privateButtonUses('<Button variant="primary">')).toEqual([]);
  });
});

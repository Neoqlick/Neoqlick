import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { describe, expect, it } from 'vitest';

/*
 * Buttons keep their own width ("Buttons" in "Brand and tokens" of the architecture). Two checks
 * read the source: no stylesheet makes a button, or the row of actions it sits in, stretch to its
 * container, and only the one-action cards of the sign-in and sign-up pages pass `block`. The
 * allow-lists below are the permitted cases; adding to one is a decision, with its reason.
 */

const SRC = join(import.meta.dirname, '..', '..');

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? files(path) : [path];
  });
}

const rel = (path: string) => relative(SRC, path).split(sep).join('/');

type Finding = { selector: string; declaration: string; media: string };

/** Selectors that style a button or the row of actions around it. */
const BUTTONISH =
  /button|btn|submit|actions?\b|cta\b|primary|secondary|ghost|danger|pill|\.next\b|\.send\b/i;

/** What stretches a box to its container (as a declaration `property: value`). */
function isStretch(property: string, value: string): boolean {
  const v = value.trim().toLowerCase();
  if (property === 'width' || property === 'inline-size') return v === '100%';
  if (property === 'flex-basis') return v === '100%';
  if (property === 'align-self' || property === 'justify-self' || property === 'align-items')
    return v === 'stretch';
  if (property === 'flex') return /^1(\s|$)/.test(v) || /^\d+\s+\d+\s+100%/.test(v);
  if (property === 'flex-grow') return v === '1';
  return false;
}

/**
 * The stretching declarations of a stylesheet whose selector looks like a button's (or of every
 * selector, for the button stylesheet itself).
 */
export function stretching(css: string, everySelector = false): Finding[] {
  const source = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const found: Finding[] = [];
  const stack: string[] = [];
  let buffer = '';
  for (const char of source) {
    if (char === '{') {
      stack.push(buffer.trim().replace(/\s+/g, ' '));
      buffer = '';
    } else if (char === '}') {
      const selector = stack.pop() ?? '';
      const ats = stack.filter((entry) => entry.startsWith('@'));
      if (!selector.startsWith('@') && !ats.some((at) => /^@(keyframes|font-face)/.test(at))) {
        const selectors = selector.split(',').map((one) => one.trim());
        if (everySelector || selectors.some((one) => BUTTONISH.test(one))) {
          for (const declaration of buffer.split(';')) {
            const [property, ...rest] = declaration.split(':');
            if (
              property &&
              rest.length &&
              isStretch(property.trim().toLowerCase(), rest.join(':'))
            ) {
              found.push({
                selector,
                declaration: `${property.trim()}: ${rest.join(':').trim()}`,
                media: ats.join(' '),
              });
            }
          }
        }
      }
      buffer = '';
    } else {
      buffer += char;
    }
  }
  return found;
}

/**
 * The stretching rules that stay, each with why. A key is `file | selector | declaration`; the
 * media condition is given when the rule only holds there.
 */
const ALLOWED: Record<string, string> = {
  'components/cruising/Cruising.module.css | button.marker | width: 100%':
    'a map pin fills the box of its Leaflet icon, it is not a button of the page',
  'components/swipe/composer/Composer.module.css | .sheetFooter .primary | width: 100%':
    "the Flash composer's own button set; it moves to Button in its own change",
  "components/ui/FilterBar.module.css | .bar > div:not(.actions), .bar > div:has(input[type='search']) | flex: 1 1 100%":
    'the fields of a filter bar take the row on a phone; its actions are not in the selector',
};

describe('no stylesheet stretches a button', () => {
  const unlisted: string[] = [];
  for (const path of files(SRC).filter((one) => one.endsWith('.css'))) {
    if (rel(path) === 'components/ui/Button.module.css') continue;
    for (const finding of stretching(readFileSync(path, 'utf8'))) {
      const key = `${rel(path)} | ${finding.selector.replace(/\s*,\s*/g, ', ')} | ${finding.declaration}`;
      if (!(key in ALLOWED)) unlisted.push(`${key}${finding.media ? `  [${finding.media}]` : ''}`);
    }
  }

  it('has no width: 100%, stretch or flex: 1 on a button class or an actions row', () => {
    expect(unlisted).toEqual([]);
  });

  it('keeps block under 30 rem and menuRow always, and nothing else in Button.module.css', () => {
    const findings = stretching(
      readFileSync(join(SRC, 'components/ui/Button.module.css'), 'utf8'),
      true,
    );
    expect(findings).toEqual([
      { selector: '.block', declaration: 'width: 100%', media: '@media (max-width: 30rem)' },
      { selector: '.menuRow', declaration: 'width: 100%', media: '' },
    ]);
  });

  it('every allowed rule still exists (a stale entry is removed)', () => {
    const present = new Set<string>();
    for (const path of files(SRC).filter((one) => one.endsWith('.css'))) {
      for (const finding of stretching(readFileSync(path, 'utf8'))) {
        present.add(
          `${rel(path)} | ${finding.selector.replace(/\s*,\s*/g, ', ')} | ${finding.declaration}`,
        );
      }
    }
    const stale = Object.keys(ALLOWED).filter((key) => !present.has(key));
    expect(stale).toEqual([]);
  });
});

describe('the stretch detector', () => {
  it('finds a button or an actions row that fills its container', () => {
    expect(
      stretching(
        '@media (max-width: 30rem) { .actions { align-items: stretch; flex: 1 1 100%; } }\n' +
          '.form > button { justify-self: stretch; }\n' +
          '.save { width: 100%; }\n' +
          '.submitButton { inline-size: 100%; }\n',
      ).map((f) => `${f.selector} | ${f.declaration}`),
    ).toEqual([
      '.actions | align-items: stretch',
      '.actions | flex: 1 1 100%',
      '.form > button | justify-self: stretch',
      '.submitButton | inline-size: 100%',
    ]);
  });

  it('leaves a button at its own width alone', () => {
    expect(
      stretching(
        '.form > button { justify-self: start; }\n' +
          '.actions { display: flex; flex-wrap: wrap; align-items: center; }\n' +
          '.image { width: 100%; }\n' +
          '@keyframes pulse { from { width: 100%; } }\n',
      ),
    ).toEqual([]);
  });
});

/** The files that pass `block` to a button: the one-action cards of sign-in and sign-up. */
const BLOCK_ALLOWED = [
  'app/[locale]/auth/failed/page.tsx',
  'app/[locale]/confirm-email/page.tsx',
  'app/[locale]/forgot-password/page.tsx',
  'app/[locale]/login/page.tsx',
  'app/[locale]/login/verify/page.tsx',
  'app/[locale]/register/confirm/page.tsx',
  'app/[locale]/register/page.tsx',
  'app/[locale]/reset-password/page.tsx',
  'components/app/PasskeySignIn.tsx',
];

/** A `block` prop on a Button or SubmitButton, or `block` in the options of buttonClassName. */
export function passesBlock(source: string): boolean {
  return (
    /<(?:SubmitButton|Button)\b[^<>]*?\sblock\b(?!\s*=\s*\{\s*false)/.test(source) ||
    /buttonClassName\(\{[^}]*\bblock\b/.test(source)
  );
}

describe('block is for the one-action cards only', () => {
  it('is passed by no file outside the allow-list', () => {
    const using = files(SRC)
      .filter((path) => /\.tsx?$/.test(path) && !path.includes('.test.'))
      // The button itself takes the prop and passes it on.
      .filter(
        (path) => !/components\/ui\/(Button|SubmitButton|buttonStyles)\.tsx?$/.test(rel(path)),
      )
      .filter((path) => passesBlock(readFileSync(path, 'utf8')))
      .map(rel)
      .sort();
    expect(using).toEqual([...BLOCK_ALLOWED].sort());
  });

  it('spots the prop on a button and in buttonClassName', () => {
    expect(passesBlock('<SubmitButton block pendingLabel={t("x")}>')).toBe(true);
    expect(passesBlock('<Button variant="secondary" block onClick={go}>')).toBe(true);
    expect(passesBlock('buttonClassName({ block: true })')).toBe(true);
    expect(passesBlock('<SubmitButton size="sm" pendingLabel={t("x")}>')).toBe(false);
    expect(passesBlock('item.scrollIntoView({ block: "nearest" })')).toBe(false);
  });
});

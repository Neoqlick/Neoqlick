import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BRAND_COLORS } from '@/lib/brand';

/**
 * Every colour, size, radius, shadow, layer and duration of the stylesheets comes from
 * `tokens.css`. The tests read the sources as text: a literal that slips back in, or a token that
 * nothing uses any more, fails here.
 */
const SRC = join(import.meta.dirname, '..');

type Source = { name: string; text: string };

function sources(accept: (name: string) => boolean): Source[] {
  const walk = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) return walk(path);
      return accept(entry.name) ? [path] : [];
    });
  return walk(SRC).map((path) => ({
    name: relative(SRC, path).split(sep).join('/'),
    text: readFileSync(path, 'utf8'),
  }));
}

const stripComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '');

const TOKENS = readFileSync(join(SRC, 'styles', 'tokens.css'), 'utf8');
const SHEETS = sources((name) => name.endsWith('.css'))
  .filter(({ name }) => name !== 'styles/tokens.css')
  .map(({ name, text }) => ({ name, text: stripComments(text) }));
const CODE = sources((name) => /\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name));

/** The value of every `property: value;` declaration in the sheets, with where it is. */
function declarations(property: RegExp): { at: string; value: string }[] {
  return SHEETS.flatMap(({ name, text }) =>
    [...text.matchAll(new RegExp(`(?:^|[;{\\s])(${property.source})\\s*:\\s*([^;{}]+)`, 'g'))].map(
      (match) => ({ at: `${name}: ${match[1]}`, value: match[2]!.trim() }),
    ),
  );
}

/** The value of a token in `tokens.css`. */
function tokenValue(name: string): string {
  const match = new RegExp(`${name}:\\s*([^;]+);`).exec(stripComments(TOKENS));
  if (!match) throw new Error(`${name} is not in tokens.css`);
  return match[1]!.trim();
}

/** The brand constants, and pixel work on a canvas (flattening on black, a known probe colour). */
const LITERAL_COLOURS_OK = [
  'lib/brand.ts',
  'lib/flash-composer/photo-io.ts',
  // The text colours of a Flash and the shades the overlay is drawn with: a canvas has no CSS
  // variables, so the values live here and a test pins each to a token of tokens.css.
  'lib/flash-composer/elements.ts',
  'lib/flash-composer/blocks.ts',
];

describe('colours', () => {
  it('are never a literal in a stylesheet', () => {
    const found = SHEETS.flatMap(({ name, text }) =>
      text
        .split(/\r?\n/)
        .map((line, index) => ({ line: line.trim(), at: `${name}:${index + 1}` }))
        .filter(({ line }) => /#[0-9a-f]{3,8}\b|\b(rgb|hsl)a?\(/i.test(line))
        .map(({ at, line }) => `${at} ${line}`),
    );
    expect(found).toEqual([]);
  });

  it('are never a literal in a component, a page or a helper, but for the brand constants', () => {
    const found = CODE.filter(({ name }) => !LITERAL_COLOURS_OK.includes(name)).flatMap(
      ({ name, text }) =>
        text
          .split(/\r?\n/)
          .map((line, index) => ({ line: line.trim(), at: `${name}:${index + 1}` }))
          .filter(({ line }) => !line.startsWith('//') && !line.startsWith('*'))
          .filter(({ line }) => /['"`]#[0-9a-f]{3,8}['"`]|\b(rgb|hsl)a?\(/i.test(line))
          .map(({ at, line }) => `${at} ${line}`),
    );
    expect(found).toEqual([]);
  });

  it('are the same in the brand constants as in tokens.css', () => {
    const tokens = {
      violet: '--color-brand',
      lavender: '--color-brand-light',
      coral: '--color-accent',
      grape: '--color-grape',
      night: '--color-night',
      ink: '--color-ink',
      white: '--color-white',
      mutedOnInk: '--color-muted-on-ink',
    } as const;
    for (const [key, name] of Object.entries(tokens)) {
      expect(BRAND_COLORS[key as keyof typeof BRAND_COLORS], name).toBe(
        tokenValue(name).toLowerCase(),
      );
    }
  });
});

describe('layers', () => {
  it('are a z-index token, never a number', () => {
    const found = declarations(/z-index/).filter(
      ({ value }) => !/^var\(--z-[a-z-]+\)$/.test(value),
    );
    expect(found).toEqual([]);
  });
});

describe('sizes', () => {
  it('of text are a token (or relative to the text around, or computed from a token)', () => {
    const found = declarations(/font-size/).filter(
      ({ value }) => !/^(var\(--[\w-]+\)|inherit|\d*\.?\d+(em|%))$|^calc\(.*var\(/.test(value),
    );
    expect(found).toEqual([]);
  });

  it('of a gap or a space that sits on the scale are the scale token', () => {
    const scale = [...stripComments(TOKENS).matchAll(/--space-\d+:\s*([\d.]+rem);/g)].map(
      (match) => match[1]!,
    );
    expect(scale.length).toBeGreaterThan(5);
    const found = declarations(/padding[\w-]*|margin[\w-]*|gap|row-gap|column-gap/).filter(
      ({ value }) =>
        !/\b(calc|clamp|min|max)\(/.test(value) &&
        value.split(/\s+/).some((part) => scale.includes(part)),
    );
    expect(found).toEqual([]);
  });

  it('of a radius are a token, a circle or nothing', () => {
    const found = declarations(/border(?:-[a-z]+){0,2}-radius/).filter(
      ({ value }) =>
        !value.split(/\s+/).every((part) => /^(var\(--[\w-]+\)|50%|0|inherit|0px)$/.test(part)),
    );
    expect(found).toEqual([]);
  });
});

describe('elevation', () => {
  it('is a shadow or a ring token, or none', () => {
    const found = declarations(/box-shadow|text-shadow/).filter(
      ({ value }) => !/^(var\(--[\w-]+\)|none|inherit)$/.test(value),
    );
    expect(found).toEqual([]);
  });
});

describe('durations', () => {
  const LITERAL = /(?<![\w.-])\d*\.?\d+m?s\b/g;

  it('of a transition are a token (but for the reduced-motion reset)', () => {
    const found = declarations(/transition(?:-duration|-delay)?/)
      .filter(({ value }) => !/!important/.test(value))
      .filter(({ value }) => [...value.matchAll(LITERAL)].some((match) => match[0] !== '0s'));
    expect(found).toEqual([]);
  });

  it('that two animations share are a token', () => {
    const seen = new Map<string, string[]>();
    for (const { at, value } of declarations(/animation(?:-duration)?/)) {
      if (/!important/.test(value)) continue;
      // A duration and a delay of the same length in one declaration are one use.
      for (const duration of new Set([...value.matchAll(LITERAL)].map((match) => match[0]))) {
        seen.set(duration, [...(seen.get(duration) ?? []), at]);
      }
    }
    const shared = [...seen].filter(([, places]) => places.length > 1);
    expect(shared).toEqual([]);
  });
});

describe('tokens', () => {
  const defined = [...stripComments(TOKENS).matchAll(/^\s*(--[\w-]+):/gm)].map(
    (match) => match[1]!,
  );
  const everything = [...SHEETS, ...CODE, { name: 'tokens', text: stripComments(TOKENS) }].map(
    ({ text }) => text,
  );

  it('are all used somewhere', () => {
    const unused = defined.filter((name) => {
      const uses = everything
        .map((text) => [...text.matchAll(new RegExp(`var\\(${name}(?![\\w-])`, 'g'))].length)
        .reduce((total, count) => total + count, 0);
      return uses === 0;
    });
    expect(unused).toEqual([]);
  });

  it('are all defined where a stylesheet uses them', () => {
    const local = new Set(
      [...SHEETS, ...CODE].flatMap(({ text }) =>
        [...text.matchAll(/(--[\w-]+)['"]?\s*:/g)].map((match) => match[1]!),
      ),
    );
    const known = new Set([...defined, ...local]);
    const undefinedUses = SHEETS.flatMap(({ name, text }) =>
      [...text.matchAll(/var\((--[\w-]+)\s*\)/g)]
        .map((match) => match[1]!)
        .filter((token) => !known.has(token) && !token.startsWith('--font-'))
        .map((token) => `${name}: ${token}`),
    );
    expect(undefinedUses).toEqual([]);
  });
});

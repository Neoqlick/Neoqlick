import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const css = readFileSync(join(process.cwd(), 'src/styles/tokens.css'), 'utf8');

/** The declarations between the braces that follow `selector` (no nested braces inside). */
function block(selector: string): string {
  const start = css.indexOf(`${selector} {`);
  if (start < 0) throw new Error(`block ${selector} not found`);
  const open = css.indexOf('{', start);
  return css.slice(open + 1, css.indexOf('}', open));
}

const LIGHT = block(':root');

function token(name: string): string {
  const match = new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{6})`).exec(LIGHT);
  if (match) return match[1]!;
  throw new Error(`token ${name} not found`);
}

function luminance(hex: string): number {
  const channels = [1, 3, 5].map((index) => {
    const value = parseInt(hex.slice(index, index + 2), 16) / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * channels[0]! + 0.7152 * channels[1]! + 0.0722 * channels[2]!;
}

export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].toSorted((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}

const WHITE = '#ffffff';

/** [foreground, background, minimum ratio]: 4.5 for text, 3 for large text and icons. */
const PAIRS: [string, string, number][] = [
  ['color-brand', WHITE, 4.5],
  [WHITE, 'color-brand', 4.5],
  ['color-brand-dark', WHITE, 4.5],
  ['color-brand-dark', 'color-blush', 4.5],
  ['color-brand', 'color-blush', 4.5],
  ['color-ink', WHITE, 4.5],
  ['color-ink', 'color-blush', 4.5],
  ['color-slate', WHITE, 4.5],
  ['color-slate', 'color-blush', 4.5],
  ['color-ink', 'color-accent', 4.5],
  ['color-brand-light', 'color-night', 4.5],
  [WHITE, 'color-night', 4.5],
  ['color-muted-on-ink', 'color-night', 4.5],
  ['color-accent-soft', 'color-brand', 3], // large hero text only
  [WHITE, 'color-ink', 4.5],
  [WHITE, 'color-danger', 4.5], // solid danger buttons
  [WHITE, 'color-danger-hover', 4.5],
];

describe('Brand tokens contrast (WCAG AA)', () => {
  it.each(PAIRS)('%s on %s is at least %s:1', (fg, bg, minimum) => {
    const foreground = fg.startsWith('#') ? fg : token(fg);
    const background = bg.startsWith('#') ? bg : token(bg);
    expect(contrast(foreground, background)).toBeGreaterThanOrEqual(minimum);
  });
});

const SURFACES = ['surface', 'surface-raised', 'surface-soft', 'surface-app', 'field'];
const STATES = ['success', 'danger', 'warning', 'info'];

/** Semantic pairs in the light theme. */
const SEMANTIC: [string, string, number][] = [
  ...SURFACES.flatMap((surface): [string, string, number][] => [
    ['text', surface, 4.5],
    ['text-muted', surface, 4.5],
    ['link', surface, 4.5],
    ['link-strong', surface, 4.5],
    ['focus', surface, 3],
  ]),
  ['text-placeholder', 'field', 4.5], // hints in a field
  ['accent-text', 'surface', 3],
  ['accent-text', 'surface-raised', 3],
  ['accent-text', 'surface-soft', 3],
  ['on-inverse', 'inverse', 4.5],
  ['line-strong', 'surface', 1.3],
  ...STATES.flatMap((state): [string, string, number][] => [
    [state, `${state}-bg`, 4.5],
    [state, 'surface', 4.5],
    [state, 'surface-raised', 4.5],
    [state, 'surface-app', 4.5],
    [state, 'surface-soft', 4.5],
  ]),
  ['danger', 'danger-field', 4.5],
];

describe('Semantic tokens contrast, light theme', () => {
  it.each(SEMANTIC)('%s on %s is at least %s:1', (fg, bg, minimum) => {
    expect(contrast(token(fg), token(bg))).toBeGreaterThanOrEqual(minimum);
  });
});

describe('Light-only theme', () => {
  it('keeps the light surface and text tokens and declares no dark theme rules', () => {
    expect(token('surface')).toBe('#ffffff');
    expect(token('surface-soft')).toBe(token('color-blush'));
    expect(token('text')).toBe(token('color-ink'));
    expect(token('text-muted')).toBe(token('color-slate'));
    expect(token('link')).toBe(token('color-brand'));
    expect(token('link-strong')).toBe(token('color-brand-dark'));
    expect(token('surface-app')).toBe('#f8f6f9');
    expect(token('line')).toBe('#eee8ef');
    expect(token('line-strong')).toBe('#e4dee6');
    expect(css).not.toContain('prefers-color-scheme: dark');
    expect(css).not.toContain("data-theme='dark'");
    expect(css).not.toContain('color-scheme: dark');
  });
});

/** Every stylesheet but tokens.css, with its comments stripped. */
function stylesheets(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return stylesheets(path);
    return entry.name.endsWith('.css') && entry.name !== 'tokens.css' ? [path] : [];
  });
}

/** A `var(--name)` that ends in a plain hex colour in tokens.css, or null (a gradient, a mix). */
function colourOf(value: string): string | null {
  let current = value.trim();
  for (let depth = 0; depth < 8; depth += 1) {
    const reference = /^var\((--[\w-]+)\)$/.exec(current);
    if (!reference) break;
    const next = new RegExp(`${reference[1]}:\\s*([^;]+);`).exec(css);
    if (!next) return null;
    current = next[1]!.trim();
  }
  return /^#[0-9a-fA-F]{6}$/.test(current) ? current : null;
}

describe('Contrast of the pairs the stylesheets use', () => {
  // A rule that sets both `color` and `background` from tokens: that pair is on screen.
  const pairs = new Map<string, string>();
  for (const path of stylesheets(join(process.cwd(), 'src'))) {
    const sheet = readFileSync(path, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    for (const rule of sheet.matchAll(/\{([^{}]*)\}/g)) {
      const foreground = /(?:^|[;\s])color:\s*(var\(--[\w-]+\))/.exec(rule[1]!)?.[1];
      const background = /background(?:-color)?:\s*(var\(--[\w-]+\))/.exec(rule[1]!)?.[1];
      if (foreground && background) pairs.set(`${foreground} on ${background}`, path);
    }
  }

  it('finds the pairs', () => {
    expect(pairs.size).toBeGreaterThan(30);
  });

  it('are all at least 4.5:1, the AA ratio for text', () => {
    const failing = [...pairs]
      .map(([pair]) => pair.split(' on '))
      .map(([foreground, background]) => ({
        pair: `${foreground} on ${background}`,
        a: colourOf(foreground!),
        b: colourOf(background!),
      }))
      .filter(({ a, b }) => a && b)
      .map(({ pair, a, b }) => ({ pair, ratio: contrast(a!, b!) }))
      .filter(({ ratio }) => ratio < 4.5)
      .map(({ pair, ratio }) => `${pair}: ${ratio.toFixed(2)}`);
    expect(failing).toEqual([]);
  });
});

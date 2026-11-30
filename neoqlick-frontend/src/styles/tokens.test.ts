import { readFileSync } from 'node:fs';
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
const DARK = block(":root[data-theme='dark']");
const SYSTEM_DARK = block(":root:not([data-theme='light']):not([data-theme='dark'])");

type Scheme = 'light' | 'dark';

function token(name: string, scheme: Scheme = 'light'): string {
  // Brand colours are the same in both themes: they are only declared once.
  const scopes = scheme === 'dark' ? [DARK, LIGHT] : [LIGHT];
  for (const scope of scopes) {
    const match = new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{6})`).exec(scope);
    if (match) return match[1]!;
  }
  throw new Error(`token ${name} not found (${scheme})`);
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
  ['color-brand-light', 'color-night-card', 4.5],
  [WHITE, 'color-night', 4.5],
  ['color-muted-on-ink', 'color-night', 4.5],
  ['color-muted-on-ink', 'color-night-card', 4.5],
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

/** Semantic pairs, checked in both themes. */
const SEMANTIC: [string, string, number][] = [
  ...SURFACES.flatMap((surface): [string, string, number][] => [
    ['text', surface, 4.5],
    ['text-muted', surface, 4.5],
    ['link', surface, 4.5],
    ['link-strong', surface, 4.5],
    ['focus', surface, 3],
  ]),
  ['text-placeholder', 'field', 3], // hints in a field
  ['accent-text', 'surface', 3],
  ['accent-text', 'surface-raised', 3],
  ['accent-text', 'surface-soft', 3],
  ['on-inverse', 'inverse', 4.5],
  ['on-inverse', 'inverse-hover', 4.5],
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

describe.each<Scheme>(['light', 'dark'])('Semantic tokens contrast, %s theme', (scheme) => {
  it.each(SEMANTIC)('%s on %s is at least %s:1', (fg, bg, minimum) => {
    expect(contrast(token(fg, scheme), token(bg, scheme))).toBeGreaterThanOrEqual(minimum);
  });
});

describe('Themes', () => {
  it('keeps the light values the look had before the dark theme', () => {
    expect(token('surface')).toBe('#ffffff');
    expect(token('surface-soft')).toBe(token('color-blush'));
    expect(token('text')).toBe(token('color-ink'));
    expect(token('text-muted')).toBe(token('color-slate'));
    expect(token('link')).toBe(token('color-brand'));
    expect(token('link-strong')).toBe(token('color-brand-dark'));
    expect(token('surface-app')).toBe('#f8f6f9');
    expect(token('line')).toBe('#eee8ef');
    expect(token('line-strong')).toBe('#e4dee6');
  });

  it('sets the dark surfaces over the night colours', () => {
    expect(token('surface', 'dark')).toBe(token('color-night'));
    expect(token('surface-raised', 'dark')).toBe(token('color-night-card'));
    expect(token('line', 'dark')).toBe(token('color-night-line'));
  });

  it('declares every semantic token in the dark theme too', () => {
    const names = (scope: string) =>
      [...scope.matchAll(/^\s*--([a-z-]+):/gm)].map((match) => match[1]!);
    const semantic = names(LIGHT.slice(LIGHT.indexOf('color-scheme')))
      // Layout, type and motion tokens do not change with the theme.
      .filter(
        (name) =>
          !/^(font-|text-(display|h|lead|body|ui|sm|meta|xs)|space|radius|wrap|gutter|measure|form|narrow|header|transition|shadow-marker|brand-symbol)/.test(
            name,
          ),
      );
    const dark = new Set(names(DARK));
    expect(semantic.filter((name) => !dark.has(name))).toEqual([]);
  });

  it('follows the system with the same values as the explicit dark theme', () => {
    expect(SYSTEM_DARK.replace(/\s+/g, ' ').trim()).toBe(DARK.replace(/\s+/g, ' ').trim());
  });
});

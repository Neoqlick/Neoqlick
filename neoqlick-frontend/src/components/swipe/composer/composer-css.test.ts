import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { luminance } from '@/lib/flash-composer/blocks';

const css = readFileSync(join(import.meta.dirname, 'Composer.module.css'), 'utf8').replace(
  /\/\*[\s\S]*?\*\//g,
  '',
);
const tokens = readFileSync(join(import.meta.dirname, '../../../styles/tokens.css'), 'utf8');

const token = (name: string): string => {
  const match = new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{6})`).exec(tokens);
  if (!match) throw new Error(`--${name} is not a plain colour in tokens.css`);
  return match[1]!;
};

/** The declarations of the rule with exactly this selector. */
function rule(selector: string): Record<string, string> {
  const escaped = selector.replace(/[.[\]'()]/g, '\\$&');
  const match = new RegExp(`(?:^|\\})\\s*${escaped}\\s*\\{([^}]*)\\}`, 'm').exec(css);
  if (!match) throw new Error(`no rule for ${selector}`);
  return Object.fromEntries(
    match[1]!
      .split(';')
      .map((line) => line.split(/:(.*)/s).map((part) => part.trim()))
      .filter(([name, value]) => name && value)
      .map(([name, value]) => [name, value]),
  ) as Record<string, string>;
}

const colour = (value: string | undefined, fallback: string): string => {
  if (value === undefined || value === 'transparent') return fallback;
  const named = /^var\(--([\w-]+)\)$/.exec(value);
  // A mix or a literal cannot be measured here: it has to be a token, or the test says so.
  if (!named) throw new Error(`${value} is not a plain token colour`);
  return token(named[1]!);
};

const contrast = (a: string, b: string): number => {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light! + 0.05) / (dark! + 0.05);
};

describe('the time choices of the tray', () => {
  const base = rule('.timeChoice');
  const tray = token('color-night');

  it.each(['plain', 'pill', 'mono'])('%s is readable: at least 4.5 to 1', (style) => {
    const own = rule(`.timeChoice[data-style='${style}']`);
    const background = colour(own.background ?? base.background, tray);
    const text = colour(own.color ?? base.color, '#ffffff');
    expect(contrast(text, background), `${style}: ${text} on ${background}`).toBeGreaterThanOrEqual(
      4.5,
    );
  });
});

describe('the hit area of an element', () => {
  it('is at least 44 px across on the screen, however small the element is scaled', () => {
    const inset = rule('.element::before').inset ?? '';
    // 14 px around it, or enough to make 44 px: a side never gets less than 22 px minus half of itself.
    expect(inset.replace(/\s+/g, '')).toBe(
      'min(calc(-14px*var(--inverse-scale,1)),calc(50%-22px*var(--inverse-scale,1)))',
    );
  });
});

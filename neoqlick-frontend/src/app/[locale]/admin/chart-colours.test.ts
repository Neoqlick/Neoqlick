import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = process.cwd();
const tokens = readFileSync(join(root, 'src/styles/tokens.css'), 'utf8');

/** A token's hex colour from `:root` (`--link: #7c3aed`, or a name that points at a hex one). */
function resolve(name: string): string {
  const match = new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{6}|var\\(--([a-z-]+)\\))`).exec(tokens);
  if (!match) throw new Error(`token ${name} not found`);
  return match[2] ? resolve(match[2]) : match[1]!;
}

function luminance(hex: string): number {
  const channels = [1, 3, 5].map((index) => {
    const value = parseInt(hex.slice(index, index + 2), 16) / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * channels[0]! + 0.7152 * channels[1]! + 0.0722 * channels[2]!;
}

const onWhite = (hex: string) => 1.05 / (luminance(hex) + 0.05);

const PAGES = [
  'src/app/[locale]/admin/cruising/stats/page.tsx',
  'src/app/[locale]/admin/videochat/stats/page.tsx',
];

describe.each(PAGES)('the series colours of %s', (page) => {
  const source = readFileSync(join(root, page), 'utf8');
  const names = [...source.matchAll(/color: 'var\(--([a-z-]+)\)'/g)].map((match) => match[1]!);

  it('has series', () => {
    expect(names.length).toBeGreaterThan(0);
  });

  it.each([...new Set(names)])('%s has at least 3:1 against white', (name) => {
    expect(onWhite(resolve(name))).toBeGreaterThanOrEqual(3);
  });

  it('never uses the lavender of the dark bands', () => {
    expect(names).not.toContain('color-brand-light');
  });
});

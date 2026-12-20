import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/*
 * One card ("Brand and tokens" of the architecture): the radius, border, padding, shadow and
 * heading size of every card, panel and list row come from the `--card-*` tokens, so changing one
 * changes them all. A stylesheet that goes back to its own radius or border fails here.
 */

const SRC = join(import.meta.dirname, '..', '..');
const read = (path: string) => readFileSync(join(SRC, path), 'utf8');

/** The declarations of the first rule with this exact selector. */
export function ruleBody(css: string, selector: string): string {
  const source = css.replace(/\/\*[\s\S]*?\*\//g, '');
  for (const match of source.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (
      match[1]!
        .trim()
        .split(',')
        .some((one) => one.trim() === selector)
    )
      return match[2]!;
  }
  return '';
}

/** Every stylesheet rule that is a card, with what it must take from the tokens. */
const CARDS: [file: string, selector: string, uses: string[]][] = [
  [
    'components/ui/Card.module.css',
    '.card',
    ['--card-radius', '--card-shadow', '--card-padding-page'],
  ],
  ['components/ui/Card.module.css', '.compact', ['--card-padding']],
  ['components/ui/EmptyState.module.css', '.empty', ['--card-radius']],
  [
    'components/app/app.module.css',
    '.panel',
    ['--card-radius', '--card-border', '--card-padding', '--card-shadow'],
  ],
  [
    'components/app/MeSections.module.css',
    '.panel',
    ['--card-radius', '--card-border', '--card-padding', '--card-shadow'],
  ],
  [
    'components/adult/adult.module.css',
    '.panel',
    ['--card-radius', '--card-border', '--card-padding', '--card-shadow'],
  ],
  [
    'components/cruising/CruisingCard.module.css',
    '.card',
    ['--card-radius', '--card-border', '--card-padding', '--card-shadow'],
  ],
  ['components/account/YourProfiles.module.css', '.card', []],
  [
    'components/swipe/Swipe.module.css',
    '.matchItem',
    ['--card-radius', '--card-border', '--card-shadow'],
  ],
  [
    'components/swipe/Swipe.module.css',
    '.matchRow',
    ['--card-radius', '--card-border', '--card-shadow'],
  ],
  [
    'components/swipe/Flash.module.css',
    '.item',
    ['--card-radius', '--card-border', '--card-padding', '--card-shadow'],
  ],
  [
    'app/[locale]/account/inbox/inbox.module.css',
    '.row',
    ['--card-radius', '--card-border', '--card-shadow'],
  ],
];

describe('the card tokens', () => {
  it('are defined once, in the token sheet', () => {
    const tokens = read('styles/tokens.css');
    for (const name of [
      '--card-radius',
      '--card-border',
      '--card-padding-page',
      '--card-padding',
      '--card-gap',
      '--card-shadow',
      '--card-title-size',
    ]) {
      expect(tokens, name).toMatch(new RegExp(`${name}:`));
    }
  });

  it.each(CARDS)('%s %s takes %j from them', (file, selector, uses) => {
    const body = ruleBody(read(file), selector);
    expect(body, `${selector} is in ${file}`).not.toBe('');
    for (const name of uses) expect(body, name).toContain(`var(${name})`);
    // No radius or border of its own beside the token.
    expect(body).not.toMatch(/border-radius:\s*(var\(--radius-|\d)/);
    expect(body).not.toMatch(/border:\s*1px solid/);
  });

  it('give a heading of a card the one size', () => {
    expect(read('components/ui/Card.module.css')).toContain('var(--card-title-size)');
    expect(ruleBody(read('components/app/app.module.css'), '.panelTitle')).toContain(
      'var(--card-title-size)',
    );
    expect(ruleBody(read('components/app/MeSections.module.css'), '.panelTitle')).toContain(
      'var(--card-title-size)',
    );
  });
});

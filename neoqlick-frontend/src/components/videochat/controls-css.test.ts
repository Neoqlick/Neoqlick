import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/*
 * The strip of buttons and "Tap to hear" were measured in a browser at 320x568, 390x844, 568x320 and
 * 844x390 in the seven languages: nothing cut, and sideways the column stays 80 px wide. What made
 * it so is pinned here as text, as the stylesheets of this folder are not run in unit tests.
 */
const css = readFileSync(join(import.meta.dirname, 'VideochatRoom.module.css'), 'utf8');
const rule = (selector: string) =>
  new RegExp(`(?:^|\\n)${selector.replace(/[.]/g, '\\.')} \\{([^}]*)\\}`).exec(css)?.[1] ?? '';

describe('the strip of buttons', () => {
  it('wraps instead of cutting a button off on a narrow screen', () => {
    expect(rule('.controls')).toMatch(/flex-wrap:\s*wrap/);
  });

  it('gives "Tap to hear" its own width (a flex button squeezes the words to nothing) and lets it wrap', () => {
    const hear = rule('.controls .hear');
    expect(hear).toMatch(/display:\s*block/);
    expect(hear).toMatch(/width:\s*auto/);
    expect(hear).toMatch(/white-space:\s*normal/);
  });

  it('sideways keeps the column as wide as its round buttons', () => {
    expect(css).toMatch(/\.immersive \.controls \.hear \{[^}]*max-width:\s*3\.5rem/);
    expect(css).toMatch(/\.immersive \.controls \{[^}]*flex-direction:\s*column/);
  });
});

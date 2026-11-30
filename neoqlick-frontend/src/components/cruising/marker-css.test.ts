import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const css = readFileSync(
  join(process.cwd(), 'src/components/cruising/Cruising.module.css'),
  'utf8',
);

/** The declarations of the first rule whose selector is exactly `selector`. */
function rule(selector: string): string {
  const start = css.indexOf(`\n${selector} {`);
  if (start < 0) throw new Error(`rule ${selector} not found`);
  return css.slice(start, css.indexOf('}', start));
}

describe('map markers', () => {
  it('sets only display on `div.marker`, so it cannot beat the type colours', () => {
    const declarations = rule('div.marker')
      .split('{')[1]!
      .split(';')
      .map((line) => line.trim().split(':')[0]!.trim())
      .filter(Boolean);
    expect(declarations).toEqual(['display']);
    expect(rule('button.marker')).not.toContain('background');
  });

  it('gives every type its colour on a single-class rule, after the base marker', () => {
    expect(rule('.marker,\n.legendMark')).toContain('background: var(--color-slate)');
    for (const type of ['BEACH', 'PARK', 'FOREST', 'REST_AREA', 'SAUNA', 'BAR_CLUB', 'CINEMA']) {
      expect(css.indexOf(`\n.marker${type} {`)).toBeGreaterThan(css.indexOf('\n.marker,\n'));
    }
  });
});

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const css = (file: string) => readFileSync(file, 'utf8').replaceAll(String.fromCharCode(13), '');

describe('boxes on touch', () => {
  const field = css('src/components/ui/Field.module.css');
  const touch = field.slice(field.indexOf('@media (pointer: coarse)'));

  it('give a 44 px line to touch, the label along the whole line', () => {
    expect(touch).toContain('.checkboxRow > .label {');
    expect(touch).toContain('flex: 1;');
    // The text's own line and the two paddings: 1.5rem + 1.3rem is over 44 px.
    expect(touch).toContain('padding-block: 0.65rem;');
  });

  it('keep the box the size of a box', () => {
    expect(touch).toContain('.checkboxRow > .checkbox {');
    expect(touch).toContain('width: 1.5rem;');
    expect(css('src/components/app/MeSections.module.css')).not.toContain("input[type='checkbox']");
  });
});

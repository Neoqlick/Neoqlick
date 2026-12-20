import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ChoiceRow } from './ChoiceRow';
import { Checkbox } from './Field';

/** The markup with CSS Modules' hashed names (`_row_1a2b3c`) back to the source's (`row`). */
const render = (element: Parameters<typeof renderToStaticMarkup>[0]) =>
  renderToStaticMarkup(element).replace(/_([a-zA-Z]+)_[0-9a-f]{6}/g, '$1');

describe('ChoiceRow', () => {
  it('makes the whole row the label of its control', () => {
    const html = render(<ChoiceRow name="terms" label="I accept" />);
    expect(html).toMatch(
      /<label class="row" for="field-terms"><input[^>]*type="checkbox"[^>]*id="field-terms"[^>]*\/><span class="text">I accept<\/span><\/label>/,
    );
  });

  it('is a radio when asked, with the same row', () => {
    const html = render(<ChoiceRow kind="radio" name="access" id="a-full" label="Full" />);
    expect(html).toContain('type="radio"');
    expect(html).toContain('<label class="row" for="a-full">');
  });

  it('ties the hint, the collapsed text and the error to the control', () => {
    const html = render(
      <ChoiceRow
        name="consent"
        label="I consent"
        hint="Short hint"
        details="The long legal text"
        detailsLabel="More information"
        error="You must accept."
      />,
    );
    expect(html).toContain(
      'aria-describedby="field-consent-hint field-consent-more field-consent-error"',
    );
    expect(html).toContain('aria-invalid="true"');
    // The long text is behind a link, not dropped.
    expect(html).toMatch(/<details class="more"><summary>More information<\/summary>/);
    expect(html).toContain('The long legal text');
    expect(html).toContain('<p id="field-consent-error" class="error">You must accept.</p>');
  });

  it('leaves aria-invalid off without an error and never pre-ticks', () => {
    const html = render(<ChoiceRow name="consent" label="I consent" />);
    expect(html).not.toContain('aria-invalid');
    expect(html).not.toContain('checked');
  });

  it('is what Checkbox renders', () => {
    expect(render(<Checkbox name="x" label="X" />)).toBe(render(<ChoiceRow name="x" label="X" />));
  });

  it('is 44 px high and regular weight in its stylesheet', () => {
    const css = readFileSync('src/components/ui/ChoiceRow.module.css', 'utf8');
    const row = css.slice(css.indexOf('.row {'), css.indexOf('}', css.indexOf('.row {')));
    expect(row).toContain('min-height: 44px;');
    expect(row).toContain('font-weight: 400;');
  });
});

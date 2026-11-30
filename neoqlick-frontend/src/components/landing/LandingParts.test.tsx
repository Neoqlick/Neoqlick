import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { AdultNotice, LandingHero } from './LandingParts';

describe('AdultNotice', () => {
  it('is a plain, always-visible note with the wording and an 18+ mark', () => {
    const html = renderToStaticMarkup(
      <AdultNotice badge="18+" title="Adults only">
        Please leave.
      </AdultNotice>,
    );
    expect(html).toContain('role="note"');
    expect(html).toContain('<strong>Adults only.</strong>');
    expect(html).toContain('Please leave.');
    expect(html).toContain('18+');
    // Never collapsible or dismissible.
    expect(html).not.toMatch(/<details|<button|aria-expanded/);
  });
});

describe('LandingHero', () => {
  it('puts the text before the illustration, which is hidden from assistive tech', () => {
    const html = renderToStaticMarkup(
      <LandingHero art={<svg data-art />}>
        <p>text</p>
      </LandingHero>,
    );
    expect(html.indexOf('text')).toBeLessThan(html.indexOf('data-art'));
    expect(html).toMatch(/aria-hidden="true"[^>]*><svg data-art/);
  });
});

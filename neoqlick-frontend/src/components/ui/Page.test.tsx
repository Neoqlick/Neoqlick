import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Page, type PageWidth } from './Page';

const WIDTHS: PageWidth[] = ['card', 'narrow', 'default', 'wide'];

describe('Page', () => {
  it('names its width and keeps the caller own class and attributes', () => {
    const html = renderToStaticMarkup(
      <Page width="narrow" className="mine" aria-label="x">
        text
      </Page>,
    );
    expect(html).toMatch(/^<div /);
    expect(html).toContain('data-page="narrow"');
    expect(html).toContain('aria-label="x"');
    expect(html).toMatch(/class="[^"]*\bmine\b/);
  });

  it('is the element it is told to be, with the class of its width and no other', () => {
    for (const width of WIDTHS) {
      const html = renderToStaticMarkup(
        <Page as="section" width={width}>
          x
        </Page>,
      );
      expect(html).toMatch(/^<section /);
      expect(html).toContain(`data-page="${width}"`);
      const className = /class="([^"]*)"/.exec(html)![1]!;
      expect(className).toContain(width);
      for (const other of WIDTHS.filter((one) => one !== width)) {
        expect(className).not.toContain(other);
      }
    }
  });
});

import { readFileSync } from 'node:fs';
import type { ComponentProps } from 'react';
import { renderToStaticMarkup as renderMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { MeShell } from './MeShell';

vi.mock('@/i18n/navigation', () => ({
  Link: ({ href, children, ...props }: ComponentProps<'a'> & { href: string }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

/** The markup with CSS Modules' hashed names back to the source's. */
const render = (element: Parameters<typeof renderMarkup>[0]) =>
  renderMarkup(element).replace(/_([a-zA-Z]+)_[0-9a-f]{6}/g, '$1');

describe('the shell of "My profile"', () => {
  it('has the page’s one h1 and the content, and a single column without the card or the nav', () => {
    const html = render(
      <MeShell title="My profile" lead="How you look">
        <p>content</p>
      </MeShell>,
    );
    expect(html.match(/<h1/g)).toHaveLength(1);
    expect(html).toContain('How you look');
    expect(html).toContain('<p>content</p>');
    expect(html).toContain('class="single"');
    expect(html).not.toContain('class="side"');
    expect(html).not.toContain('<nav');
  });

  it('puts the card first, the fixed column before the content in the source order', () => {
    const html = render(
      <MeShell title="My profile" aside={<article id="card">card</article>}>
        <p id="content">content</p>
      </MeShell>,
    );
    expect(html).toContain('class="layout"');
    expect(html.indexOf('id="card"')).toBeLessThan(html.indexOf('id="content"'));
  });

  it('is a named navigation of plain links, the current one with aria-current="page"', () => {
    const html = render(
      <MeShell
        title="Privacy"
        nav={{
          label: 'Sections',
          items: [
            { href: '/swipe/me', label: 'My profile', current: false },
            { href: '/swipe/me/privacy', label: 'Privacy', current: true },
          ],
        }}
      >
        <p>content</p>
      </MeShell>,
    );
    expect(html).toContain('<nav aria-label="Sections"');
    expect(html.match(/aria-current="page"/g)).toHaveLength(1);
    expect(html).toMatch(/href="\/swipe\/me\/privacy"[^>]*aria-current="page"/);
    expect(html).toContain('href="/swipe/me"');
  });

  it('knows nothing of any app: no Cruising names, no state', () => {
    const html = render(<MeShell title="x">y</MeShell>);
    expect(html).not.toMatch(/cruising|swipe|videochat/i);
  });

  it('draws the way-back arrow as decoration: its alternative text is empty', () => {
    const css = readFileSync('src/components/app/MeShell.module.css', 'utf8');
    expect(css).toContain("content: '‹' / '';");
  });
});

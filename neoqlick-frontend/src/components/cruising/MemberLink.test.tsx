import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/i18n/navigation', () => ({
  Link: ({ href, children }: { href: string; children: string }) => (
    <a href={`/en${href}`} data-intl="true">
      {children}
    </a>
  ),
}));

import { MemberLink } from './MemberLink';

describe('MemberLink', () => {
  it('links to /username, with no language in the address', () => {
    const html = renderToStaticMarkup(<MemberLink nickname="pepe_88">pepe_88</MemberLink>);
    expect(html).toBe('<a href="/pepe_88">pepe_88</a>');
    // The router's prefetch cache would share a page between languages: it renders no prefetch.
    expect(MemberLink({ nickname: 'pepe_88' }).props.prefetch).toBe(false);
  });

  it("keeps the profile's own route for a name that equals a page address", () => {
    const html = renderToStaticMarkup(<MemberLink nickname="map">map</MemberLink>);
    expect(html).toContain('href="/en/cruising/members/map"');
  });
});

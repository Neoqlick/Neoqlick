import type { ComponentPropsWithoutRef } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/i18n/navigation', () => ({
  Link: ({ href, children }: { href: string; children: string }) => (
    <a href={`/en${href}`} data-intl="true">
      {children}
    </a>
  ),
}));

const prefetch = vi.hoisted(() => vi.fn());
vi.mock('next/link', () => ({
  default: ({
    prefetch: asked,
    ...props
  }: ComponentPropsWithoutRef<'a'> & { prefetch?: boolean }) => {
    prefetch(asked);
    return <a {...props}>{props.children}</a>;
  },
}));

import { WebappContext } from '@/i18n/webapp-context';
import { MemberLink } from './MemberLink';

describe('MemberLink', () => {
  it('links to /username, with no language in the address', () => {
    const html = renderToStaticMarkup(<MemberLink nickname="pepe_88">pepe_88</MemberLink>);
    expect(html).toBe('<a href="/pepe_88">pepe_88</a>');
    // The router's prefetch cache would share a page between languages: it renders no prefetch.
    expect(prefetch).toHaveBeenCalledWith(false);
  });

  it('is the profile’s own route on the app host, which has no short addresses', () => {
    const on = (app: string | null) =>
      renderToStaticMarkup(
        <WebappContext.Provider value={app}>
          <MemberLink nickname="Pepe_88">Pepe_88</MemberLink>
        </WebappContext.Provider>,
      );
    expect(on(null)).toContain('href="/en/cruising/members/pepe_88"');
    expect(on('cruising')).toContain('href="/pepe_88"');
  });

  it("keeps the profile's own route for a name that equals a page address", () => {
    const html = renderToStaticMarkup(<MemberLink nickname="map">map</MemberLink>);
    expect(html).toContain('href="/en/cruising/members/map"');
  });
});

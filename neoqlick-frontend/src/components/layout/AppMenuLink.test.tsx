import type { ComponentProps } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { AppMenuLink } from './AppMenuDrawer';

const seen = vi.hoisted(() => ({ props: [] as Record<string, unknown>[] }));
// The app's navigation pulls in Next.js's router, which doesn't load under Vitest.
vi.mock('@/i18n/navigation', () => ({
  usePathname: () => '/cruising/places',
  Link: ({ href, children, ...props }: ComponentProps<'a'> & { href: string }) => {
    seen.props.push(props);
    return (
      <a href={href} aria-current={props['aria-current']}>
        {children}
      </a>
    );
  },
}));

describe('AppMenuLink', () => {
  it('passes prefetch={false} on, and marks the current page', () => {
    seen.props.length = 0;
    const html = renderToStaticMarkup(
      <AppMenuLink href="/cruising/places" app="cruising" prefetch={false}>
        Places
      </AppMenuLink>,
    );
    expect(seen.props[0]).toMatchObject({ prefetch: false });
    expect(html).toContain('aria-current="page"');
  });

  it('leaves prefetching to Next.js when not asked', () => {
    seen.props.length = 0;
    renderToStaticMarkup(
      <AppMenuLink href="/cruising/map" app="cruising">
        Map
      </AppMenuLink>,
    );
    expect(seen.props[0]!.prefetch).toBeUndefined();
  });
});

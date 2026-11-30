import type { ComponentProps } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { swipeMenu } from '@/lib/app-menus';
import { SwipeTabBar } from './SwipeTabBar';

const seen = vi.hoisted(() => ({ prefetch: [] as unknown[] }));

vi.mock('next-intl/server', () => ({ getTranslations: async () => (key: string) => key }));
vi.mock('@/components/layout/AppMenuDrawer', () => ({
  AppMenuLink: ({
    href,
    prefetch,
    children,
    className,
  }: ComponentProps<'a'> & { href: string; prefetch?: boolean }) => {
    seen.prefetch.push(prefetch);
    return (
      <a
        href={href}
        className={className}
        aria-current={href === '/swipe/now' ? 'page' : undefined}
      >
        {children}
      </a>
    );
  },
}));

describe('SwipeTabBar', () => {
  it('is one labelled nav of plain links, none prefetched', async () => {
    seen.prefetch.length = 0;
    const config = swipeMenu('en', {
      signedIn: true,
      entered: true,
      social: { flash: true, now: true },
    });
    const html = renderToStaticMarkup(await SwipeTabBar({ items: config.tabs ?? [] }));
    expect(html.match(/<nav /g)).toHaveLength(1);
    expect(html).toContain('aria-label="SwipeTabs.label"');
    expect([...html.matchAll(/href="([^"]+)"/g)].map((m) => m[1])).toEqual([
      '/swipe/deck',
      '/swipe/now',
      '/swipe/create',
      '/swipe/matches',
    ]);
    expect(seen.prefetch).toEqual([false, false, false, false]);
    expect(html).toContain('aria-current="page"');
    expect(html).not.toContain('<button');
    expect(html).toContain('data-print="hide"');
  });
});

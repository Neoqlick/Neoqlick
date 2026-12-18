import type { ComponentProps, ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { AuthUser } from '@/lib/api/types';
import { cruisingMenu, swipeMenu, videochatMenu } from '@/lib/app-menus';
import { AppHeader } from './AppHeader';

const seen = vi.hoisted(() => ({ prefetch: [] as unknown[] }));

vi.mock('next-intl/server', () => ({
  getTranslations: async () => (key: string) => key,
}));
vi.mock('./AppSwitcherSlot', () => ({
  AppSwitcherSlot: (props: {
    current: string;
    user: { name: string } | null;
    fromWide?: boolean;
  }) => (
    <span
      data-switcher={props.current}
      data-user={props.user?.name ?? ''}
      data-from-wide={String(props.fromWide)}
    />
  ),
}));
vi.mock('@/components/brand/Logo', () => ({ Logo: () => <span data-logo /> }));
vi.mock('./AppMenu', () => ({
  APP_MESSAGES: { cruising: 'Cruising', swipe: 'Swipe', videochat: 'Videochat' },
  AppMenu: () => <button data-menu aria-label="menu" />,
}));
vi.mock('./AppMenuDrawer', () => ({
  AppMenuLink: ({
    href,
    prefetch,
    children,
    className,
  }: {
    href: string;
    prefetch?: boolean;
    children: ReactNode;
    className?: string;
  }) => {
    seen.prefetch.push(prefetch);
    return (
      <a href={href} className={className}>
        {children}
      </a>
    );
  },
}));
vi.mock('@/i18n/navigation', () => ({
  Link: ({ href, children }: ComponentProps<'a'> & { href: string }) => (
    <a href={href}>{children}</a>
  ),
}));

const user = { name: 'Neo' } as AuthUser;

async function header(config: ReturnType<typeof cruisingMenu>, signedIn: boolean) {
  seen.prefetch.length = 0;
  return renderToStaticMarkup(
    await AppHeader({
      app: 'cruising',
      locale: 'en',
      config,
      user: signedIn ? user : null,
      adult: true,
    }),
  );
}

const hrefs = (html: string) => [...html.matchAll(/<a href="([^"]+)"/g)].map((m) => m[1]);

describe('AppHeader', () => {
  it('lists the main links in a labelled nav, none of them prefetched', async () => {
    const html = await header(cruisingMenu('en', { signedIn: true, entered: true }), true);
    expect(html).toContain('<nav class="');
    expect(html).toContain('aria-label="AppMenu.mainLabel"');
    expect(hrefs(html)).toEqual([
      '/cruising/map',
      '/cruising/places',
      '/cruising/meetups',
      '/cruising/messages',
    ]);
    expect(seen.prefetch).toEqual([false, false, false, false]);
  });

  it('never offers signing in or up, signed out or in', async () => {
    const config = cruisingMenu('en', { signedIn: false });
    for (const signedIn of [false, true]) {
      const html = await header(config, signedIn);
      expect(html).not.toContain(config.signInHref);
      expect(html).not.toContain(config.registerHref);
    }
  });

  it('has no nav when the app has no main links (a visitor of Swipe)', async () => {
    const html = await header(swipeMenu('en', { signedIn: false }), false);
    expect(html).not.toContain('<nav');
    expect(html).toContain('data-menu');
  });

  it('has the app switcher before the drawer button, from 64rem, for the page’s own session', async () => {
    for (const signedIn of [false, true]) {
      const html = await header(cruisingMenu('en', { signedIn }), signedIn);
      expect(html).toContain(`data-switcher="cruising" data-user="${signedIn ? 'Neo' : ''}"`);
      expect(html).toContain('data-from-wide="true"');
      expect(html.indexOf('data-switcher')).toBeLessThan(html.indexOf('data-menu'));
    }
  });

  it('keeps the drawer button and the app badge', async () => {
    const html = await header(videochatMenu('en', { signedIn: false }), false);
    expect(html).toContain('data-menu');
    expect(html).toContain('Cruising.adultBadge');
  });
});

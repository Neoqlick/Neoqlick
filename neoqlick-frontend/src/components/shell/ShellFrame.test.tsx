import type { ReactElement, ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthUser } from '@/lib/api/types';

const api = vi.hoisted(() => ({
  apps: [] as { app: string }[] | null,
  unread: 5 as number | null,
  chats: 2 as number | null,
}));
const menu = vi.hoisted(() => ({ props: null as Record<string, unknown> | null }));
const orFail = <T,>(value: T | null): Promise<T> =>
  value === null ? Promise.reject(new Error('down')) : Promise.resolve(value);
vi.mock('@/lib/api/switcher', () => ({
  appsOnce: () => orFail(api.apps && { items: api.apps }),
  unreadOnce: () => orFail(api.unread === null ? null : { total: api.unread }),
}));
vi.mock('@/lib/shell-request', () => ({ chatsUnreadOnce: () => orFail(api.chats) }));
vi.mock('@/lib/env', () => ({
  env: { SITE_URL: 'https://neoqlick.com' },
  legalOwner: { name: 'N' },
}));
vi.mock('next-intl/server', () => ({ getTranslations: async () => (key: string) => key }));
vi.mock('@/i18n/ClientMessages', () => ({
  ClientMessages: ({ children }: { children: ReactNode }) => children,
}));
vi.mock('@/components/brand/Logo', () => ({ Logo: () => <i>logo</i> }));
vi.mock('@/components/layout/AppMenu', () => ({
  AppMenu: (props: Record<string, unknown>) => {
    menu.props = props;
    return <button type="button">menu</button>;
  },
}));
vi.mock('@/components/notifications/NotificationBell', () => ({
  NotificationBell: (props: { href: string; initial: number; endpoint: string }) => (
    <a data-bell={props.initial} data-endpoint={props.endpoint} href={props.href}>
      bell
    </a>
  ),
}));
vi.mock('./ShellBar', () => ({
  ShellBar: (props: object) => <nav data-bar={JSON.stringify(props)} />,
}));

import { bellApp, ShellFrame } from './ShellFrame';

const user = { id: 'u-1', name: 'Ana', username: 'ana_88', avatar: null } as AuthUser;
async function frame(props: Partial<Parameters<typeof ShellFrame>[0]> = {}) {
  const element = (await ShellFrame({
    app: 'swipe',
    locale: 'es',
    user,
    children: <p>page</p>,
    ...props,
  })) as ReactElement;
  return renderToStaticMarkup(element);
}
const barProps = (html: string) =>
  JSON.parse(/data-bar="([^"]*)"/.exec(html)![1]!.replaceAll('&quot;', '"')) as object;

beforeEach(() => {
  api.apps = [{ app: 'swipe' }, { app: 'cruising' }, { app: 'admin' }];
  api.unread = 5;
  api.chats = 2;
});

describe('the frame of the app host', () => {
  it('has a header, the page and no footer, and its logo is a page load to Discover', async () => {
    const html = await frame();
    expect(html).toContain('href="/es/swipe/deck" ');
    expect(html).toContain('<p>page</p>');
    expect(html).not.toContain('<footer');
    expect(menu.props).toMatchObject({ app: 'swipe', pictureOnly: true });
    expect(menu.props).not.toHaveProperty('switcher');
  });

  it('gives the bar the count and nothing else about the person', async () => {
    const endpoint = '/es/chats/api/counts';
    expect(barProps(await frame())).toEqual({ chats: 2, endpoint });
    // Whatever they have entered, and wherever they are, the bar is given the same.
    api.apps = [{ app: 'videochat' }];
    expect(barProps(await frame({ app: 'cruising', entered: true }))).toEqual({
      chats: 2,
      endpoint,
    });
  });

  it('has a bell for every app of the person’s, on the page’s own when they have entered it', async () => {
    expect(await frame()).toContain('data-bell="5"');
    expect(await frame()).toContain('href="/es/swipe/notifications?app=all"');
    expect(await frame({ app: 'videochat' })).toContain(
      'href="/es/cruising/notifications?app=all"',
    );
    api.apps = [{ app: 'swipe' }];
    expect(await frame({ app: null })).toContain('href="/es/swipe/notifications"');
  });

  it('has no bell and asks for nothing with no app entered', async () => {
    api.apps = [{ app: 'admin' }];
    const html = await frame();
    expect(html).not.toContain('data-bell');
    expect(barProps(html)).toEqual({ chats: 2, endpoint: null });
  });

  it('stands when nothing can be read', async () => {
    api.apps = null;
    api.unread = null;
    api.chats = null;
    const html = await frame();
    expect(barProps(html)).toEqual({ chats: null, endpoint: null });
    expect(html).toContain('<p>page</p>');
    api.apps = [{ app: 'swipe' }];
    expect(await frame()).toContain('data-bell="0"');
  });

  it('picks the bell’s app', () => {
    expect(bellApp('swipe', ['cruising', 'swipe'])).toBe('swipe');
    expect(bellApp('videochat', ['cruising', 'swipe'])).toBe('cruising');
    expect(bellApp(null, [])).toBeNull();
  });
});

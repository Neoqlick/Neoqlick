import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { AuthUser } from '@/lib/api/types';
import { AppShell } from './AppShell';

vi.mock('next-intl/server', () => ({
  getTranslations:
    async ({ namespace }: { namespace: string }) =>
    (key: string, values?: Record<string, string>) =>
      `${namespace}.${key}${values?.name ? `:${values.name}` : ''}`,
}));
vi.mock('@/components/brand/Logo', () => ({ Logo: () => <span data-logo /> }));
vi.mock('@/components/ui/Avatar', () => ({ Avatar: () => <span data-avatar /> }));
vi.mock('@/components/ui/SubmitButton', () => ({
  SubmitButton: ({ children }: { children: ReactNode }) => (
    <button type="submit">{children}</button>
  ),
}));
vi.mock('@/lib/auth/actions', () => ({ logoutAction: async () => {} }));
vi.mock('./AppNav', () => ({ AppNav: () => <nav data-tabs /> }));
vi.mock('./LocaleSwitcher', () => ({
  LocaleSwitcher: ({ variant }: { variant?: string }) => <nav data-languages={variant ?? 'menu'} />,
}));
vi.mock('./AppMenuDrawer', () => ({
  AppMenuDrawer: ({ openLabel, children }: { openLabel: string; children: ReactNode }) => (
    <div data-drawer={openLabel}>{children}</div>
  ),
}));

const user = { name: 'Neo' } as AuthUser;

async function shell(props: { switcher?: ReactNode; menuSwitcher?: ReactNode }) {
  return renderToStaticMarkup(
    await AppShell({
      locale: 'en',
      user,
      areaLabel: 'Account',
      items: [],
      ...props,
      children: <p>page</p>,
    }),
  );
}

describe('the account and admin bar on a phone', () => {
  it('has a menu button whose drawer holds the apps, the language and signing out', async () => {
    const out = await shell({
      switcher: <span data-panel />,
      menuSwitcher: <span data-list />,
    });
    // The drawer is the menu's own, named for the person.
    expect(out).toContain('data-drawer="AppMenu.openFor:Neo"');
    const drawer = out.slice(out.indexOf('data-drawer='), out.indexOf('data-tabs'));
    expect(drawer).toContain('data-list');
    expect(drawer).toContain('data-languages="inline"');
    expect(drawer).toContain('App.logout');
    expect(drawer).toContain('name="locale"');
  });

  it('keeps the bar own controls (the panel, the language, signing out) for the wider bar', async () => {
    const out = await shell({ switcher: <span data-panel />, menuSwitcher: <span data-list /> });
    // After the drawer: the user box with the menu variant of the language switcher and the form.
    const wide = out.slice(out.indexOf('data-tabs'));
    expect(wide).toContain('data-languages="menu"');
    expect(wide).toContain('App.logout');
    expect(out.indexOf('data-panel')).toBeLessThan(out.indexOf('data-drawer'));
  });

  it('is the admin panel without a switcher: the menu has the language and signing out only', async () => {
    const out = await shell({});
    expect(out).not.toContain('data-list');
    expect(out).not.toContain('data-panel');
    const drawer = out.slice(out.indexOf('data-drawer='), out.indexOf('data-tabs'));
    expect(drawer).toContain('data-languages="inline"');
    expect(drawer).toContain('App.logout');
  });
});

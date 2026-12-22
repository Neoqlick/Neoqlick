import { renderToStaticMarkup } from 'react-dom/server';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import en from '@/messages/en.json';
import { PortalFrame } from './PortalFrame';

vi.mock('@/i18n/navigation', () => ({
  Link: ({ href, children }: { href: string; children: ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));
vi.mock('@/components/brand/Logo', () => ({ Logo: () => <span>logo</span> }));
vi.mock('@/components/layout/LocaleSwitcher', () => ({ LocaleSwitcher: () => null }));
vi.mock('@/components/layout/AppSwitcherSlot', () => ({
  AppSwitcherSlot: (props: { user: unknown; current: unknown }) => (
    <span data-switcher data-user={String(props.user)} data-current={String(props.current)} />
  ),
}));
vi.mock('@/components/install/OldAppSlot', () => ({ OldAppSlot: () => <span data-old-app /> }));
vi.mock('@/lib/env', () => ({ legalOwner: undefined }));
vi.mock('@/lib/portal-links', () => ({
  neoqlickAccountUrl: () => 'https://account.neoqlick.com',
}));
vi.mock('next-intl/server', () => ({
  getTranslations: async () => (key: string, values?: Record<string, unknown>) =>
    key === 'copyright' ? en.Neoqlick.copyright.replace('{year}', String(values?.year)) : key,
}));

describe('PortalFrame', () => {
  it('has the plain app switcher: no person, no current app', async () => {
    const html = renderToStaticMarkup(await PortalFrame({ locale: 'es', children: null }));
    expect(html).toContain('data-user="null" data-current="null"');
    expect(html.indexOf('data-switcher')).toBeLessThan(html.indexOf('<main'));
  });

  it('has the notice for who installed it before Neoqlick was one app, not on the app host', async () => {
    const portal = await PortalFrame({ locale: 'es', children: null });
    expect(renderToStaticMarkup(portal)).toContain('data-old-app');
    const shell = await PortalFrame({ locale: 'es', children: null, shell: true });
    expect(renderToStaticMarkup(shell)).not.toContain('data-old-app');
  });

  it('shows the tagline in the footer, in English, away from the logo', async () => {
    const html = renderToStaticMarkup(await PortalFrame({ locale: 'es', children: null }));
    const at = html.indexOf('<footer');
    expect(html.slice(at)).toContain('Closer than you think');
    expect(html.slice(at)).toContain('lang="en"');
    expect(html.slice(0, at)).not.toContain('Closer than you think');
  });
});

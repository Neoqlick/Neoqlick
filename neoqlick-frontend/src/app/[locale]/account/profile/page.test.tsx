import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ apps: vi.fn<() => Promise<unknown>>() }));
vi.mock('next-intl/server', () => ({ getTranslations: async () => (key: string) => key }));
vi.mock('@/lib/auth/session', () => ({ requireUser: async () => ({ id: 'u', username: 'ana' }) }));
vi.mock('@/lib/api/auth', () => ({
  accountApps: api.apps,
  getAccountProfile: async () => ({
    username: 'ana',
    birthYear: 1990,
    gender: null,
    country: null,
  }),
}));
vi.mock('@/components/account/AccountSections', () => ({
  PublicProfileSection: () => <p>public</p>,
  PrivateProfileSection: () => <p>private</p>,
}));
vi.mock('@/components/account/YourProfiles', () => ({
  YourProfilesSection: ({ apps }: { apps: unknown[] }) => <p>profiles:{apps.length}</p>,
}));
vi.mock('@/components/app/PageHeader', () => ({ PageHeader: () => null }));
vi.mock('@/components/layout/ThemeChoice', () => ({ ThemeChoice: () => null }));

import AccountProfilePage from './page';

const render = async () =>
  renderToStaticMarkup(await AccountProfilePage({ params: Promise.resolve({ locale: 'es' }) }));

describe("the account's profile page", () => {
  beforeEach(() => {
    api.apps.mockReset();
  });

  it('shows the profiles of the apps the person entered', async () => {
    api.apps.mockResolvedValue({ items: [{ app: 'swipe' }] });
    expect(await render()).toContain('profiles:1');
  });

  it('still works, without that list, when the list of apps fails', async () => {
    api.apps.mockRejectedValue(new Error('down'));
    const html = await render();
    expect(html).toContain('public');
    expect(html).toContain('private');
    expect(html).not.toContain('profiles');
  });
});

import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const getCruisingStatus = vi.hoisted(() => vi.fn());
const getAccountProfile = vi.hoisted(() => vi.fn());

vi.mock('next-intl/server', () => ({
  getTranslations: async ({ namespace }: { namespace: string }) =>
    Object.assign(
      (key: string, values?: Record<string, unknown>) =>
        `${namespace}.${key}${values ? `~${JSON.stringify(values)}` : ''}`,
      { rich: (key: string) => `${namespace}.${key}`, raw: (key: string) => `${namespace}.${key}` },
    ),
}));
vi.mock('next/navigation', () => ({ redirect: vi.fn() }));
vi.mock('@/lib/auth/session', () => ({ requireUser: vi.fn() }));
vi.mock('@/lib/api/cruising', () => ({ getCruisingStatus }));
vi.mock('@/lib/api/auth', () => ({ getAccountProfile }));
vi.mock('@/lib/webapp-request', () => ({ appPath: async (path: string) => path }));
vi.mock('@/lib/account-links', () => ({
  accountUrl: (_locale: string, path = '') => `https://account.test${path}`,
}));
vi.mock('../../Gate', () => ({ CruisingGate: async () => null }));
vi.mock('@/components/cruising/MemberContributions', () => ({ MemberContributions: () => null }));
vi.mock('../../actions', () => ({ profileAction: { bind: () => 'profile-action' } }));
vi.mock('../../onboarding-actions', () => ({
  accountLanguageAction: { bind: () => 'language-action' },
  reopenTourAction: { bind: () => 'tour-action' },
}));
vi.mock('@/components/app/LeaveGuard', () => ({
  LeaveGuard: ({ message }: { message: string }) => <i data-leave={message} />,
}));
vi.mock('@/components/app/ActionForm', () => ({
  ActionForm: ({ action, children }: { action: string; children: ReactNode }) => (
    <form data-action={action}>{children}</form>
  ),
  FormTextarea: ({ name }: { name: string }) => <textarea name={name} />,
  FormSelect: ({ name }: { name: string }) => <select name={name} aria-label={name} />,
  FormCheckbox: ({ name }: { name: string }) => <input type="checkbox" name={name} />,
}));
vi.mock('@/components/app/ChipGroup', () => ({
  ChipGroup: ({ name, max }: { name: string; max: number }) => (
    <fieldset data-group={name} data-max={max} />
  ),
}));
vi.mock('@/i18n/navigation', () => ({
  Link: ({ href, children }: { href: string; children: ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));

import CruisingMeProfilePage from './page';

const profile = {
  nickname: 'ana',
  bio: 'Hi',
  country: 'ES',
  lookingFor: ['CHAT'],
  showAge: true,
  badges: [],
};

async function render(): Promise<string> {
  const page = (await CruisingMeProfilePage({ params: Promise.resolve({ locale: 'es' }) })) as {
    type: (props: unknown) => Promise<React.ReactElement>;
    props: unknown;
  };
  return renderToStaticMarkup(await page.type(page.props));
}

describe('Cruising /me/profile', () => {
  beforeEach(() => {
    getCruisingStatus.mockReset();
    getCruisingStatus.mockResolvedValue({ allowed: true, suspended: false, profile });
    getAccountProfile.mockReset();
    getAccountProfile.mockResolvedValue({ birthYear: 1990, gender: 'MAN', country: 'ES' });
  });

  it('shows the username, country, age and gender as text, with the account’s link', async () => {
    const out = await render();
    expect(out).toContain('<dd>ana</dd>');
    expect(out).toContain('<dd>España</dd>');
    expect(out).toMatch(/<dd>Cruising\.me\.shared\.years~\{&quot;age&quot;:\d+\}<\/dd>/);
    expect(out).toContain('<dd>AccountSite.profile.genders.MAN</dd>');
    expect(out).toContain('href="https://account.test/profile"');
  });

  it('has no input for the country or the gender: the account holds them', async () => {
    const out = await render();
    expect(out).not.toMatch(/name="country(Was)?"/);
    expect(out).not.toMatch(/name="gender(Was)?"/);
    expect(out).not.toContain('<select name="country"');
    // The profile form keeps the bio, what I look for and the age switch; the language is a select.
    expect(out).toContain('name="bio"');
    expect(out).toContain('data-group="lookingFor"');
    expect(out).toContain('name="showAge"');
    expect(out).toContain('<select name="language"');
  });

  it('guards the profile’s form and the language’s with the section’s own message', async () => {
    const out = await render();
    const forms = out.split('<form').slice(1);
    const guarded = forms.filter((form) => form.includes('data-leave="Cruising.me.leave"'));
    expect(guarded).toHaveLength(2);
    expect(forms.find((form) => form.includes('profile-action'))).toContain('data-leave');
    expect(forms.find((form) => form.includes('language-action'))).toContain('data-leave');
  });

  it('says "not set" for what the account does not have, and nothing wrong when it cannot be read', async () => {
    getAccountProfile.mockResolvedValue({ birthYear: null, gender: null, country: null });
    getCruisingStatus.mockResolvedValue({
      allowed: true,
      suspended: false,
      profile: { ...profile, country: null },
    });
    const out = await render();
    expect(out.match(/<dd>Cruising\.me\.shared\.none<\/dd>/g)).toHaveLength(3);

    getAccountProfile.mockRejectedValue(new Error('503'));
    const without = await render();
    // Username and country still come from Cruising; age and gender rows are left out.
    expect(without).toContain('<dd>ana</dd>');
    expect(without).not.toContain('shared.age');
    expect(without).not.toContain('shared.gender');
  });
});

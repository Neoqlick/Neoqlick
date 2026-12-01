import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('next-intl/server', () => ({
  getTranslations: async () => (key: string) => key,
}));
vi.mock('@/components/app/ActionForm', () => ({
  ActionForm: ({ children }: { children: ReactNode }) => <form>{children}</form>,
  FormInput: () => null,
  FormCheckbox: () => null,
  FormSelect: ({ name, defaultValue }: { name: string; defaultValue?: string }) => (
    <select name={name} data-default={defaultValue} aria-label={name} />
  ),
}));
vi.mock('@/components/app/AvatarUpload', () => ({ AvatarUpload: () => null }));
vi.mock('@/components/app/TwoFactorSetup', () => ({ TwoFactorSetup: () => null }));
vi.mock('@/components/app/UsernameField', () => ({ UsernameField: () => null }));
vi.mock('@/components/ui/Avatar', () => ({ Avatar: () => null }));
vi.mock('@/components/ui/SubmitButton', () => ({ SubmitButton: () => null }));
vi.mock('@/lib/api/auth', () => ({ getTwoFactorStatus: vi.fn() }));
vi.mock('@/lib/auth/actions', () => ({}));
vi.mock('@/lib/auth/account-actions', () => ({
  uploadAvatarAction: { bind: () => null },
  removeAvatarAction: { bind: () => null },
  updateNameAction: { bind: () => null },
}));
vi.mock('@/app/[locale]/account/actions', () => ({
  emailLanguageAction: { bind: () => null },
  sharedProfileAction: { bind: () => null },
}));

import type { AuthUser } from '@/lib/api/types';
import { PrivateProfileSection } from './AccountSections';

const user = (over: Partial<AuthUser> = {}): AuthUser => ({
  id: '1',
  email: 'a@b.test',
  name: 'Ana',
  role: 'CLIENT',
  ...over,
});

async function shown(locale: 'en' | 'es' | 'de', over: Partial<AuthUser>): Promise<string | null> {
  const html = renderToStaticMarkup(await PrivateProfileSection({ locale, user: user(over) }));
  return /<select name="emailLocale" data-default="([^"]*)"/.exec(html)?.[1] ?? null;
}

describe('the “language of our emails” select', () => {
  it('shows the language saved on the account, not the page’s', async () => {
    expect(await shown('en', { locale: 'es' })).toBe('es');
    expect(await shown('es', { locale: 'en' })).toBe('en');
  });

  it('shows English for a language the emails of the rest of Neoqlick do not have', async () => {
    expect(await shown('es', { locale: 'fr' })).toBe('en');
  });

  it('keeps the page’s language when the API does not send the account’s', async () => {
    expect(await shown('es', {})).toBe('es');
    expect(await shown('en', {})).toBe('en');
    expect(await shown('de', {})).toBe('en');
  });
});

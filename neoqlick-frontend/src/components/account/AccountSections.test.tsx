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
  FormSelect: ({
    name,
    defaultValue,
    hint,
    options = [],
  }: {
    name: string;
    defaultValue?: string;
    hint?: string;
    options?: { value: string; label: string }[];
  }) => (
    <>
      <select name={name} data-default={defaultValue} aria-label={name}>
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
      {hint ? <p data-hint>{hint}</p> : null}
    </>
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
  languageAction: { bind: () => null },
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

async function html(locale: 'en' | 'es' | 'de', over: Partial<AuthUser>): Promise<string> {
  return renderToStaticMarkup(await PrivateProfileSection({ locale, user: user(over) }));
}

async function shown(locale: 'en' | 'es' | 'de', over: Partial<AuthUser>): Promise<string | null> {
  return /<select name="locale" data-default="([^"]*)"/.exec(await html(locale, over))?.[1] ?? null;
}

describe('the account’s Language select', () => {
  it('lists the seven languages, each by its own name', async () => {
    const options = [
      ...(await html('en', {})).matchAll(/<option value="([\w-]+)">([^<]*)<\/option>/g),
    ];
    expect(options.map((match) => [match[1], match[2]])).toEqual([
      ['en', 'English'],
      ['es', 'Español'],
      ['fr', 'Français'],
      ['de', 'Deutsch'],
      ['it', 'Italiano'],
      ['pt', 'Português (Portugal)'],
      ['pt-br', 'Português (Brasil)'],
    ]);
  });

  it('says under it that emails are sent in English or Spanish', async () => {
    expect(await html('en', {})).toContain('<p data-hint="true">profile.languageEmails</p>');
  });

  it('shows the language saved on the account, not the page’s', async () => {
    expect(await shown('en', { locale: 'es' })).toBe('es');
    expect(await shown('es', { locale: 'en' })).toBe('en');
  });

  it('shows each of the other five as saved', async () => {
    for (const saved of ['fr', 'de', 'it', 'pt', 'pt-br'] as const) {
      expect(await shown('es', { locale: saved })).toBe(saved);
    }
  });

  it('keeps the page’s language when the API does not send the account’s', async () => {
    expect(await shown('es', {})).toBe('es');
    expect(await shown('en', {})).toBe('en');
    expect(await shown('de', {})).toBe('de');
  });
});

import type { ReactElement } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ theme: undefined as string | undefined }));

vi.mock('next/server', () => ({ connection: async () => undefined }));
vi.mock('next-intl/server', () => ({
  getTranslations: async () => (key: string) => key,
  setRequestLocale: () => undefined,
}));
vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) =>
      name === 'neoqlick_theme' && state.theme ? { value: state.theme } : undefined,
  }),
}));
vi.mock('@/styles/globals.css', () => ({}));
vi.mock('@/i18n/ClientMessages', () => ({ ClientMessages: () => null }));
vi.mock('@/components/layout/ErrorReporter', () => ({ ErrorReporter: () => null }));
vi.mock('../fonts', () => ({ fontVariables: 'fonts' }));
vi.mock('@/lib/env', () => ({ env: { SITE_URL: 'https://neoqlick.com' } }));

import LocaleLayout, { generateViewport } from './layout';

async function html(): Promise<ReactElement<Record<string, unknown>>> {
  return (await LocaleLayout({
    children: null,
    params: Promise.resolve({ locale: 'en' }),
  })) as ReactElement<Record<string, unknown>>;
}

describe('the root layout', () => {
  beforeEach(() => {
    state.theme = undefined;
  });

  it('leaves <html> without a data-theme for the system', async () => {
    expect((await html()).props['data-theme']).toBeUndefined();
    state.theme = 'garbage';
    expect((await html()).props['data-theme']).toBeUndefined();
  });

  it.each(['light', 'dark'])('puts the cookie theme %s on <html>', async (theme) => {
    state.theme = theme;
    expect((await html()).props['data-theme']).toBe(theme);
  });

  it('sends the browser colour that goes with the theme', async () => {
    expect(await generateViewport()).toMatchObject({ colorScheme: 'light dark' });
    state.theme = 'dark';
    expect(await generateViewport()).toEqual({ themeColor: '#1a1033', colorScheme: 'dark' });
  });
});

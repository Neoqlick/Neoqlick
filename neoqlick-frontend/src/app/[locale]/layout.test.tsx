import type { ReactElement } from 'react';
import { describe, expect, it, vi } from 'vitest';

vi.mock('next/server', () => ({ connection: async () => undefined }));
vi.mock('next-intl/server', () => ({
  getTranslations: async () => (key: string) => key,
  setRequestLocale: () => undefined,
}));
vi.mock('@/styles/globals.css', () => ({}));
vi.mock('@/i18n/ClientMessages', () => ({ ClientMessages: () => null }));
vi.mock('@/components/layout/ErrorReporter', () => ({ ErrorReporter: () => null }));
vi.mock('../fonts', () => ({ fontVariables: 'fonts' }));
const shell = vi.hoisted(() => ({ on: false }));
vi.mock('@/lib/shell-request', () => ({ onShellHost: async () => shell.on }));
vi.mock('@/lib/env', () => ({ env: { SITE_URL: 'https://neoqlick.com' } }));

import LocaleLayout, { generateViewport } from './layout';

async function html(): Promise<ReactElement<Record<string, unknown>>> {
  return (await LocaleLayout({
    children: null,
    params: Promise.resolve({ locale: 'en' }),
  })) as ReactElement<Record<string, unknown>>;
}

describe('the root layout', () => {
  it('renders <html> without any data-theme attribute', async () => {
    expect((await html()).props['data-theme']).toBeUndefined();
  });

  it('always has the light colour scheme, and draws to the screen’s edges on the app host only', async () => {
    const light = { themeColor: '#ffffff', colorScheme: 'light' };
    expect(await generateViewport()).toEqual(light);
    shell.on = true;
    expect(await generateViewport()).toEqual({ ...light, viewportFit: 'cover' });
    shell.on = false;
  });
});

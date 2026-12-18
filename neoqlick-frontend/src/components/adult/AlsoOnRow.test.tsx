import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('next-intl/server', () => ({
  getTranslations: async ({ namespace }: { namespace: string }) => {
    if (namespace === 'AppSwitcher.apps') {
      return (key: string) => ({ 'swipe.name': 'Swipe', 'cruising.name': 'Cruising' })[key] ?? key;
    }
    return (key: string, values?: Record<string, string>) =>
      values ? `${key}:${Object.values(values).join('/')}` : key;
  },
}));
vi.mock('@/lib/account-links', () => ({
  accountUrl: (locale: string, path = '') => `https://account.example/${locale}${path}`,
}));
vi.mock('@/lib/webapp-seo', () => ({
  webappOrigin: (app: string) => `https://${app}.example`,
}));

import { AlsoOnRow } from './AlsoOnRow';

const render = async (props: Parameters<typeof AlsoOnRow>[0]) =>
  renderToStaticMarkup(await AlsoOnRow(props));

describe('the "Also on" row of a profile page', () => {
  it('is a plain link to the other app’s profile, named for a screen reader', async () => {
    const html = await render({
      locale: 'es',
      page: 'cruising',
      alsoOn: [{ app: 'SWIPE', nickname: 'ana_88' }],
    });
    expect(html).toContain('href="https://swipe.example/ana_88"');
    expect(html).toContain('rel="noopener noreferrer"');
    expect(html).toContain('aria-label="link:Swipe/ana_88"');
    expect(html).toContain('>Swipe</a>');
    // No query, no prefetch hint, and no switches in an app's page.
    expect(html).not.toMatch(/href="[^"]*\?/);
    expect(html).not.toContain('linked-profiles');
  });

  it('says Cruising on a Swipe page', async () => {
    const html = await render({
      locale: 'en',
      page: 'swipe',
      alsoOn: [{ app: 'CRUISING', nickname: 'ana_88' }],
    });
    expect(html).toContain('href="https://cruising.example/ana_88"');
    expect(html).toContain('>Cruising</a>');
  });

  it('shows nothing when the API did not return it', async () => {
    for (const alsoOn of [undefined, [], [{ app: 'CRUISING' as const, nickname: 'ana_88' }]]) {
      expect(await render({ locale: 'en', page: 'cruising', alsoOn })).toBe('');
    }
  });

  it('on a person’s own page shows only the way to the switches when there is no row', async () => {
    const html = await render({ locale: 'fr', page: 'swipe', alsoOn: [], mine: true });
    expect(html).toContain('href="https://account.example/fr/linked-profiles"');
    expect(html).not.toContain('<ul');
  });

  it('shows the preview and the way to the switches together on one’s own page', async () => {
    const html = await render({
      locale: 'en',
      page: 'swipe',
      alsoOn: [{ app: 'CRUISING', nickname: 'ana_88' }],
      mine: true,
    });
    expect(html).toContain('href="https://cruising.example/ana_88"');
    expect(html).toContain('href="https://account.example/en/linked-profiles"');
  });

  it('never shows the way to the switches on somebody else’s page', async () => {
    const html = await render({
      locale: 'en',
      page: 'swipe',
      alsoOn: [{ app: 'CRUISING', nickname: 'ana_88' }],
    });
    expect(html).not.toContain('linked-profiles');
  });

  it('is a plain anchor: the component does not import next/link (which prefetches)', () => {
    const source = readFileSync(new URL('./AlsoOnRow.tsx', import.meta.url), 'utf8');
    expect(source).not.toMatch(/next\/link|@\/i18n\/navigation/);
  });
});

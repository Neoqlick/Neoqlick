import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/env', () => ({ env: { SITE_URL: 'https://neoqlick.com' } }));
const { pageMetadata } = await import('./seo');

describe('pageMetadata', () => {
  const meta = pageMetadata({
    locale: 'de',
    path: '/terms',
    title: 'Nutzung',
    description: 'Text.',
  });

  it('repeats the layout’s Open Graph fields, which the page’s object replaces', () => {
    expect(meta.openGraph).toMatchObject({
      type: 'website',
      siteName: 'Neoqlick',
      title: 'Nutzung',
      url: '/de/terms',
      locale: 'de_DE',
    });
    expect((meta.openGraph as { alternateLocale: string[] }).alternateLocale).toEqual([
      'en_US',
      'es_ES',
      'fr_FR',
      'it_IT',
      'pt_PT',
      'pt_BR',
    ]);
    expect((meta.openGraph as { images: unknown[] }).images).toHaveLength(1);
  });

  it('gives Twitter the page’s own title, description and image', () => {
    expect(meta.twitter).toMatchObject({
      card: 'summary_large_image',
      title: 'Nutzung',
      description: 'Text.',
    });
    expect((meta.twitter as { images: unknown[] }).images).toHaveLength(1);
  });
});

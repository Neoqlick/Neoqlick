import { describe, expect, it, vi } from 'vitest';

const host = vi.hoisted(() => ({ value: 'neoqlick.com' }));

vi.mock('next/headers', () => ({
  headers: async () => new Headers({ host: host.value }),
}));
vi.mock('next/server', () => ({ connection: async () => undefined }));
vi.mock('@/lib/api/cruising', () => ({
  listCruisingSitemap: async () => [
    {
      slug: 'el-parque',
      countryCode: 'ES',
      citySlug: 'madrid',
      updatedAt: '2026-11-01T00:00:00.000Z',
    },
  ],
}));

const { default: sitemap } = await import('./sitemap');

describe('the portal’s sitemap', () => {
  it('lists the home in the six languages, each linking its translations', async () => {
    const entries = await sitemap();
    expect(entries.map((entry) => entry.url).toSorted()).toEqual(
      ['de', 'en', 'es', 'fr', 'it', 'pt'].map((l) => `https://neoqlick.com/${l}`),
    );
    expect(Object.keys(entries[0]!.alternates!.languages!)).toHaveLength(6);
  });
});

describe('an app’s sitemap', () => {
  it('lists its own pages on its own host, never the portal’s', async () => {
    host.value = 'cruising.neoqlick.com';
    const urls = (await sitemap()).map((entry) => entry.url);
    expect(urls).toContain('https://cruising.neoqlick.com/en/map');
    expect(urls).toContain('https://cruising.neoqlick.com/fr/spots/el-parque');
    expect(urls).toContain('https://cruising.neoqlick.com/de/places/es/madrid');
    expect(urls.every((url) => url.startsWith('https://cruising.neoqlick.com/'))).toBe(true);
  });

  it('is in English and Spanish only on the other apps', async () => {
    host.value = 'swipe.neoqlick.com';
    const urls = (await sitemap()).map((entry) => entry.url);
    expect(urls).toContain('https://swipe.neoqlick.com/es/rules');
    expect(urls.some((url) => url.includes('/fr'))).toBe(false);
  });
});

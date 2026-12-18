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

  it.each(['swipe', 'videochat'])('is in the six languages on %s', async (app) => {
    host.value = `${app}.neoqlick.com`;
    const entries = await sitemap();
    const urls = entries.map((entry) => entry.url);
    for (const locale of ['en', 'es', 'fr', 'de', 'it', 'pt']) {
      expect(urls).toContain(`https://${app}.neoqlick.com/${locale}/rules`);
    }
    expect(urls.every((url) => url.startsWith(`https://${app}.neoqlick.com/`))).toBe(true);
    // Each entry lists the six, so a page's alternates equal its host's languages.
    for (const entry of entries) {
      expect(Object.keys(entry.alternates?.languages ?? {}).sort()).toEqual([
        'de',
        'en',
        'es',
        'fr',
        'it',
        'pt',
      ]);
    }
  });
});

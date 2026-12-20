import { describe, expect, it, vi } from 'vitest';

const host = vi.hoisted(() => ({ value: 'neoqlick.com' }));

vi.mock('next/headers', () => ({
  headers: async () => new Headers({ host: host.value }),
}));
vi.mock('next/server', () => ({ connection: async () => undefined }));
const spot = (slug: string, over: Record<string, unknown> = {}) => ({
  slug,
  countryCode: 'ES',
  citySlug: 'madrid',
  descriptionLength: 120,
  reviewCount: 0,
  updatedAt: '2026-11-01T00:00:00.000Z',
  ...over,
});

vi.mock('@/lib/api/cruising', () => ({
  listCruisingSitemap: async () => [
    // Madrid: 4 spots, 3 indexable and one thin that changed last but one
    spot('el-parque'),
    spot('la-ermita'),
    spot('la-playa', { updatedAt: '2026-12-10T00:00:00.000Z' }),
    spot('sin-texto', { descriptionLength: 4, updatedAt: '2026-11-20T00:00:00.000Z' }),
    // Sevilla: 3 LIVE spots but only 2 indexable, so no city page
    spot('sevilla-a', { citySlug: 'sevilla' }),
    spot('sevilla-b', { citySlug: 'sevilla' }),
    spot('sevilla-thin', { citySlug: 'sevilla', descriptionLength: 39 }),
    // Vera: 2 spots, so no city page; one is thin and one has a review
    spot('vera-thin', { citySlug: 'vera', descriptionLength: 4 }),
    spot('vera-review', { citySlug: 'vera', descriptionLength: 4, reviewCount: 1 }),
  ],
}));

const { default: sitemap } = await import('./sitemap');

describe('the portal’s sitemap', () => {
  it('lists the home in the seven languages, each linking its translations', async () => {
    const entries = await sitemap();
    expect(entries.map((entry) => entry.url).toSorted()).toEqual(
      ['de', 'en', 'es', 'fr', 'it', 'pt', 'pt-br'].map((l) => `https://neoqlick.com/${l}`),
    );
    // The two Portuguese carry their country; a bare `pt` is no longer written.
    expect(Object.keys(entries[0]!.alternates!.languages!).sort()).toEqual([
      'de',
      'en',
      'es',
      'fr',
      'it',
      'pt-BR',
      'pt-PT',
      'x-default',
    ]);
    expect(entries[0]!.alternates!.languages!['pt-BR']).toBe('https://neoqlick.com/pt-br');
    expect(entries[0]!.alternates!.languages!['pt-PT']).toBe('https://neoqlick.com/pt');
    expect(entries[0]!.alternates!.languages!['x-default']).toBe('https://neoqlick.com/en');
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

  it('lists only the pages worth ranking, each with its real last change', async () => {
    host.value = 'cruising.neoqlick.com';
    const entries = await sitemap();
    const urls = entries.map((entry) => entry.url);
    // The thin spot and the 2-spot city are out; the spot with a review and the 3-spot city are in.
    expect(urls).not.toContain('https://cruising.neoqlick.com/en/spots/sin-texto');
    expect(urls).not.toContain('https://cruising.neoqlick.com/en/spots/vera-thin');
    expect(urls).not.toContain('https://cruising.neoqlick.com/en/places/es/vera');
    // Three LIVE spots are not enough when only two are indexable.
    expect(urls).not.toContain('https://cruising.neoqlick.com/en/places/es/sevilla');
    expect(urls).toContain('https://cruising.neoqlick.com/en/spots/sevilla-a');
    expect(urls).toContain('https://cruising.neoqlick.com/en/spots/vera-review');
    expect(urls).toContain('https://cruising.neoqlick.com/en/places/es/madrid');
    const at = (url: string) => entries.find((entry) => entry.url === url)?.lastModified;
    expect(at('https://cruising.neoqlick.com/en/spots/el-parque')).toBe('2026-11-01');
    expect(at('https://cruising.neoqlick.com/en/places/es/madrid')).toBe('2026-12-10');
    expect(at('https://cruising.neoqlick.com/en/places/es')).toBe('2026-12-10');
    // Static pages carry no date: they have none worth claiming.
    expect(at('https://cruising.neoqlick.com/en/map')).toBeUndefined();
  });

  it.each(['swipe', 'videochat'])('is in the seven languages on %s', async (app) => {
    host.value = `${app}.neoqlick.com`;
    const entries = await sitemap();
    const urls = entries.map((entry) => entry.url);
    for (const locale of ['en', 'es', 'fr', 'de', 'it', 'pt', 'pt-br']) {
      expect(urls).toContain(`https://${app}.neoqlick.com/${locale}/rules`);
    }
    expect(urls.every((url) => url.startsWith(`https://${app}.neoqlick.com/`))).toBe(true);
    // Each entry lists the seven, so a page's alternates equal its host's languages.
    for (const entry of entries) {
      expect(Object.keys(entry.alternates?.languages ?? {}).sort()).toEqual([
        'de',
        'en',
        'es',
        'fr',
        'it',
        'pt-BR',
        'pt-PT',
        'x-default',
      ]);
      expect(entry.alternates?.languages?.['x-default']).toBe(entry.alternates?.languages?.en);
    }
  });
});

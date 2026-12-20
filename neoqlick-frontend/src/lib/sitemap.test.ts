import { describe, expect, it, vi } from 'vitest';

const host = vi.hoisted(() => ({ value: 'neoqlick.com' }));

const spot = (slug: string, over: Record<string, unknown> = {}) => ({
  slug,
  countryCode: 'ES',
  citySlug: 'madrid',
  descriptionLength: 120,
  reviewCount: 0,
  updatedAt: '2026-11-01T00:00:00.000Z',
  ...over,
});

const fetched = vi.hoisted(() => ({ calls: 0 }));

// The testing centres per city: Madrid has two (a health page), Vera one (none), Paris five.
const health = vi.hoisted(() => ({
  fail: false,
  places: {
    countries: [
      {
        countryCode: 'ES',
        count: 3,
        cities: [
          { city: 'Madrid', citySlug: 'madrid', count: 2 },
          { city: 'Vera', citySlug: 'vera', count: 1 },
        ],
      },
      { countryCode: 'FR', count: 5, cities: [{ city: 'Paris', citySlug: 'paris', count: 5 }] },
    ],
  },
}));

vi.mock('@/lib/api/cruising-safety', () => ({
  getHealthCenterPlaces: async () => {
    if (health.fail) throw new Error('API down');
    return health.places;
  },
}));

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

const api = await import('@/lib/api/cruising');
const base = api.listCruisingSitemap;
api.listCruisingSitemap = async () => {
  fetched.calls += 1;
  return base();
};
const { hostSitemap, hostSitemapEntries, indexEntries } = await import('./sitemap');
const sitemap = () => hostSitemapEntries(host.value);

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

describe('the Videochat’s supporting pages in its sitemap', () => {
  const PAGES = ['/random-video-chat', '/safe-video-chat', '/gay-video-chat'];
  const LANGS = ['en', 'es', 'fr', 'de', 'it', 'pt', 'pt-br'];

  it('lists each page in the seven languages with the seven alternates, pt-PT and pt-BR apart', async () => {
    host.value = 'videochat.neoqlick.com';
    const entries = await sitemap();
    for (const path of PAGES) {
      for (const locale of LANGS) {
        const entry = entries.find(
          (e) => e.url === `https://videochat.neoqlick.com/${locale}${path}`,
        );
        expect(entry, `${locale}${path}`).toBeDefined();
        const languages = entry!.alternates!.languages!;
        expect(languages['pt-PT']).toBe(`https://videochat.neoqlick.com/pt${path}`);
        expect(languages['pt-BR']).toBe(`https://videochat.neoqlick.com/pt-br${path}`);
        expect(languages['x-default']).toBe(`https://videochat.neoqlick.com/en${path}`);
      }
    }
    // The landing and the rules are still there.
    expect(entries.map((e) => e.url)).toContain('https://videochat.neoqlick.com/es');
    expect(entries.map((e) => e.url)).toContain('https://videochat.neoqlick.com/es/rules');
  });

  it('lists them on no other host', async () => {
    for (const other of ['swipe.neoqlick.com', 'cruising.neoqlick.com', 'neoqlick.com']) {
      host.value = other;
      const urls = (await sitemap()).map((e) => e.url);
      expect(
        urls.some((url) => PAGES.some((path) => url.endsWith(path))),
        other,
      ).toBe(false);
    }
  });
});

describe('Cruising’s sitemap index', () => {
  it('is an index over files of 10,000 URLs at most', async () => {
    host.value = 'cruising.neoqlick.com';
    const sitemap = await hostSitemap(host.value);
    expect(sitemap.index).toBe(true);
    expect(sitemap.files.map((file) => file.name)).toEqual(['pages-1', 'spots-1']);
    for (const file of sitemap.files) expect(file.entries.length).toBeLessThanOrEqual(10_000);
    const index = indexEntries(sitemap);
    expect(index.map((file) => file.url)).toEqual([
      'https://cruising.neoqlick.com/sitemap-files/pages-1.xml',
      'https://cruising.neoqlick.com/sitemap-files/spots-1.xml',
    ]);
    // Each file carries the latest date of the pages in it.
    expect(index[1]?.lastModified).toBe('2026-12-10');
  });

  it('keeps the spots apart from the places and the static pages', async () => {
    host.value = 'cruising.neoqlick.com';
    const { files } = await hostSitemap(host.value);
    const urls = (name: string) => files.find((f) => f.name === name)?.entries.map((e) => e.url);
    expect(urls('spots-1')?.every((url) => url.includes('/spots/'))).toBe(true);
    expect(urls('pages-1')?.some((url) => url.includes('/spots/'))).toBe(false);
    expect(urls('pages-1')).toContain('https://cruising.neoqlick.com/en/map');
    expect(urls('pages-1')).toContain('https://cruising.neoqlick.com/en/places/es/madrid');
  });

  it('lists the health city pages at the threshold in every language, and not the others', async () => {
    host.value = 'cruising.neoqlick.com';
    const { files } = await hostSitemap(host.value);
    const urls = files.flatMap((f) => f.entries.map((e) => e.url));
    for (const l of ['en', 'es', 'fr', 'de', 'it', 'pt', 'pt-br']) {
      expect(urls, l).toContain(`https://cruising.neoqlick.com/${l}/health/es/madrid`);
      expect(urls, l).toContain(`https://cruising.neoqlick.com/${l}/health/fr/paris`);
    }
    // One centre is a noindex page: not listed. Nor is the health city page among the spots.
    expect(urls.some((url) => url.includes('/health/es/vera'))).toBe(false);
    const spots = files.find((f) => f.name === 'spots-1')!;
    expect(spots.entries.some((e) => e.url.includes('/health/'))).toBe(false);
    const madrid = files
      .flatMap((f) => f.entries)
      .find((e) => e.url === 'https://cruising.neoqlick.com/pt-br/health/es/madrid')!;
    expect(madrid.alternates?.languages?.['pt-PT']).toBe(
      'https://cruising.neoqlick.com/pt/health/es/madrid',
    );
    expect(madrid.alternates?.languages?.['x-default']).toBe(
      'https://cruising.neoqlick.com/en/health/es/madrid',
    );
  });

  it('leaves out the health pages and nothing else when their list can not be read', async () => {
    host.value = 'cruising.neoqlick.com';
    health.fail = true;
    try {
      const urls = (await hostSitemapEntries(host.value)).map((e) => e.url);
      expect(urls.some((url) => url.includes('/health/'))).toBe(false);
      expect(urls).toContain('https://cruising.neoqlick.com/en/health');
      expect(urls).toContain('https://cruising.neoqlick.com/en/places/es/madrid');
    } finally {
      health.fail = false;
    }
  });

  it('is cut into more files when there are more spots than one file holds', async () => {
    host.value = 'cruising.neoqlick.com';
    const many = Array.from({ length: 20_000 }, (_, i) => spot(`bulk-${i}`, { citySlug: 'c' }));
    api.listCruisingSitemap = async () => many as never;
    const sitemap = await hostSitemap(host.value);
    const spots = sitemap.files.filter((file) => file.name.startsWith('spots-'));
    // 20,000 spots in seven languages: 140,000 URLs, 1,428 spots (9,996 URLs) to a file.
    expect(Math.floor(10_000 / 7)).toBe(1428);
    expect(spots.length).toBe(Math.ceil(20_000 / 1428));
    expect(spots[0]!.entries.length).toBe(1428 * 7);
    expect(spots.reduce((sum, file) => sum + file.entries.length, 0)).toBe(140_000);
    expect(spots[0]!.entries.some((e) => e.url.includes('/pt-br/'))).toBe(true);
    expect(Object.keys(spots[0]!.entries[0]!.alternates!.languages!)).toContain('pt-BR');
    for (const file of sitemap.files) expect(file.entries.length).toBeLessThanOrEqual(10_000);
    expect(new Set(sitemap.files.map((file) => file.name)).size).toBe(sitemap.files.length);
  });

  it('builds only the file asked for, from one fetch, and nothing for the index', async () => {
    host.value = 'cruising.neoqlick.com';
    api.listCruisingSitemap = async () => {
      fetched.calls += 1;
      return Array.from({ length: 5_000 }, (_, i) => spot(`s-${i}`, { citySlug: 'c' })) as never;
    };
    fetched.calls = 0;
    const one = await hostSitemap(host.value, { file: 'spots-2' });
    expect(fetched.calls).toBe(1);
    expect(one.files.filter((file) => file.entries.length > 0).map((file) => file.name)).toEqual([
      'spots-2',
    ]);
    const none = await hostSitemap(host.value, 'none');
    expect(none.files.every((file) => file.entries.length === 0)).toBe(true);
    // The index still has every file's date without the entries.
    expect(indexEntries(none).some((file) => file.lastModified)).toBe(true);
  });

  it('is one plain file on the other hosts, as before', async () => {
    for (const app of ['swipe', 'videochat']) {
      const sitemap = await hostSitemap(`${app}.neoqlick.com`);
      expect(sitemap.index).toBe(false);
      expect(sitemap.files).toHaveLength(1);
    }
    expect((await hostSitemap('neoqlick.com')).index).toBe(false);
  });
});

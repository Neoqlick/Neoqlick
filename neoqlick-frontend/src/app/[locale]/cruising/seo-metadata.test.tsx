import { createTranslator } from 'use-intl';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import de from '@/messages/de.json';
import en from '@/messages/en.json';
import es from '@/messages/es.json';
import fr from '@/messages/fr.json';
import itMessages from '@/messages/it.json';
import pt from '@/messages/pt.json';
import ptBr from '@/messages/pt-br.json';
import { withFallback, type Messages } from '@/i18n/messages';
import { PLACE_COUNTRIES } from '@/lib/countries';
import { DESCRIPTION_MAX, TITLE_MAX } from '@/lib/seo-text';

const LOCALES = { en, es, fr, de, it: itMessages, pt, 'pt-br': ptBr } as unknown as Record<
  string,
  Messages
>;
const MESSAGES = (locale: string) => withFallback(LOCALES[locale]!, en as unknown as Messages);

const api = vi.hoisted(() => ({
  cities: {} as Record<string, unknown>,
  spots: {} as Record<string, unknown>,
  countries: [] as unknown[],
  user: null as unknown,
  status: null as unknown,
}));

vi.mock('@/lib/env', () => ({ env: { SITE_URL: 'https://neoqlick.com' } }));
vi.mock('react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react')>()),
  cache: <T,>(fn: T) => fn,
}));
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('NOT_FOUND');
  },
}));
vi.mock('next-intl/server', () => ({
  getTranslations: async ({ locale, namespace }: { locale: string; namespace: string }) =>
    createTranslator({ locale, messages: MESSAGES(locale), namespace } as never),
  getLocale: async () => 'en',
  setRequestLocale: () => undefined,
}));
vi.mock('@/i18n/navigation', () => ({ Link: () => null }));
vi.mock('@/lib/auth/session', () => ({ getCurrentUser: async () => api.user }));
vi.mock('@/lib/webapp-request', () => ({ requestWebapp: async () => 'cruising' }));
vi.mock('@/lib/api/cruising-community', () => ({ listCruisingSafetyInBox: async () => [] }));
vi.mock('@/lib/api/cruising-map', () => ({ getSatelliteConfig: async () => null }));
vi.mock('@/lib/api/cruising-safety', () => ({
  getHealthCenterPlaces: async () => [],
  listHealthCenters: async () => [],
}));
vi.mock('@/lib/api/cruising', () => ({
  getCruisingCity: async (country: string, slug: string) =>
    api.cities[`${country}/${slug}`] ?? null,
  getCruisingSpot: async (slug: string) => api.spots[slug] ?? null,
  getCruisingPlaces: async () => ({ countries: api.countries }),
  getCruisingStatus: async () => api.status,
  getCruisingOverview: async () => null,
  listCruisingActive: async () => [],
}));
for (const component of [
  'CityMap',
  'CityCommunity',
  'CruisingMap',
  'OnboardingTour',
  'HealthCentersMap',
  'FavoriteStar',
  'ReportDetails',
  'SpotHours',
  'SpotMeetups',
  'SpotPresence',
  'SpotSafetyAlerts',
  'SpotLocationMap',
  'SpotReviews',
]) {
  vi.doMock(`@/components/cruising/${component}`, () => ({ [component]: () => null }));
}

const { generateMetadata: home } = await import('./page');
const { generateMetadata: places } = await import('./places/page');
const { generateMetadata: country } = await import('./places/[country]/page');
const { generateMetadata: city } = await import('./places/[country]/[city]/page');
const { generateMetadata: spot } = await import('./spots/[slug]/page');
const { generateMetadata: map } = await import('./map/page');
const { generateMetadata: health } = await import('./health/page');
const { generateMetadata: rules } = await import('./rules/page');
const { generateMetadata: takedown } = await import('./takedown/page');
const { generateMetadata: cruisingLayout } = await import('./layout');
const { generateMetadata: swipeLayout } = await import('../swipe/layout');
const { generateMetadata: videochatLayout } = await import('../videochat/layout');
const { generateMetadata: portalHome } = await import('../neoqlick/page');
const { generateMetadata: videochatHome } = await import('../videochat/page');

type Meta = Awaited<ReturnType<typeof home>>;
const LANGS = ['en', 'es', 'fr', 'de', 'it', 'pt', 'pt-br'];

function titleOf(meta: Meta): string {
  const title = meta.title as { absolute: string };
  return title.absolute;
}
function ogOf(meta: Meta) {
  return meta.openGraph as unknown as Record<string, unknown> & {
    images: { url: string; alt: string }[];
  };
}
const twitterOf = (meta: Meta) => meta.twitter as unknown as Record<string, unknown>;

const params = (locale: string) => ({ params: Promise.resolve({ locale }) });

const place = (id: string) => ({
  id,
  slug: `s-${id}`,
  name: `Place ${id}`,
  type: 'SAUNA',
  lat: 40,
  lng: -3,
  ratingAvg: 0,
  ratingCount: 0,
});
function cityData(name: string, slug: string, count: number, countryCode = 'ES') {
  return {
    countryCode,
    city: name,
    citySlug: slug,
    items: Array.from({ length: count }, (_, i) => place(String(i))),
  };
}

beforeEach(() => {
  api.cities = {};
  api.spots = {};
  api.countries = [];
  api.user = null;
  api.status = null;
});

/** What every inner page owes Open Graph and Twitter: the site name, language, image and its own title. */
function expectShared(meta: Meta, locale: string, path: string) {
  const title = titleOf(meta);
  const og = ogOf(meta);
  expect(og.siteName).toBe('Neoqlick Cruising');
  expect(og.type).toBe('website');
  expect(og.title).toBe(title);
  expect(og.url).toBe(`/${locale}${path}`);
  expect(og.locale).toMatch(/^[a-z]{2}_[A-Z]{2}$/);
  expect((og.alternateLocale as string[]).length).toBe(6);
  expect(og.images[0]?.url).toBe(`/${locale}/og`);
  expect(og.images[0]?.alt).toBe(title);
  const twitter = twitterOf(meta);
  expect(twitter.card).toBe('summary_large_image');
  expect(twitter.title).toBe(title);
  expect(twitter.description).toBe(meta.description);
  expect(meta.alternates?.canonical).toBe(`https://cruising.neoqlick.com/${locale}${path}`);
  expectHreflang(meta, path);
}

/** The hreflang of a page: the host's seven languages by their BCP 47 tags, and x-default in English. */
function expectHreflang(meta: Meta, path: string) {
  const languages = meta.alternates?.languages as Record<string, string>;
  expect(Object.keys(languages).sort()).toEqual([
    'de',
    'en',
    'es',
    'fr',
    'it',
    'pt-BR',
    'pt-PT',
    'x-default',
  ]);
  expect(languages['pt-BR']).toBe(`https://cruising.neoqlick.com/pt-br${path}`);
  expect(languages['pt-PT']).toBe(`https://cruising.neoqlick.com/pt${path}`);
  expect(languages['x-default']).toBe(`https://cruising.neoqlick.com/en${path}`);
}

function expectLengths(meta: Meta, label: string) {
  expect(titleOf(meta).length, `${label} title: ${titleOf(meta)}`).toBeLessThanOrEqual(TITLE_MAX);
  expect(titleOf(meta).length, `${label} title`).toBeGreaterThan(15);
  const description = String(meta.description);
  expect(description.length, `${label} description: ${description}`).toBeLessThanOrEqual(
    DESCRIPTION_MAX,
  );
  expect(description.length, `${label} description`).toBeGreaterThan(50);
}

describe.each(LANGS)('Cruising metadata in %s', (locale) => {
  it('gives each fixed page its own title and description within the limits, and the shared cards', async () => {
    const pages: [string, Meta, string][] = [
      ['home', await home(params(locale)), ''],
      ['places', await places(params(locale)), '/places'],
      ['map', await map(params(locale)), '/map'],
      ['health', await health(params(locale)), '/health'],
      ['rules', await rules(params(locale)), '/rules'],
      ['takedown', await takedown(params(locale)), '/takedown'],
    ];
    const titles = new Set<string>();
    for (const [name, meta, path] of pages) {
      expectLengths(meta, `${locale} ${name}`);
      expectShared(meta, locale, path);
      titles.add(titleOf(meta));
    }
    expect(titles.size).toBe(pages.length);
  });

  it('takes `rating: adult` off the pages that are not explicit and keeps it on the map and the spots', async () => {
    const rating = (meta: Meta) => meta.other?.rating;
    expect(rating(await home(params(locale)))).toBe('');
    expect(rating(await health(params(locale)))).toBe('');
    expect(rating(await rules(params(locale)))).toBe('');
    expect(rating(await takedown(params(locale)))).toBe('');
    // The places show names, counts and ratings of venues, no member's media or words.
    expect(rating(await places(params(locale)))).toBe('');
    expect(rating(await map(params(locale)))).toBe('adult');
  });

  it('keeps the label on a city page for a member who has entered, and takes it off for anyone else', async () => {
    api.cities['ES/madrid'] = cityData('Madrid', 'madrid', 3);
    const meta = () =>
      city({
        params: Promise.resolve({ locale, country: 'es', city: 'madrid' }),
        searchParams: Promise.resolve({}),
      });
    expect((await meta()).other?.rating).toBe('');
    api.user = { id: 'u1' };
    api.status = { onboarded: false };
    expect((await meta()).other?.rating).toBe('');
    api.status = { onboarded: true };
    expect((await meta()).other?.rating).toBe('adult');
    api.user = null;
    api.status = null;
  });

  it('writes the city title and description with the real count, however long the name', async () => {
    const names: [string, string][] = [
      ['Madrid', 'madrid'],
      ['San Cristóbal de La Laguna', 'san-cristobal-de-la-laguna'],
      ['Santiago de Compostela', 'santiago-de-compostela'],
      ['Villanueva de la Serena del Campo Grande', 'villanueva'],
    ];
    for (const [name, slug] of names) {
      for (const count of [1, 9, 126]) {
        api.cities[`ES/${slug}`] = cityData(name, slug, count);
        const meta = await city({
          params: Promise.resolve({ locale, country: 'es', city: slug }),
          searchParams: Promise.resolve({}),
        });
        expectLengths(meta, `${locale} ${name} ${count}`);
        expectShared(meta, locale, `/places/es/${slug}`);
        // A short name keeps the number in the title; the description always has it.
        if (name === 'Madrid') expect(titleOf(meta)).toContain(String(count));
        expect(String(meta.description)).toContain(String(count));
        expect(meta.other?.rating).toBe('');
      }
    }
  });

  it('keeps a filtered city list out of the index and its canonical on the city', async () => {
    api.cities['ES/madrid'] = cityData('Madrid', 'madrid', 3);
    const meta = await city({
      params: Promise.resolve({ locale, country: 'es', city: 'madrid' }),
      searchParams: Promise.resolve({ type: 'SAUNA' }),
    });
    expect(meta.robots).toEqual({ index: false, follow: true });
    expect(meta.alternates?.canonical).toBe(
      `https://cruising.neoqlick.com/${locale}/places/es/madrid`,
    );
  });

  it('writes a country title and description for every country a place can be in', async () => {
    for (const code of PLACE_COUNTRIES) {
      api.countries = [
        { countryCode: code, count: 126, cities: Array.from({ length: 29 }, () => ({})) },
      ];
      const meta = await country({
        params: Promise.resolve({ locale, country: code.toLowerCase() }),
      });
      expectLengths(meta, `${locale} ${code}`);
      expectShared(meta, locale, `/places/${code.toLowerCase()}`);
      expect(titleOf(meta)).toContain('29');
      expect(meta.other?.rating).toBe('');
    }
  });

  it('writes a spot title from its name, with or without a description of its own', async () => {
    api.spots['sauna-paraiso'] = {
      slug: 'sauna-paraiso',
      name: 'Sauna Paraíso',
      city: 'Madrid',
      countryCode: 'ES',
      description: 'Una sauna grande. '.repeat(30),
    };
    api.spots['sin-texto'] = {
      ...(api.spots['sauna-paraiso'] as object),
      slug: 'sin-texto',
      description: '',
    };
    // A description of blanks counts as none: the fallback is written, not an empty tag.
    api.spots['en-blanco'] = {
      ...(api.spots['sauna-paraiso'] as object),
      slug: 'en-blanco',
      description: '   \n  ',
    };
    const blank = await spot({ params: Promise.resolve({ locale, slug: 'en-blanco' }) });
    expect((blank.description ?? '').length).toBeGreaterThan(40);
    expect(blank.description).toBe(
      (await spot({ params: Promise.resolve({ locale, slug: 'sin-texto' }) })).description,
    );
    for (const slug of ['sauna-paraiso', 'sin-texto']) {
      const meta = await spot({ params: Promise.resolve({ locale, slug }) });
      expectLengths(meta, `${locale} ${slug}`);
      expectShared(meta, locale, `/spots/${slug}`);
      expect(titleOf(meta)).toContain('Sauna Paraíso');
      expect(titleOf(meta)).toContain('Madrid');
    }
  });

  it('leaves a missing city, country or spot with no address, card or robots tag of its own', async () => {
    const missing: Meta[] = [
      await city({
        params: Promise.resolve({ locale, country: 'es', city: 'nowhere' }),
        searchParams: Promise.resolve({}),
      }),
      await country({ params: Promise.resolve({ locale, country: 'es' }) }),
      await spot({ params: Promise.resolve({ locale, slug: 'nothing' }) }),
    ];
    for (const meta of missing) {
      // `null` removes the layout's tag: Next.js writes the one `noindex` of a 404 itself.
      expect(meta.robots).toBeNull();
      expect(meta.alternates).toBeNull();
      expect(meta.openGraph).toBeNull();
      expect(meta.twitter).toBeNull();
      expect(meta.other?.rating).toBe('');
      expect(titleOf(meta)).toBe(
        createTranslator({ locale, messages: MESSAGES(locale), namespace: 'NotFound' } as never)(
          'metaTitle',
        ),
      );
    }
  });
});

describe('the words of a country in a sentence, as the pages write them', () => {
  const titleFor = async (locale: string, code: string, cities = 29) => {
    api.countries = [
      { countryCode: code, count: 126, cities: Array.from({ length: cities }, () => ({})) },
    ];
    return titleOf(
      await country({ params: Promise.resolve({ locale, country: code.toLowerCase() }) }),
    );
  };

  it('fixes the French "de Espagne" and the other prepositions', async () => {
    expect(await titleFor('fr', 'ES')).toContain('en Espagne');
    expect(await titleFor('fr', 'PT')).toContain('au Portugal');
    expect(await titleFor('fr', 'US')).toContain('aux États-Unis');
    expect(await titleFor('fr', 'CU')).toContain('à Cuba');
    expect(await titleFor('en', 'NL')).toContain('in the Netherlands');
    expect(await titleFor('de', 'CH')).toContain('in der Schweiz');
    expect(await titleFor('it', 'US')).toContain('negli Stati Uniti');
    expect(await titleFor('pt', 'GR')).toContain('na Grécia');
    expect(await titleFor('pt-br', 'GR')).toContain('na Grécia');
    expect(await titleFor('es', 'ES')).toContain('en España');
  });

  it('writes "of the country" where it reads better: the descriptions of a country', async () => {
    const descriptionFor = async (loc: string, code: string) => {
      api.countries = [{ countryCode: code, count: 5, cities: [{}] }];
      const meta = await country({
        params: Promise.resolve({ locale: loc, country: code.toLowerCase() }),
      });
      return meta.description ?? '';
    };
    expect(await descriptionFor('es', 'ES')).toContain('Ciudades de España con');
    expect(await descriptionFor('fr', 'ES')).toContain('Les villes d’Espagne qui');
    expect(await descriptionFor('fr', 'PT')).toContain('Les villes du Portugal qui');
    expect(await descriptionFor('pt', 'GR')).toContain('Cidades da Grécia com');
    expect(await descriptionFor('pt-br', 'GR')).toContain('Cidades da Grécia com');
    expect(await descriptionFor('it', 'ES')).toContain('Città della Spagna con');
    expect(await descriptionFor('de', 'CH')).toContain('Städte in der Schweiz mit');
    expect(await descriptionFor('en', 'ES')).toContain('Cities in Spain with');
  });

  it('never writes "de" or "en" before the French name of a country that needs "d’" or "au"', async () => {
    for (const code of PLACE_COUNTRIES) {
      api.countries = [{ countryCode: code, count: 5, cities: [{}] }];
      const meta = await country({ params: Promise.resolve({ locale: 'fr', country: code }) });
      expect(String(meta.description), code).not.toMatch(/\bde [AEIOUÉÈ]/);
      expect(String(meta.description), code).not.toMatch(/\bde (Allemagne|Espagne|Italie)\b/);
    }
  });
});

describe.each(LANGS)('hreflang of the portal and of Videochat in %s', (locale) => {
  it('lists both Portuguese by country on the portal, with x-default in English', async () => {
    const languages = (await portalHome(params(locale))).alternates?.languages as Record<
      string,
      string
    >;
    expect(Object.keys(languages).sort()).toEqual([
      'de',
      'en',
      'es',
      'fr',
      'it',
      'pt-BR',
      'pt-PT',
      'x-default',
    ]);
    expect(languages['pt-BR']).toBe('/pt-br');
    expect(languages['pt-PT']).toBe('/pt');
    expect(languages['x-default']).toBe('/en');
  });

  it('lists both Portuguese by country on Videochat, on its own host', async () => {
    const languages = (await videochatHome(params(locale))).alternates?.languages as Record<
      string,
      string
    >;
    expect(Object.keys(languages).sort()).toEqual([
      'de',
      'en',
      'es',
      'fr',
      'it',
      'pt-BR',
      'pt-PT',
      'x-default',
    ]);
    expect(languages['pt-BR']).toBe('https://videochat.neoqlick.com/pt-br');
    expect(languages['pt-PT']).toBe('https://videochat.neoqlick.com/pt');
    expect(languages['x-default']).toBe('https://videochat.neoqlick.com/en');
  });
});

describe('the brand after a title and the portal’s cards', () => {
  it.each(['en', 'es', 'fr', 'de', 'it', 'pt', 'pt-br'])(
    'is "· Neoqlick" in the title template of every app layout (%s)',
    async (locale) => {
      for (const layout of [cruisingLayout, swipeLayout, videochatLayout]) {
        const meta = await layout({ params: Promise.resolve({ locale }), children: null });
        expect((meta.title as { template: string }).template).toBe('%s · Neoqlick');
      }
    },
  );

  it.each(['en', 'es', 'fr', 'de', 'it', 'pt', 'pt-br'])(
    'gives the portal’s home the same title and image for Twitter as for Open Graph (%s)',
    async (locale) => {
      const meta = await portalHome({ params: Promise.resolve({ locale }) });
      const og = meta.openGraph as { title: string; images: unknown };
      const twitter = meta.twitter as { title: string; images: unknown };
      expect(twitter.title).toBe(og.title);
      expect(twitter.images).toEqual(og.images);
    },
  );
});

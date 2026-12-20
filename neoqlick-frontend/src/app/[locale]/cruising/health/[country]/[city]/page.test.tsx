import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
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
import { DESCRIPTION_MAX, TITLE_MAX } from '@/lib/seo-text';
import { ptBrViolations } from '@/lib/pt-br-style';

const CATALOGUES = { en, es, fr, de, it: itMessages, pt, 'pt-br': ptBr } as unknown as Record<
  string,
  Messages
>;
const LOCALES = Object.keys(CATALOGUES);

const api = vi.hoisted(() => ({
  centers: [] as Record<string, unknown>[],
  cities: [] as { citySlug: string; count: number; indexableCount: number }[],
  placesFail: false,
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
    createTranslator({
      locale,
      messages: withFallback(CATALOGUES[locale]!, en as unknown as Messages),
      namespace,
    } as never),
}));
vi.mock('@/i18n/navigation', () => ({
  Link: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
vi.mock('@/lib/api/cruising-safety', () => ({
  listCityHealthCenters: async (countryCode: string, citySlug: string) =>
    api.centers.filter((c) => c.countryCode === countryCode && c.citySlug === citySlug),
}));
vi.mock('@/lib/api/cruising', () => ({
  getCruisingPlaces: async () => {
    if (api.placesFail) throw new Error('API down');
    return { countries: [{ countryCode: 'ES', count: 9, cities: api.cities }] };
  },
}));

const center = (
  id: string,
  citySlug: string,
  city: string,
  over: Record<string, unknown> = {},
) => ({
  id,
  name: `Centre ${id}`,
  address: `Street ${id}`,
  lat: 40,
  lng: -3,
  countryCode: 'ES',
  city,
  citySlug,
  url: null,
  phone: null,
  free: true,
  anonymous: false,
  rapid: true,
  ...over,
});

const { default: Page, generateMetadata } = await import('./page');

const props = (locale: string, country = 'es', city = 'madrid') => ({
  params: Promise.resolve({ locale, country, city }),
});
const render = async (locale = 'en', country = 'es', city = 'madrid') =>
  renderToStaticMarkup((await Page(props(locale, country, city))) as ReactElement);
const meta = (locale = 'en', country = 'es', city = 'madrid') =>
  generateMetadata(props(locale, country, city));

beforeEach(() => {
  api.centers = [
    center('1', 'madrid', 'Madrid', { phone: '+34 91 000 00 00', url: 'https://example.org/x' }),
    center('2', 'madrid', 'Madrid', { free: false, rapid: false }),
    center('3', 'vera', 'Vera'),
  ];
  api.cities = [
    { citySlug: 'madrid', count: 3, indexableCount: 3 },
    { citySlug: 'vera', count: 2, indexableCount: 2 },
  ];
  api.placesFail = false;
});

describe('the health page of a city', () => {
  it('shows the centres of that city only, with their tags, address and contact', async () => {
    const html = await render();
    expect(html).toContain('Where to get tested in Madrid');
    expect(html).toContain('2 testing centres chosen by the team in Madrid (Spain)');
    expect(html).toContain('Centre 1');
    expect(html).toContain('Centre 2');
    expect(html).not.toContain('Centre 3');
    expect(html).toContain('Street 1');
    expect(html).toContain('Free');
    expect(html).toContain('Rapid tests');
    expect(html).toContain('href="tel:+34910000000"');
    expect(html).toContain('example.org');
    expect(html.match(/<h1/g)).toHaveLength(1);
  });

  it('carries the same short guide in every city, and says it is not medical advice', async () => {
    const madrid = await render();
    api.centers.push(center('9', 'sevilla', 'Sevilla'), center('10', 'sevilla', 'Sevilla'));
    const sevilla = await render('en', 'es', 'sevilla');
    for (const html of [madrid, sevilla]) {
      expect(html).toContain('Testing, PrEP and PEP: the basics');
      expect(html).toContain('PrEP');
      expect(html).toContain('PEP');
      expect(html).toContain('72 hours');
      expect(html).toContain('not medical advice');
    }
    const guide = (html: string) => html.slice(html.indexOf('id="health-city-guide"'));
    const text = (html: string) => guide(html).replace(/<[^>]+>/g, '|');
    // Everything from the guide's heading on is the same words, bar the links that follow it.
    expect(text(madrid).split('|').slice(0, 12)).toEqual(text(sevilla).split('|').slice(0, 12));
  });

  it('has a breadcrumb that equals its markup, the one organization and no clinic list', async () => {
    const html = await render();
    expect(html).toContain('<nav aria-label="Where you are"');
    expect(html).toContain('href="/cruising/health"');
    expect(html).toContain('aria-current="page">Madrid');
    const block = html.match(/<script type="application\/ld\+json">(.*?)<\/script>/)?.[1];
    expect(block).toBeTruthy();
    const nodes = (JSON.parse(block!) as { '@graph': Record<string, unknown>[] })['@graph'];
    const types = nodes.map((node) => node['@type']);
    expect(types).toEqual(['WebPage', 'BreadcrumbList', 'Organization']);
    const crumbs = (nodes[1] as { itemListElement: { name: string; item: string }[] })
      .itemListElement;
    expect(crumbs.map((c) => c.name)).toEqual(['Testing centres', 'Madrid']);
    expect(crumbs[1]!.item).toBe('https://cruising.neoqlick.com/en/health/es/madrid');
    expect(nodes[0]).toMatchObject({
      publisher: { '@id': 'https://neoqlick.com/#org' },
      breadcrumb: { '@id': 'https://cruising.neoqlick.com/en/health/es/madrid#breadcrumb' },
    });
    expect(html).not.toContain('MedicalClinic');
    expect(html).not.toContain('MedicalOrganization');
  });

  it('links the city’s Cruising page only when that city is indexed', async () => {
    const linked = await render();
    expect(linked).toContain('href="/cruising/places/es/madrid"');
    expect(linked).toContain('Gay cruising spots in Madrid');
    api.cities = [{ citySlug: 'madrid', count: 2, indexableCount: 2 }];
    const thin = await render();
    expect(thin).not.toContain('places/es/madrid');
    api.placesFail = true;
    const unknown = await render();
    expect(unknown).not.toContain('places/es/madrid');
    expect(unknown).toContain('Centre 1');
    expect(unknown).toContain('href="/cruising/health"');
  });

  it('is indexed from two centres and carries no markup, noindex or canonical change below', async () => {
    const indexed = await meta();
    expect(indexed.robots).toBeUndefined();
    expect(indexed.alternates?.canonical).toBe('https://cruising.neoqlick.com/en/health/es/madrid');
    expect(indexed.other?.rating).toBe('');
    const one = await meta('en', 'es', 'vera');
    expect(one.robots).toEqual({ index: false, follow: true });
    expect(one.alternates?.canonical).toBe('https://cruising.neoqlick.com/en/health/es/vera');
    const html = await render('en', 'es', 'vera');
    expect(html).toContain('Centre 3');
    expect(html).not.toContain('application/ld+json');
  });

  it('is a 404 with no canonical for a city without centres or a malformed address', async () => {
    for (const [country, city] of [
      ['es', 'nowhere'],
      ['zz', 'madrid'],
      ['es', 'Bad_Slug'],
      ['spain', 'madrid'],
    ] as const) {
      await expect(render('en', country, city), `${country}/${city}`).rejects.toThrow('NOT_FOUND');
      const missing = await meta('en', country, city);
      expect(missing.alternates, `${country}/${city}`).toBeNull();
      expect(missing.other).toEqual({ rating: '' });
    }
  });

  it.each(LOCALES)('writes the title, description and guide in %s within the limits', async (l) => {
    const m = await meta(l);
    const title = String((m.title as { absolute: string }).absolute);
    expect(title.length).toBeLessThanOrEqual(TITLE_MAX);
    expect(title).toContain('Madrid');
    expect(String(m.description).length).toBeLessThanOrEqual(DESCRIPTION_MAX);
    expect(String(m.description)).toContain('Madrid');
    expect(m.alternates?.canonical).toBe(`https://cruising.neoqlick.com/${l}/health/es/madrid`);
    const html = await render(l);
    // No English left behind in another language's guide.
    if (l !== 'en') {
      expect(html).not.toContain('Testing, PrEP and PEP');
      expect(html).not.toContain('Where to get tested');
    }
    expect(html).toContain('72');
  });

  it.each(LOCALES)('never says in %s that HIV is cured, only that bacterial STIs are', (l) => {
    const text = (CATALOGUES[l] as unknown as Record<string, Record<string, string>>)
      .CruisingHealthCenters!.guidanceTreatText!;
    const bacterial = text.search(/batteri|bacteri|bactéri|Bakteri/i);
    expect(bacterial, l).toBeGreaterThan(0);
    // What is said about HIV (before the bacterial STIs) names no cure, except to deny one.
    const about = text.slice(0, bacterial).replace('non si guarisce', '');
    expect(about, l).not.toMatch(/guar|cura|curan|curam|cure|guér|guéri|heil|curable/i);
    expect(text.slice(bacterial), l).toMatch(/cur|guar|guér|heil/i);
  });

  it('has every new text in all seven languages, and Brazilian Portuguese in its own words', () => {
    const keys = Object.keys(
      (en as unknown as Record<string, Record<string, string>>).CruisingHealthCenters,
    );
    for (const l of LOCALES) {
      const own = (CATALOGUES[l] as unknown as Record<string, Record<string, string>>)
        .CruisingHealthCenters!;
      expect(Object.keys(own).sort(), l).toEqual([...keys].sort());
    }
    const brazilian = JSON.stringify(
      (ptBr as unknown as Record<string, unknown>).CruisingHealthCenters,
    );
    expect(ptBrViolations(brazilian)).toEqual([]);
  });
});

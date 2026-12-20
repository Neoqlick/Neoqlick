import { renderToStaticMarkup } from 'react-dom/server';
import { createTranslator } from 'use-intl';
import { describe, expect, it, vi } from 'vitest';
import en from '@/messages/en.json';
import es from '@/messages/es.json';

vi.mock('next-intl/server', () => ({
  getTranslations: async ({ locale, namespace }: { locale: string; namespace: string }) =>
    createTranslator({ locale, messages: locale === 'es' ? es : en, namespace } as never),
}));
vi.mock('@/lib/webapp-seo', () => ({ webappOrigin: () => 'https://cruising.neoqlick.com' }));

const { OsmFooter, OsmNotice, OsmWebsite } = await import('./OsmNotice');

const osm = {
  type: 'node' as const,
  id: '42',
  url: 'https://www.openstreetmap.org/node/42',
  website: 'https://sauna.example.org/en',
};

describe('the notice of an imported spot', () => {
  it('has the credit with its two links, the element at the source and the open file', async () => {
    const html = renderToStaticMarkup(await OsmNotice({ locale: 'en', osm }));
    expect(html).toContain('Venue data ©');
    expect(html).toContain('href="https://www.openstreetmap.org/copyright"');
    expect(html).toContain('>OpenStreetMap</a>');
    expect(html).toContain('href="https://opendatacommons.org/licenses/odbl/1-0/"');
    expect(html).toContain('>ODbL</a>');
    expect(html).toContain('href="https://www.openstreetmap.org/node/42"');
    expect(html).toContain('href="https://cruising.neoqlick.com/osm-data.geojson"');
  });

  it('is in the language of the page', async () => {
    const html = renderToStaticMarkup(await OsmNotice({ locale: 'es', osm }));
    expect(html).toContain('Datos de locales © colaboradores de');
    expect(html).not.toContain('Venue data');
  });

  it('leaves the element link out for a list or a city, and for an address that is not the site’s', async () => {
    expect(renderToStaticMarkup(await OsmNotice({ locale: 'en' }))).not.toContain('/node/');
    const odd = renderToStaticMarkup(
      await OsmNotice({ locale: 'en', osm: { ...osm, url: 'https://evil.example/node/42' } }),
    );
    expect(odd).not.toContain('evil.example');
  });
});

describe('the venue’s website', () => {
  it('is a plain link to the host name that opens apart and is not followed', async () => {
    const html = renderToStaticMarkup(await OsmWebsite({ locale: 'en', osm }));
    expect(html).toContain('href="https://sauna.example.org/en"');
    expect(html).toContain('>sauna.example.org</a>');
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="nofollow noopener noreferrer"');
  });

  it('is nothing when the spot has none, or when it is not a web address', async () => {
    expect(
      renderToStaticMarkup(await OsmWebsite({ locale: 'en', osm: { ...osm, website: null } })),
    ).toBe('');
    expect(renderToStaticMarkup(await OsmWebsite({ locale: 'en', osm: null }))).toBe('');
    expect(
      renderToStaticMarkup(
        await OsmWebsite({ locale: 'en', osm: { ...osm, website: 'javascript:alert(1)' } }),
      ),
    ).toBe('');
  });
});

describe('the footer of the places pages', () => {
  it('names the licence and links the open file', async () => {
    const html = renderToStaticMarkup(await OsmFooter({ locale: 'en' }));
    expect(html).toContain('under the ODbL');
    expect(html).toContain('href="https://cruising.neoqlick.com/osm-data.geojson"');
    expect(html).toContain('href="https://opendatacommons.org/licenses/odbl/1-0/"');
  });
});

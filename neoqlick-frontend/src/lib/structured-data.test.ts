import { describe, expect, it } from 'vitest';
import { SPOT_TYPES } from './cruising';
import { placesTrail, trailCrumbs, trailItems } from './cruising-trail';
import {
  breadcrumbJsonLd,
  graph,
  itemListJsonLd,
  jsonLdText,
  portalJsonLd,
  SPOT_SCHEMA_TYPE,
  spotJsonLd,
  videochatJsonLd,
  videochatPageJsonLd,
  type SpotLd,
} from './structured-data';
import { faqJsonLd } from './city-content';

describe('jsonLdText', () => {
  it('escapes what could close the script tag or break a line', () => {
    const text = jsonLdText({ a: '</script><!--', b: 'x\u2028y\u2029z' });
    expect(text).not.toContain('<');
    expect(text).not.toContain('\u2028');
    expect(text).not.toContain('\u2029');
    expect(JSON.parse(text)).toEqual({ a: '</script><!--', b: 'x\u2028y\u2029z' });
  });
});

describe('the Cruising trail', () => {
  const trail = placesTrail({
    places: 'Lugares',
    country: { code: 'ES', name: 'España' },
    city: { slug: 'madrid', name: 'Madrid' },
    spot: { slug: 'sauna-x', name: 'Sauna X' },
  });
  const url = (path: string) => `https://cruising.neoqlick.com/es${path}`;

  it('goes from Places to the page itself', () => {
    expect(trail.map((step) => step.path)).toEqual([
      '/places',
      '/places/es',
      '/places/es/madrid',
      '/spots/sauna-x',
    ]);
  });

  it('shows the same names and addresses the structured data gives, the page itself last', () => {
    const items = trailItems(trail);
    const crumbs = trailCrumbs(trail, url);
    expect(items.map((item) => item.name)).toEqual(crumbs.map((crumb) => crumb.name));
    expect(items.map((item) => item.href)).toEqual([
      '/cruising/places',
      '/cruising/places/es',
      '/cruising/places/es/madrid',
      undefined,
    ]);
    expect(crumbs.at(-1)?.url).toBe('https://cruising.neoqlick.com/es/spots/sauna-x');
  });

  it('stops at the country on a country page', () => {
    expect(placesTrail({ places: 'P', country: { code: 'FR', name: 'France' } })).toHaveLength(2);
  });
});

describe('breadcrumbJsonLd and itemListJsonLd', () => {
  it('number the steps from 1 in order', () => {
    const crumbs = [
      { name: 'A', url: 'https://x/a' },
      { name: 'B', url: 'https://x/b' },
    ];
    expect(breadcrumbJsonLd(crumbs)).toEqual({
      '@type': 'BreadcrumbList',
      itemListElement: [
        { '@type': 'ListItem', position: 1, name: 'A', item: 'https://x/a' },
        { '@type': 'ListItem', position: 2, name: 'B', item: 'https://x/b' },
      ],
    });
    expect(itemListJsonLd(crumbs)).toMatchObject({
      '@type': 'ItemList',
      numberOfItems: 2,
      itemListElement: [
        { position: 1, url: 'https://x/a', name: 'A' },
        { position: 2, url: 'https://x/b', name: 'B' },
      ],
    });
  });
});

describe('portalJsonLd', () => {
  const data = portalJsonLd({
    site: 'https://neoqlick.com/',
    locale: 'es',
    name: 'Neoqlick',
    logoPath: '/neoqlick/png/neoqlick-symbol-512.png',
    email: 'hello@neoqlick.com',
  }) as { '@graph': Record<string, unknown>[] };

  it('is a WebSite and an Organization that refer to each other', () => {
    const [site, org] = data['@graph'];
    expect(JSON.stringify(data)).not.toContain('com//');
    expect(site).toMatchObject({
      '@type': 'WebSite',
      '@id': 'https://neoqlick.com/#website',
      name: 'Neoqlick',
      url: 'https://neoqlick.com/es',
      publisher: { '@id': org?.['@id'] },
    });
    expect(org).toMatchObject({
      '@type': 'Organization',
      name: 'Neoqlick',
      url: 'https://neoqlick.com/',
      logo: { url: 'https://neoqlick.com/neoqlick/png/neoqlick-symbol-512.png' },
    });
  });

  it('claims no search box and no social profile that does not exist', () => {
    expect(JSON.stringify(data)).not.toMatch(/SearchAction|sameAs|potentialAction/);
  });
});

describe('spotJsonLd', () => {
  const spot: SpotLd = {
    url: 'https://cruising.neoqlick.com/es/spots/sauna-x',
    name: 'Sauna X',
    description: 'A quiet sauna.',
    type: 'SAUNA',
    lat: 40.4,
    lng: -3.7,
    countryCode: 'ES',
    countryName: 'España',
    city: 'Madrid',
    amenities: ['Interior', 'Accesible'],
  };

  it('has a type for every kind of spot, a business subtype only for businesses', () => {
    expect(Object.keys(SPOT_SCHEMA_TYPE).sort()).toEqual([...SPOT_TYPES].sort());
    expect(SPOT_SCHEMA_TYPE.SAUNA).toBe('DaySpa');
    expect(SPOT_SCHEMA_TYPE.BAR_CLUB).toBe('BarOrPub');
    expect(SPOT_SCHEMA_TYPE.CINEMA).toBe('MovieTheater');
    expect(SPOT_SCHEMA_TYPE.FOREST).toBe('Place');
    expect(SPOT_SCHEMA_TYPE.REST_AREA).toBe('Place');
  });

  it('shows the place, the city it is in and the amenities in the page language', () => {
    expect(spotJsonLd(spot)).toMatchObject({
      '@type': 'DaySpa',
      name: 'Sauna X',
      description: 'A quiet sauna.',
      geo: { latitude: 40.4, longitude: -3.7 },
      address: { addressCountry: 'ES', addressLocality: 'Madrid' },
      containedInPlace: { name: 'Madrid', containedInPlace: { name: 'España' } },
      amenityFeature: [
        { '@type': 'LocationFeatureSpecification', name: 'Interior', value: true },
        { '@type': 'LocationFeatureSpecification', name: 'Accesible', value: true },
      ],
    });
  });

  it('leaves out an empty description and an empty list of amenities', () => {
    const node = spotJsonLd({ ...spot, description: '', amenities: [] });
    expect(node).not.toHaveProperty('description');
    expect(node).not.toHaveProperty('amenityFeature');
  });

  it('claims no rating and no opening hours', () => {
    expect(JSON.stringify(spotJsonLd(spot))).not.toMatch(
      /aggregateRating|review|openingHours|telephone|priceRange/i,
    );
  });
});

describe('videochatJsonLd', () => {
  const data = videochatJsonLd({
    site: 'https://neoqlick.com',
    url: 'https://videochat.neoqlick.com/es',
    locale: 'es',
    name: 'Videochat',
    description: 'Videochat aleatorio.',
    organization: 'Neoqlick',
    faq: [{ q: 'Q?', a: 'A.' }],
  }) as { '@graph': Record<string, unknown>[] };

  it('is a free web communication app, an organization and the FAQ', () => {
    const [app, org, faq] = data['@graph'];
    expect(app).toMatchObject({
      '@type': 'WebApplication',
      applicationCategory: 'CommunicationApplication',
      operatingSystem: 'Web',
      offers: { '@type': 'Offer', price: '0' },
    });
    expect(org).toMatchObject({ '@type': 'Organization', name: 'Neoqlick' });
    expect(JSON.stringify(data)).not.toContain('browserRequirements');
    expect(faq).toMatchObject({
      '@type': 'FAQPage',
      mainEntity: [{ name: 'Q?', acceptedAnswer: { text: 'A.' } }],
    });
  });
});

describe('videochatPageJsonLd', () => {
  const crumbs = [
    { name: 'Videochat', url: 'https://videochat.neoqlick.com/es' },
    { name: 'Seguridad', url: 'https://videochat.neoqlick.com/es/safe-video-chat' },
  ];
  const data = videochatPageJsonLd({
    site: 'https://neoqlick.com/',
    url: 'https://videochat.neoqlick.com/es/safe-video-chat',
    landingUrl: 'https://videochat.neoqlick.com/es',
    locale: 'pt-br',
    name: 'Seguro?',
    description: 'Como fica seguro.',
    organization: 'Neoqlick',
    crumbs,
    faq: [{ q: 'Q?', a: 'A.' }],
  }) as { '@graph': Record<string, unknown>[] };
  const [page, trail, org, faq] = data['@graph'] as [
    Record<string, unknown>,
    Record<string, unknown>,
    Record<string, unknown>,
    Record<string, unknown>,
  ];

  it('is a web page about the landing’s app, its breadcrumb, the one Organization and the FAQ', () => {
    expect(data['@graph'].map((node) => node['@type'])).toEqual([
      'WebPage',
      'BreadcrumbList',
      'Organization',
      'FAQPage',
    ]);
    expect(page).toMatchObject({
      name: 'Seguro?',
      description: 'Como fica seguro.',
      url: 'https://videochat.neoqlick.com/es/safe-video-chat',
      inLanguage: 'pt-BR',
      about: { '@id': 'https://videochat.neoqlick.com/es#app' },
      breadcrumb: { '@id': trail['@id'] },
      publisher: { '@id': org['@id'] },
    });
    expect(org['@id']).toBe('https://neoqlick.com/#org');
    expect(faq).toMatchObject({
      inLanguage: 'pt-BR',
      mainEntity: [{ '@type': 'Question', name: 'Q?', acceptedAnswer: { text: 'A.' } }],
    });
  });

  it('lists the breadcrumb as given, the page itself last', () => {
    expect(trail).toMatchObject({
      '@id': 'https://videochat.neoqlick.com/es/safe-video-chat#breadcrumb',
      itemListElement: [
        { position: 1, name: 'Videochat', item: 'https://videochat.neoqlick.com/es' },
        {
          position: 2,
          name: 'Seguridad',
          item: 'https://videochat.neoqlick.com/es/safe-video-chat',
        },
      ],
    });
  });

  it('claims no rating and no review', () => {
    expect(JSON.stringify(data)).not.toMatch(/aggregateRating|"Review"|"Rating"/);
  });
});

describe('one Organization', () => {
  it('has the same @id in the portal block and in the video chat block, and is its publisher', () => {
    const portal = portalJsonLd({
      site: 'https://neoqlick.com',
      locale: 'en',
      name: 'Neoqlick',
      logoPath: '/l.png',
      email: 'a@b.c',
    }) as { '@graph': Record<string, unknown>[] };
    const video = videochatJsonLd({
      site: 'https://neoqlick.com/',
      url: 'https://videochat.neoqlick.com/en',
      locale: 'en',
      name: 'V',
      description: 'd',
      organization: 'Neoqlick',
      faq: [],
    }) as { '@graph': Record<string, unknown>[] };
    const portalOrg = portal['@graph'].find((node) => node['@type'] === 'Organization');
    const videoOrg = video['@graph'].find((node) => node['@type'] === 'Organization');
    const app = video['@graph'].find((node) => node['@type'] === 'WebApplication');
    expect(portalOrg?.['@id']).toBe('https://neoqlick.com/#org');
    expect(videoOrg?.['@id']).toBe(portalOrg?.['@id']);
    expect(app?.publisher).toEqual({ '@id': portalOrg?.['@id'] });
  });
});

describe('graph', () => {
  it('puts the nodes under one context', () => {
    expect(graph({ '@type': 'A' }, { '@type': 'B' })).toEqual({
      '@context': 'https://schema.org',
      '@graph': [{ '@type': 'A' }, { '@type': 'B' }],
    });
  });
});

describe('inLanguage', () => {
  const graphOf = (value: unknown) => (value as { '@graph': Record<string, unknown>[] })['@graph'];

  it('is the BCP 47 tag, so the two Portuguese are told apart', () => {
    const portal = graphOf(
      portalJsonLd({
        site: 'https://neoqlick.com',
        locale: 'pt-br',
        name: 'Neoqlick',
        logoPath: '/l.png',
        email: 'a@b.c',
      }),
    );
    expect(portal.find((node) => node['@type'] === 'WebSite')?.inLanguage).toBe('pt-BR');
    const video = graphOf(
      videochatJsonLd({
        site: 'https://neoqlick.com/',
        url: 'https://videochat.neoqlick.com/pt-br',
        locale: 'pt',
        name: 'V',
        description: 'd',
        organization: 'Neoqlick',
        faq: [{ q: 'q', a: 'a' }],
      }),
    );
    expect(video.find((node) => node['@type'] === 'WebApplication')?.inLanguage).toBe('pt-PT');
    expect(video.find((node) => node['@type'] === 'FAQPage')?.inLanguage).toBe('pt-PT');
    expect(faqJsonLd([{ q: 'q', a: 'a' }], 'pt-br', 'https://x/pt-br').inLanguage).toBe('pt-BR');
  });
});

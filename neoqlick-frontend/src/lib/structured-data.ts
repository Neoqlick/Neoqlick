/**
 * schema.org structured data (JSON-LD) of the public pages. Pure builders: the page hands in what
 * it already shows, in its language, so a block never says more than the page. Nothing here reads
 * a member: no username, no member's text, no private page. Pages with `noindex` carry no block.
 */
import { htmlLangOf } from '@/i18n/routing';
import type { CruisingSpotType } from './cruising';

export type JsonLdNode = Record<string, unknown>;

const CONTEXT = 'https://schema.org';

/**
 * The text of a block as it goes into a `<script>`: `<` (so nothing can close the tag or open a
 * comment) and the line separators U+2028 and U+2029 are written as `\u` escapes.
 */
export function jsonLdText(data: JsonLdNode): string {
  return JSON.stringify(data)
    .replaceAll('<', '\\u003c')
    .replaceAll('\u2028', '\\u2028')
    .replaceAll('\u2029', '\\u2029');
}

/** One block of several nodes. */
export function graph(...nodes: JsonLdNode[]): JsonLdNode {
  return { '@context': CONTEXT, '@graph': nodes };
}

export type Crumb = { name: string; url: string };

/** A breadcrumb trail, in order, the page itself last; the same list the page shows. */
export function breadcrumbJsonLd(crumbs: readonly Crumb[]): JsonLdNode {
  return {
    '@type': 'BreadcrumbList',
    itemListElement: crumbs.map((crumb, index) => ({
      '@type': 'ListItem',
      position: index + 1,
      name: crumb.name,
      item: crumb.url,
    })),
  };
}

/** A list of pages in the order the page shows them. */
export function itemListJsonLd(items: readonly Crumb[]): JsonLdNode {
  return {
    '@type': 'ItemList',
    numberOfItems: items.length,
    itemListElement: items.map((item, index) => ({
      '@type': 'ListItem',
      position: index + 1,
      url: item.url,
      name: item.name,
    })),
  };
}

/** An address on a base, joined as a URL so a trailing slash on the base never makes `//`. */
export function joinUrl(path: string, base: string): string {
  return new URL(path, base).href;
}

/**
 * Neoqlick, the one operator of every block: a single `@id` on the portal's origin that the
 * portal, the video chat and any later block refer to, so search engines see one identity.
 */
export function organizationNode(site: string, name: string): JsonLdNode {
  return { '@type': 'Organization', '@id': joinUrl('/#org', site), name, url: joinUrl('/', site) };
}

/**
 * The portal's `WebSite` and `Organization`. The `WebSite` address is the localised home, which
 * is the page's canonical. There is no `SearchAction` (no search address exists: the map's search
 * runs in the browser) and no `sameAs` (no social profile exists yet).
 */
export function portalJsonLd(input: {
  site: string;
  locale: string;
  name: string;
  logoPath: string;
  email: string;
}): JsonLdNode {
  const { site, locale, name, logoPath, email } = input;
  return graph(
    {
      '@type': 'WebSite',
      '@id': joinUrl('/#website', site),
      name,
      url: joinUrl(`/${locale}`, site),
      inLanguage: htmlLangOf(locale),
      publisher: { '@id': joinUrl('/#org', site) },
    },
    {
      ...organizationNode(site, name),
      logo: { '@type': 'ImageObject', url: joinUrl(logoPath, site) },
      email,
    },
  );
}

/**
 * The schema.org type of a kind of spot: a business subtype where the kind is a business, a
 * natural or public place otherwise. Forests, rest areas and the rest stay plain `Place`.
 */
export const SPOT_SCHEMA_TYPE: Record<CruisingSpotType, string> = {
  BEACH: 'Beach',
  PARK: 'Park',
  FOREST: 'Place',
  REST_AREA: 'Place',
  SAUNA: 'DaySpa',
  BAR_CLUB: 'BarOrPub',
  CINEMA: 'MovieTheater',
  OTHER: 'Place',
};

export type SpotLd = {
  url: string;
  name: string;
  /** Already shortened; blank for none. */
  description: string;
  type: CruisingSpotType;
  lat: number;
  lng: number;
  countryCode: string;
  countryName: string;
  city: string;
  /** The amenities' names in the page's language, as the page shows them. */
  amenities: readonly string[];
};

/**
 * A spot. `geo` is there because the page shows the place on a map. There is no
 * `aggregateRating` (the public page shows the average but not the reviews, and review snippets
 * do not cover a place) and no opening hours (they are free text, not structured).
 */
export function spotJsonLd(spot: SpotLd): JsonLdNode {
  return {
    '@type': SPOT_SCHEMA_TYPE[spot.type],
    '@id': `${spot.url}#place`,
    name: spot.name,
    url: spot.url,
    ...(spot.description ? { description: spot.description } : {}),
    geo: { '@type': 'GeoCoordinates', latitude: spot.lat, longitude: spot.lng },
    address: {
      '@type': 'PostalAddress',
      addressCountry: spot.countryCode,
      addressLocality: spot.city,
    },
    containedInPlace: {
      '@type': 'City',
      name: spot.city,
      containedInPlace: { '@type': 'Country', name: spot.countryName },
    },
    ...(spot.amenities.length > 0
      ? {
          amenityFeature: spot.amenities.map((name) => ({
            '@type': 'LocationFeatureSpecification',
            name,
            value: true,
          })),
        }
      : {}),
  };
}

/**
 * The video chat's app, who runs it and its FAQ. It is free (no payments), runs in the browser
 * and is a communication app.
 */
export function videochatJsonLd(input: {
  /** The portal's address: the organization is the portal's. */
  site: string;
  url: string;
  locale: string;
  name: string;
  description: string;
  organization: string;
  faq: readonly { q: string; a: string }[];
}): JsonLdNode {
  const { site, url, locale, name, description, organization, faq } = input;
  return graph(
    {
      '@type': 'WebApplication',
      '@id': `${url}#app`,
      name,
      description,
      url,
      inLanguage: htmlLangOf(locale),
      applicationCategory: 'CommunicationApplication',
      operatingSystem: 'Web',
      isFamilyFriendly: false,
      audience: { '@type': 'PeopleAudience', suggestedMinAge: 18 },
      offers: { '@type': 'Offer', price: '0', priceCurrency: 'EUR' },
      publisher: { '@id': joinUrl('/#org', site) },
    },
    organizationNode(site, organization),
    {
      '@type': 'FAQPage',
      '@id': `${url}#faq`,
      inLanguage: htmlLangOf(locale),
      mainEntity: faq.map(({ q, a }) => ({
        '@type': 'Question',
        name: q,
        acceptedAnswer: { '@type': 'Answer', text: a },
      })),
    },
  );
}

/**
 * One of the video chat's supporting pages: a `WebPage` about the landing's app, its breadcrumb
 * (the same list the page shows), the one Organization and the page's FAQ. Nothing else: no
 * rating or review markup.
 */
export function videochatPageJsonLd(input: {
  /** The portal's address: the organization is the portal's. */
  site: string;
  /** The page's own address, and the landing's (whose `WebApplication` the page is about). */
  url: string;
  landingUrl: string;
  locale: string;
  name: string;
  description: string;
  organization: string;
  crumbs: readonly Crumb[];
  faq: readonly { q: string; a: string }[];
}): JsonLdNode {
  const { site, url, landingUrl, locale, name, description, organization, crumbs, faq } = input;
  return graph(
    {
      '@type': 'WebPage',
      '@id': `${url}#page`,
      name,
      description,
      url,
      inLanguage: htmlLangOf(locale),
      about: { '@id': `${landingUrl}#app` },
      breadcrumb: { '@id': `${url}#breadcrumb` },
      publisher: { '@id': joinUrl('/#org', site) },
    },
    { ...breadcrumbJsonLd(crumbs), '@id': `${url}#breadcrumb` },
    organizationNode(site, organization),
    {
      '@type': 'FAQPage',
      '@id': `${url}#faq`,
      inLanguage: htmlLangOf(locale),
      mainEntity: faq.map(({ q, a }) => ({
        '@type': 'Question',
        name: q,
        acceptedAnswer: { '@type': 'Answer', text: a },
      })),
    },
  );
}

/**
 * A health city page: a `WebPage`, its breadcrumb (the same list the page shows) and the one
 * Organization. No list of clinics: the data has no type of centre, no hours and no postal parts,
 * so a `MedicalClinic` would claim more than is known.
 */
export function healthCityJsonLd(input: {
  /** The portal's address: the organization is the portal's. */
  site: string;
  url: string;
  locale: string;
  name: string;
  description: string;
  organization: string;
  crumbs: readonly Crumb[];
}): JsonLdNode {
  const { site, url, locale, name, description, organization, crumbs } = input;
  return graph(
    {
      '@type': 'WebPage',
      '@id': `${url}#page`,
      name,
      description,
      url,
      inLanguage: htmlLangOf(locale),
      breadcrumb: { '@id': `${url}#breadcrumb` },
      publisher: { '@id': joinUrl('/#org', site) },
    },
    { ...breadcrumbJsonLd(crumbs), '@id': `${url}#breadcrumb` },
    organizationNode(site, organization),
  );
}

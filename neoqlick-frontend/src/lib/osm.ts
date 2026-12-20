/**
 * What Cruising shows about venue data that came from OpenStreetMap: the credit, its links, the
 * venue's website and the open data file. One place for the wording's parts and the addresses, so
 * a page, a map and a test read the same ones. Pure: no server or browser code.
 */

/** The page that OpenStreetMap asks credits to link ("OpenStreetMap"). */
export const OSM_COPYRIGHT_URL = 'https://www.openstreetmap.org/copyright';

/** The Open Database License 1.0 ("ODbL"). */
export const ODBL_URL = 'https://opendatacommons.org/licenses/odbl/1-0/';

/** Where the open file of the imported venues is, on Cruising's host (no language in the address). */
export const OSM_DATA_PATH = '/osm-data.geojson';

/** A spot's `osm` on its own page: where it came from and the venue's website, or null. */
export type SpotOsm = {
  type: 'node' | 'way' | 'relation';
  id: string;
  url: string;
  website: string | null;
};

/** Whether a list, city, map or search answer says the spot has OpenStreetMap data in it. */
export function isOsmSpot(spot: { osm?: boolean | null }): boolean {
  return spot.osm === true;
}

/** Whether any of these spots has OpenStreetMap data (the page or the map then shows the credit). */
export function anyOsmSpot(spots: readonly { osm?: boolean | null }[]): boolean {
  return spots.some(isOsmSpot);
}

/** `rel` of the venue's website: it is unreviewed text from a third party. */
export const OSM_WEBSITE_REL = 'nofollow noopener noreferrer';

/**
 * The venue's website as a link: its host name for the label and the address to open, only for an
 * `http` or `https` address with a host name. Anything else is no link, whatever the API sent.
 */
export function osmWebsite(osm: { website: string | null } | null | undefined) {
  if (!osm?.website) return null;
  try {
    const url = new URL(osm.website);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    if (url.username || url.password || !url.hostname) return null;
    return { href: url.href, host: url.hostname };
  } catch {
    return null;
  }
}

/**
 * The element's address at OpenStreetMap, only when it is one of the site's own element pages
 * (`/node/<id>`, `/way/<id>`, `/relation/<id>`), so a wrong answer never becomes a link.
 */
export function osmElementUrl(osm: { url: string } | null | undefined): string | null {
  if (!osm) return null;
  return /^https:\/\/www\.openstreetmap\.org\/(?:node|way|relation)\/\d+$/.test(osm.url)
    ? osm.url
    : null;
}

export type CreditPart = { text: string } | { link: 'osm' | 'odbl'; label: string };

/**
 * The credit's wording ("Venue data © {osm} contributors · {odbl}") cut into text and its two
 * links. The wording is translated; the links and their labels are the same in every language.
 */
export function creditParts(template: string): CreditPart[] {
  const parts: CreditPart[] = [];
  for (const piece of template.split(/(\{osm\}|\{odbl\})/)) {
    if (piece === '{osm}') parts.push({ link: 'osm', label: 'OpenStreetMap' });
    else if (piece === '{odbl}') parts.push({ link: 'odbl', label: 'ODbL' });
    else if (piece) parts.push({ text: piece });
  }
  return parts;
}

const ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (char) => ESCAPES[char] ?? char);
}

/** The credit as the HTML a Leaflet attribution control takes (text escaped, links fixed). */
export function creditHtml(template: string): string {
  return creditParts(template)
    .map((part) => {
      if ('text' in part) return escapeHtml(part.text);
      const href = part.link === 'osm' ? OSM_COPYRIGHT_URL : ODBL_URL;
      return `<a href="${href}" target="_blank" rel="noopener noreferrer">${part.label}</a>`;
    })
    .join('');
}

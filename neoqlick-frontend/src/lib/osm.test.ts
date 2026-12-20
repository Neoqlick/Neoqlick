import { describe, expect, it } from 'vitest';
import {
  anyOsmSpot,
  creditHtml,
  creditParts,
  isOsmSpot,
  OSM_DATA_PATH,
  osmElementUrl,
  osmWebsite,
} from './osm';

describe('which spots carry OpenStreetMap data', () => {
  it('only a spot the API says so for, and a missing flag is no', () => {
    expect(isOsmSpot({ osm: true })).toBe(true);
    expect(isOsmSpot({ osm: false })).toBe(false);
    expect(isOsmSpot({})).toBe(false);
    expect(isOsmSpot({ osm: null })).toBe(false);
    expect(anyOsmSpot([{}, { osm: false }])).toBe(false);
    expect(anyOsmSpot([{}, { osm: true }])).toBe(true);
    expect(anyOsmSpot([])).toBe(false);
  });
});

describe('osmWebsite', () => {
  it('gives the host and the address for an http or https website', () => {
    expect(osmWebsite({ website: 'https://sauna.example.org/en?x=1' })).toEqual({
      href: 'https://sauna.example.org/en?x=1',
      host: 'sauna.example.org',
    });
    expect(osmWebsite({ website: 'http://bar.example.com' })?.host).toBe('bar.example.com');
  });

  it('shows the punycode host as the API stores it', () => {
    expect(osmWebsite({ website: 'https://xn--bar-8ka.example/' })?.host).toBe(
      'xn--bar-8ka.example',
    );
  });

  it('is nothing without a website, or for an address that is not a web page', () => {
    expect(osmWebsite(null)).toBeNull();
    expect(osmWebsite(undefined)).toBeNull();
    expect(osmWebsite({ website: null })).toBeNull();
    expect(osmWebsite({ website: '' })).toBeNull();
    expect(osmWebsite({ website: 'javascript:alert(1)' })).toBeNull();
    expect(osmWebsite({ website: 'data:text/html,hi' })).toBeNull();
    expect(osmWebsite({ website: 'ftp://files.example.org' })).toBeNull();
    expect(osmWebsite({ website: 'https://user:pass@example.org' })).toBeNull();
    expect(osmWebsite({ website: 'not a url' })).toBeNull();
  });
});

describe('osmElementUrl', () => {
  it('accepts the element pages of openstreetmap.org and nothing else', () => {
    for (const kind of ['node', 'way', 'relation']) {
      const url = `https://www.openstreetmap.org/${kind}/123456`;
      expect(osmElementUrl({ url })).toBe(url);
    }
    expect(osmElementUrl(null)).toBeNull();
    expect(osmElementUrl({ url: 'https://evil.example/node/1' })).toBeNull();
    expect(osmElementUrl({ url: 'https://www.openstreetmap.org/node/1/../../x' })).toBeNull();
    expect(osmElementUrl({ url: 'javascript:alert(1)' })).toBeNull();
    expect(osmElementUrl({ url: 'http://www.openstreetmap.org/node/1' })).toBeNull();
  });
});

describe('the credit', () => {
  const template = 'Venue data © {osm} contributors · {odbl}';

  it('is cut into text and its two links', () => {
    expect(creditParts(template)).toEqual([
      { text: 'Venue data © ' },
      { link: 'osm', label: 'OpenStreetMap' },
      { text: ' contributors · ' },
      { link: 'odbl', label: 'ODbL' },
    ]);
  });

  it('keeps the order of a language that puts the names elsewhere', () => {
    const parts = creditParts('{osm}-Mitwirkende {odbl}');
    expect(parts.map((part) => ('link' in part ? part.link : part.text))).toEqual([
      'osm',
      '-Mitwirkende ',
      'odbl',
    ]);
  });

  it('is HTML with the two links fixed and the wording escaped', () => {
    const html = creditHtml('<b>Data</b> & {osm} · {odbl}');
    expect(html).toContain('&lt;b&gt;Data&lt;/b&gt; &amp; ');
    expect(html).toContain(
      '<a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a>',
    );
    expect(html).toContain('href="https://opendatacommons.org/licenses/odbl/1-0/"');
    expect(html).not.toContain('<b>');
  });
});

describe('the data file', () => {
  it('is at the root of Cruising’s host, with no language', () => {
    expect(OSM_DATA_PATH).toBe('/osm-data.geojson');
  });
});

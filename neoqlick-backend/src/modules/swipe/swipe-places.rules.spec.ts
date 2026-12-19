import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { MAP_TOKEN_DOMAIN } from '../cruising/map-token.service.js';
import { signToken } from '../../common/signed-token.js';
import {
  atDecimals,
  cleanPlaceText,
  decimalsOf,
  inNineTiles,
  isPng,
  issuePlaceToken,
  nearbyBodySchema,
  normaliseQuery,
  parseBox,
  parseTileY,
  PLACE_KEY_PATTERN,
  PLACE_MAP_TOKEN_DOMAIN,
  PLACE_TILE_ZOOM,
  PLACE_TOKEN_DOMAIN,
  placesFrom,
  readPlaceToken,
  searchBodySchema,
  tileOf,
  type PlaceCandidate,
} from './swipe-places.rules.js';

const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(join(import.meta.dirname, '../../../test/fixtures', name), 'utf8'));
const reverse = fixture('photon-reverse.json') as {
  features: { properties: Record<string, unknown>; geometry: unknown }[];
};
const search = fixture('photon-search.json');

/** A feature as the service gives it, with only the parts a test changes. */
const feature = (
  properties: Record<string, unknown>,
  coordinates: [number, number] = [6.958, 50.941],
) => ({
  type: 'Feature',
  geometry: { type: 'Point', coordinates },
  properties: { osm_type: 'N', osm_id: 1, osm_key: 'amenity', osm_value: 'bar', ...properties },
});
const collection = (...features: unknown[]) => ({ type: 'FeatureCollection', features });

describe('the rounded position', () => {
  it.each([
    [41.385, 2.173],
    [41.385, -3.703],
    [0, 0],
    [0.001, -0.001],
    [-0.001, 179.999],
    [90, 180],
    [-90, -180],
    [41, 2],
  ])('accepts %s, %s', (lat, lon) => {
    expect(nearbyBodySchema.safeParse({ lat, lon }).success).toBe(true);
  });

  it.each([
    [41.3851, 2.173],
    [41.38500001, 2.173],
    [1e-7, 2.173],
    [0.30000000000000004, 2.173],
    [41.385, 2.1731],
    [91, 2.173],
    [-91, 2.173],
    [41.385, 181],
    [41.385, -181],
    [Number.POSITIVE_INFINITY, 2.173],
  ])('refuses %s, %s and never rounds it for the caller', (lat, lon) => {
    expect(nearbyBodySchema.safeParse({ lat, lon }).success).toBe(false);
  });

  it.each([
    {},
    { lat: 41.385 },
    { lon: 2.173 },
    { lat: null, lon: 2.173 },
    { lat: '41.385', lon: '2.173' },
    { lat: [41.385], lon: 2.173 },
    [],
    null,
    'x',
  ])('refuses %j', (body) => {
    expect(nearbyBodySchema.safeParse(body).success).toBe(false);
  });

  it('counts decimals by the written form, not by float arithmetic', () => {
    expect(decimalsOf(41.385)).toBe(3);
    expect(decimalsOf(0.001)).toBe(3);
    expect(decimalsOf(41)).toBe(0);
    expect(decimalsOf(1e-7)).toBe(Number.POSITIVE_INFINITY);
  });

  it('writes the search bias at two decimals', () => {
    expect(atDecimals(41.385, 2)).toBe('41.39');
    expect(atDecimals(-3.703, 2)).toBe('-3.70');
    expect(atDecimals(2, 2)).toBe('2.00');
  });
});

const parse = (body: unknown) => searchBodySchema.safeParse(body);

describe('the search text', () => {
  it('is trimmed and counted after the trim, 3 to 100 characters', () => {
    expect(parse({ q: '  bar sol  ' })).toMatchObject({ success: true, data: { q: 'bar sol' } });
    expect(parse({ q: 'abc' }).success).toBe(true);
    expect(parse({ q: 'a'.repeat(100) }).success).toBe(true);
    for (const q of ['ab', '  ab ', '   ', '', 'a'.repeat(101), 'a'.repeat(10_000)]) {
      expect(parse({ q }).success).toBe(false);
    }
    for (const q of [undefined, 12, null, ['abc']]) expect(parse({ q }).success).toBe(false);
  });

  it('has no control characters, and keeps any other text as it is', () => {
    expect(parse({ q: 'bar\nsol' }).success).toBe(false);
    expect(parse({ q: 'bar\u0000sol' }).success).toBe(false);
    expect(parse({ q: 'café 🍸 &limit=500#' })).toMatchObject({
      success: true,
      data: { q: 'café 🍸 &limit=500#' },
    });
  });

  it('takes a position as a pair or not at all', () => {
    expect(parse({ q: 'bar', lat: 41.385, lon: 2.173 }).success).toBe(true);
    expect(parse({ q: 'bar', lat: 41.385 }).success).toBe(false);
    expect(parse({ q: 'bar', lon: 2.173 }).success).toBe(false);
    expect(parse({ q: 'bar', lat: 41.3851, lon: 2.173 }).success).toBe(false);
  });

  it('is the same text for the cache whatever the case and the spaces', () => {
    expect(normaliseQuery('  Bar   Sol ')).toBe(normaliseQuery('bar sol'));
  });
});

const names = (found: PlaceCandidate[]) => found.map((place) => place.name);

describe('what a result must be to be offered, on the recorded real answers', () => {
  it('keeps named venues of the public keys even with type house, a house number and an address', () => {
    const found = placesFrom(reverse);
    expect(names(found)).toEqual(
      expect.arrayContaining([
        'Petrusbrunnen',
        'Kölner Dom',
        'Kölner Domshop',
        'Römisch-Germanisches Museum',
        'Foto-Lambertin',
      ]),
    );
    const dom = found.find((place) => place.name === 'Kölner Dom');
    expect(dom).toMatchObject({ key: 'W4532022', kind: 'place_of_worship' });
  });

  it('drops highways, buildings and every other key', () => {
    const found = names(placesFrom(reverse));
    for (const dropped of ['Roncalliplatz', 'Papstterrasse', 'Domplatte', 'Dombauhütte']) {
      // "Dombauhütte" is a building in the first answer (a venue of the same name is another test).
      expect(found).not.toContain(dropped);
    }
    expect(found).not.toContain('Südturm');
    expect(found).not.toContain('Bauaufzug');
  });

  it('lists one object once even when the answer has it under two keys', () => {
    const found = placesFrom(reverse);
    expect(found.filter((place) => place.key === 'W530670845')).toHaveLength(1);
    expect(found.filter((place) => place.key === 'W114979719')).toHaveLength(1);
    expect(found.find((place) => place.key === 'W530670845')?.kind).toBe('fountain');
  });

  it('never returns the street, the house number or the postcode', () => {
    const everything = JSON.stringify([placesFrom(reverse), placesFrom(search)]);
    const venues = [...reverse.features, ...(search as typeof reverse).features];
    expect(venues.some((venue) => venue.properties.housenumber)).toBe(true);
    const properties = venues.map((venue) => venue.properties as Record<string, string>);
    const postcodes = properties.map(({ postcode }) => postcode).filter(Boolean);
    // A venue can be named like its street ("Domplatte"): only a street no result is named after.
    const offered = new Set(
      [...placesFrom(reverse), ...placesFrom(search)].map((place) => place.name),
    );
    const streets = properties
      .map(({ street }) => street)
      .filter((street) => street && !offered.has(street));
    expect(postcodes.length).toBeGreaterThan(0);
    expect(streets.length).toBeGreaterThan(0);
    for (const text of [...postcodes, ...streets]) expect(everything).not.toContain(text);
    for (const place of [...placesFrom(reverse), ...placesFrom(search)]) {
      expect(Object.keys(place).toSorted()).toEqual(['area', 'key', 'kind', 'lat', 'lon', 'name']);
    }
  });

  it('keeps the shop, leisure, tourism, office and place keys, and drops a home', () => {
    // The last eleven results of the answer: before the list is cut at ten.
    const found = placesFrom({ features: (search as typeof reverse).features.slice(9) });
    const keys = found.map((place) => place.key);
    expect(keys).toEqual(
      expect.arrayContaining(['N446940425', 'N13943161965', 'N561108020', 'N1385116515']),
    );
    // "Dommermühle" is an isolated dwelling: somebody's home.
    expect(keys).not.toContain('N2296521622');
    expect(found.map((place) => place.kind)).toEqual(
      expect.arrayContaining(['confectionery', 'yes', 'religion', 'hamlet', 'pharmacy']),
    );
  });

  it('is at most ten, in the service order', () => {
    const found = placesFrom(search);
    expect(found).toHaveLength(10);
    expect(found.map((place) => place.key).slice(0, 3)).toEqual([
      'N451670868',
      'W12540811',
      'N7931849298',
    ]);
  });

  it('answers an empty collection and a broken one with no places', () => {
    for (const body of [collection(), {}, null, 'html', { features: 'no' }, []]) {
      expect(placesFrom(body)).toEqual([]);
    }
  });
});

describe('the rules of a single result', () => {
  it.each([
    ['amenity', 'bar'],
    ['shop', 'bakery'],
    ['leisure', 'park'],
    ['tourism', 'museum'],
    ['office', 'yes'],
    ['place', 'suburb'],
    ['place', 'city'],
  ])('lists a named %s=%s', (osm_key, osm_value) => {
    expect(placesFrom(collection(feature({ osm_key, osm_value, name: 'Sol' })))).toHaveLength(1);
  });

  it.each([
    ['building', 'retail'],
    ['highway', 'pedestrian'],
    ['natural', 'water'],
    ['man_made', 'tower'],
    ['historic', 'wall'],
    ['place', 'house'],
    ['place', 'houses'],
    ['place', 'residential'],
    ['place', 'isolated_dwelling'],
  ])('drops %s=%s even with a name', (osm_key, osm_value) => {
    expect(placesFrom(collection(feature({ osm_key, osm_value, name: 'Sol' })))).toEqual([]);
  });

  it('drops a result with no name or a blank one', () => {
    expect(placesFrom(collection(feature({}), feature({ name: '   ' }, [1, 1])))).toEqual([]);
  });

  it('drops a name that gives a way to contact someone, and keeps an ordinary one', () => {
    const found = placesFrom(
      collection(
        feature({ name: 'WhatsApp +34 600 000 000' }),
        feature({ osm_id: 2, name: 'Bar Sol' }),
      ),
    );
    expect(found.map((place) => place.name)).toEqual(['Bar Sol']);
  });

  it('cuts a name at 80 characters and strips control and bidi characters', () => {
    const [long] = placesFrom(collection(feature({ name: 'é'.repeat(200) })));
    expect(Array.from(long!.name)).toHaveLength(80);
    const [bidi] = placesFrom(collection(feature({ name: 'Bar‮\u0007 Sol​' })));
    expect(bidi!.name).toBe('Bar Sol');
  });

  it('drops a key that is not N, W or R and an id out of the safe range', () => {
    const bad = [
      feature({ osm_type: 'X', name: 'a' }),
      feature({ osm_id: 0, name: 'a' }),
      feature({ osm_id: -5, name: 'a' }),
      feature({ osm_id: 2 ** 53 + 2, name: 'a' }),
      feature({ osm_id: 1.5, name: 'a' }),
      feature({ osm_id: '12', name: 'a' }),
    ];
    expect(placesFrom(collection(...bad))).toEqual([]);
    expect(PLACE_KEY_PATTERN.test('N1')).toBe(true);
    for (const key of ['n1', 'X1', 'N0', 'N01', 'N1;DROP', `N${'1'.repeat(25)}`]) {
      expect(PLACE_KEY_PATTERN.test(key)).toBe(false);
    }
  });

  it('drops a bad geometry and coordinates out of range', () => {
    const bad = [
      feature({ name: 'a' }, [200, 10]),
      feature({ osm_id: 2, name: 'a' }, [10, 95]),
      { properties: { osm_type: 'N', osm_id: 3, osm_key: 'amenity', name: 'a' } },
      {
        geometry: { coordinates: ['x', 'y'] },
        properties: { osm_type: 'N', osm_id: 4, name: 'a' },
      },
      feature({ osm_id: 5, name: 'a' }, [Number.NaN, 1]),
    ];
    expect(placesFrom(collection(...bad))).toEqual([]);
  });

  it('keeps the good ones next to a bad one', () => {
    const found = placesFrom(
      collection(feature({ name: 'a' }, [500, 0]), feature({ osm_id: 2, name: 'Bar Sol' })),
    );
    expect(found.map((place) => place.name)).toEqual(['Bar Sol']);
  });

  it('lists the first ten of more than ten', () => {
    const many = Array.from({ length: 15 }, (_, index) =>
      feature({ osm_id: index + 1, name: `Place ${index + 1}` }),
    );
    expect(placesFrom(collection(...many)).map((place) => place.key)).toEqual(
      Array.from({ length: 10 }, (_, index) => `N${index + 1}`),
    );
  });

  it('says the area as a city, a district, a locality or a county, never a street', () => {
    const [place] = placesFrom(
      collection(feature({ name: 'Sol', city: 'Köln', district: 'Altstadt', street: 'Hohe Str.' })),
    );
    expect(place!.area).toBe('Köln');
    expect(JSON.stringify(place)).not.toContain('Hohe');
  });
});

describe('the place token', () => {
  const secret = 'a'.repeat(32);
  const place: PlaceCandidate = {
    key: 'W4532022',
    name: 'Kölner Dom',
    kind: 'place_of_worship',
    lat: 50.941,
    lon: 6.958,
    area: 'Köln',
  };
  const now = Date.UTC(2026, 11, 19, 12, 0, 0);

  it('counts a name in code points: 80 emoji pass and 81 do not', () => {
    const eighty = readPlaceToken(
      secret,
      issuePlaceToken(secret, { ...place, name: '\u{1F600}'.repeat(80) }, now),
      now,
    );
    expect(Array.from(eighty!.name)).toHaveLength(80);
    const eightyOne = readPlaceToken(
      secret,
      issuePlaceToken(secret, { ...place, name: '\u{1F600}'.repeat(81) }, now),
      now,
    );
    expect(eightyOne).toBeNull();
  });

  it('carries the place and nothing else, not the member and not the area', () => {
    const token = issuePlaceToken(secret, place, now);
    expect(readPlaceToken(secret, token, now)).toEqual({
      key: 'W4532022',
      name: 'Kölner Dom',
      kind: 'place_of_worship',
      lat: 50.941,
      lon: 6.958,
    });
    const payload = JSON.parse(Buffer.from(token.split('.')[0]!, 'base64url').toString('utf8'));
    expect(Object.keys(payload).toSorted()).toEqual(['exp', 'k', 'la', 'lo', 'n', 't']);
  });

  it('lives 30 minutes: valid one millisecond before the end, not at it', () => {
    const token = issuePlaceToken(secret, place, now);
    const end = now + 30 * 60 * 1000;
    expect(readPlaceToken(secret, token, end - 1)).not.toBeNull();
    expect(readPlaceToken(secret, token, end)).toBeNull();
  });

  it('gives a new expiry to every answer', () => {
    const first = issuePlaceToken(secret, place, now);
    const later = issuePlaceToken(secret, place, now + 5_000);
    expect(first).not.toBe(later);
  });

  it('is refused when it was changed, signed by another secret or made for another purpose', () => {
    const token = issuePlaceToken(secret, place, now);
    const [body, mac] = token.split('.') as [string, string];
    const other = Buffer.from(
      JSON.stringify({ ...JSON.parse(Buffer.from(body, 'base64url').toString()), n: 'Evil' }),
    ).toString('base64url');
    expect(readPlaceToken(secret, `${other}.${mac}`, now)).toBeNull();
    expect(readPlaceToken(secret, `${body}.${mac.slice(0, -2)}AA`, now)).toBeNull();
    expect(readPlaceToken('b'.repeat(32), token, now)).toBeNull();
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString());
    for (const domain of [
      MAP_TOKEN_DOMAIN,
      PLACE_MAP_TOKEN_DOMAIN,
      'neoqlick:spot-link-token:v1',
    ]) {
      expect(readPlaceToken(secret, signToken(secret, domain, payload), now)).toBeNull();
    }
    for (const garbage of ['', 'x', 'a.b', 'a.b.c', 'x'.repeat(2048)]) {
      expect(readPlaceToken(secret, garbage, now)).toBeNull();
    }
  });

  it('is refused when it verifies but its payload is not a place', () => {
    const exp = Math.floor(now / 1000) + 600;
    const good = { k: 'N1', n: 'Bar', t: null, la: 1, lo: 1, exp };
    expect(readPlaceToken(secret, signToken(secret, PLACE_TOKEN_DOMAIN, good), now)).not.toBeNull();
    for (const change of [
      { k: 'X1' },
      { n: '' },
      { n: 'a'.repeat(81) },
      { la: 91 },
      { lo: -181 },
      { la: '1' },
      { t: 'Bad Kind!' },
      { exp: 'soon' },
      { exp: 1.5 },
    ]) {
      const token = signToken(secret, PLACE_TOKEN_DOMAIN, { ...good, ...change });
      expect(readPlaceToken(secret, token, now)).toBeNull();
    }
    expect(
      readPlaceToken(secret, signToken(secret, PLACE_TOKEN_DOMAIN, { text: 'text' }), now),
    ).toBeNull();
  });
});

describe("the label's box and text", () => {
  const box = { x: '0.5', y: '0.25', w: '0.4', h: '0.1', rot: '0.02' };

  it('reads five plain numbers', () => {
    expect(parseBox(box)).toEqual({ x: 0.5, y: 0.25, w: 0.4, h: 0.1, rot: 0.02 });
    expect(parseBox({ x: '0', y: '1', w: '1', h: '1', rot: '1' })).toEqual({
      x: 0,
      y: 1,
      w: 1,
      h: 1,
      rot: 1,
    });
  });

  it.each([
    { x: '1.01' },
    { x: '-0.1' },
    { x: 'NaN' },
    { x: 'abc' },
    { x: '12abc' },
    { x: '1e-1' },
    { x: '0x1' },
    { x: '' },
    { x: undefined },
    { w: '0' },
    { h: '0' },
    { w: '1.01' },
    { rot: '1.5' },
    { rot: '-0.1' },
    { y: 'Infinity' },
  ])('refuses %j', (change) => {
    expect(parseBox({ ...box, ...change })).toBeNull();
  });

  it('trims a label, keeps 40 characters and refuses 41, an empty one and an invisible one', () => {
    expect(cleanPlaceText('  Bar Sol  ')).toBe('Bar Sol');
    expect(cleanPlaceText('a'.repeat(40))).toBe('a'.repeat(40));
    expect(cleanPlaceText('é'.repeat(40))).toBe('é'.repeat(40));
    for (const text of ['a'.repeat(41), '', '   ', '​‮']) {
      expect(cleanPlaceText(text)).toBeNull();
    }
  });
});

describe('the tiles', () => {
  const centre = { z: 15, x: 17000, y: 11000 };

  it('puts a position in its tile by the server', () => {
    expect(tileOf(50.941, 6.958, 15)).toEqual({ z: 15, x: 17017, y: 10978 });
    expect(tileOf(0, 0, 15)).toEqual({ z: 15, x: 16384, y: 16384 });
    expect(tileOf(-33.8688, 151.2093, 15)).toEqual({ z: 15, x: 30147, y: 19663 });
  });

  it('stays inside the world at the edges', () => {
    const last = 2 ** 15 - 1;
    for (const [lat, lon] of [
      [85.05, 180],
      [-85.05, -180],
      [89.9, 179.9999],
      [-89.9, -179.9999],
      [0, 180],
      [0, -180],
    ] as const) {
      const tile = tileOf(lat, lon, 15);
      expect(tile.x).toBeGreaterThanOrEqual(0);
      expect(tile.y).toBeGreaterThanOrEqual(0);
      expect(tile.x).toBeLessThanOrEqual(last);
      expect(tile.y).toBeLessThanOrEqual(last);
    }
  });

  it('opens the centre and the eight around it, and no other tile', () => {
    const open: string[] = [];
    for (let dx = -3; dx <= 3; dx++) {
      for (let dy = -3; dy <= 3; dy++) {
        if (inNineTiles(centre, { z: 15, x: centre.x + dx, y: centre.y + dy })) {
          open.push(`${dx},${dy}`);
        }
      }
    }
    expect(open).toHaveLength(9);
    expect(open).toContain('0,0');
    expect(open).toContain('1,-1');
    expect(inNineTiles(centre, { z: 15, x: centre.x + 2, y: centre.y })).toBe(false);
    expect(inNineTiles(centre, { z: 15, x: centre.x, y: centre.y - 2 })).toBe(false);
    expect(inNineTiles(centre, { z: 15, x: centre.x + 1, y: centre.y + 2 })).toBe(false);
  });

  it('does not open the same tile at another zoom', () => {
    expect(inNineTiles(centre, { z: 14, x: centre.x, y: centre.y })).toBe(false);
    expect(inNineTiles(centre, { z: 16, x: centre.x, y: centre.y })).toBe(false);
  });

  it('has no neighbours beyond the edge of the world', () => {
    const edge = { z: 15, x: 0, y: 0 };
    expect(inNineTiles(edge, { z: 15, x: -1, y: 0 })).toBe(false);
    const far = { z: 15, x: 2 ** 15 - 1, y: 2 ** 15 - 1 };
    expect(inNineTiles(far, { z: 15, x: 2 ** 15, y: far.y })).toBe(false);
    expect(PLACE_TILE_ZOOM).toBe(15);
  });

  it('reads the y of the route as digits and ".png" only', () => {
    expect(parseTileY('11000.png')).toBe('11000');
    for (const text of [
      '11000',
      '11000.PNG',
      '11000.png.x',
      '-1.png',
      '1e3.png',
      '0x10.png',
      '.png',
      '123456789.png',
    ]) {
      expect(parseTileY(text)).toBeNull();
    }
  });

  it('knows a PNG by its first bytes', () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);
    expect(isPng(png)).toBe(true);
    expect(isPng(Buffer.from('<html></html>'))).toBe(false);
    expect(isPng(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0]))).toBe(false);
    expect(isPng(Buffer.from([0x89, 0x50, 0x4e, 0x47]))).toBe(false);
  });
});

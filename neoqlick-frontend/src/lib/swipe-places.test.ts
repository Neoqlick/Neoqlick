import { describe, expect, it } from 'vitest';
import { roundPosition } from './position';
import {
  boxNumber,
  boxOf,
  cleanPlaceText,
  knownKind,
  lookupFailure,
  nearbyBody,
  parseFlashPlace,
  parsePlaceItems,
  placeBackHref,
  placeGrid,
  placeHref,
  placeLabel,
  placeParts,
  searchBody,
  searchQuery,
  tileSrc,
  tokenExpired,
  TOKEN_FRESH_MS,
  KNOWN_KINDS,
  type FlashPlace,
} from './swipe-places';

const BOX = { x: 0.5, y: 0.78, w: 0.31, h: 0.05, rot: 0 };
const PLACE: FlashPlace = { key: 'N123', name: 'Cafe', kind: 'cafe', ...BOX };

describe('the Flash place as a view sends it', () => {
  it('reads a place with a key and one without (a plain label)', () => {
    expect(parseFlashPlace({ ...PLACE })).toEqual(PLACE);
    expect(parseFlashPlace({ ...PLACE, key: null, kind: null })).toEqual({
      ...PLACE,
      key: null,
      kind: null,
    });
  });

  it('draws nothing for a view from before the sticker, or for anything malformed', () => {
    for (const bad of [undefined, null, 'x', 3, [], {}, { ...PLACE, name: '' }]) {
      expect(parseFlashPlace(bad)).toBeNull();
    }
    for (const patch of [{ x: 1.1 }, { y: -0.1 }, { w: 0 }, { h: 1.5 }, { rot: 2 }, { x: '0.5' }]) {
      expect(parseFlashPlace({ ...PLACE, ...patch })).toBeNull();
    }
  });

  it('never trusts a key that is not an OSM one: the place is a label then, with no page', () => {
    for (const key of ['x1', 'N0', '../admin', 'N1/2', 'n5', 5]) {
      expect(parseFlashPlace({ ...PLACE, key })?.key).toBeNull();
    }
  });

  it('reads the results of a lookup, leaving out what does not fit, at most ten', () => {
    const many = Array.from({ length: 14 }, (_, n) => ({ token: `t${n}`, name: `Name ${n}` }));
    expect(parsePlaceItems({ items: many })).toHaveLength(10);
    expect(
      parsePlaceItems({
        items: [
          { token: 't', name: 'A', kind: 'bar', area: 'Madrid' },
          { token: '', name: 'B' },
          7,
        ],
      }),
    ).toEqual([{ token: 't', name: 'A', kind: 'bar', area: 'Madrid' }]);
    expect(parsePlaceItems(null)).toEqual([]);
  });
});

describe('what a lookup may carry', () => {
  it('sends a search from three characters, trimmed, one line', () => {
    expect(searchQuery('ab')).toBeNull();
    expect(searchQuery('  ab ')).toBeNull();
    expect(searchQuery(' Cafe\n Mad ')).toBe('Cafe  Mad');
    expect(searchQuery('日本語')).toBe('日本語');
  });

  it('cuts a search at 100 and a label at 40 characters, never inside a character', () => {
    expect(Array.from(searchQuery('a'.repeat(300))!)).toHaveLength(100);
    expect(Array.from(placeLabel('😀'.repeat(60))!)).toHaveLength(40);
    expect(cleanPlaceText('a\u202eb\u0000c', 10)).toBe('a b c');
  });

  it('has no label for nothing', () => {
    expect(placeLabel('   ')).toBeNull();
    expect(placeLabel(' Home ')).toBe('Home');
  });

  it('rounds the position again where a lookup leaves, and drops what is not one', () => {
    expect(nearbyBody({ lat: 40.41683, lon: -3.70379 })).toEqual({ lat: 40.417, lon: -3.704 });
    expect(nearbyBody({ lat: Number.NaN, lon: 1 })).toBeNull();
    expect(nearbyBody({ lat: 91, lon: 1 })).toBeNull();
    expect(nearbyBody(null)).toBeNull();
    expect(searchBody('Cafe', { lat: 40.41683, lon: -3.70379 })).toEqual({
      q: 'Cafe',
      lat: 40.417,
      lon: -3.704,
    });
    // Both or neither: a bad position sends the text alone.
    expect(searchBody('Cafe', { lat: 99, lon: 0 })).toEqual({ q: 'Cafe' });
    expect(searchBody('ab', null)).toBeNull();
  });

  it('tells the person one of two things for a failed lookup', () => {
    expect(lookupFailure(409)).toBe('gate');
    expect(lookupFailure(403)).toBe('gate');
    expect(lookupFailure(401)).toBe('gate');
    expect(lookupFailure(429)).toBe('unavailable');
    expect(lookupFailure(502)).toBe('unavailable');
    expect(lookupFailure(503)).toBe('unavailable');
  });
});

describe('the fields of the publish form', () => {
  it('sends a picked place as its token and the box, and never the typed text', () => {
    const parts = placeParts({ kind: 'token', token: 'tok', issuedAt: 1 }, BOX);
    expect(Object.keys(parts).toSorted()).toEqual([
      'placeH',
      'placeRot',
      'placeToken',
      'placeW',
      'placeX',
      'placeY',
    ]);
    expect(parts.placeToken).toBe('tok');
  });

  it('sends a label as its text and the box, and never a token', () => {
    const parts = placeParts({ kind: 'label', text: 'Home' }, BOX);
    expect(Object.keys(parts).toSorted()).toEqual([
      'placeH',
      'placeRot',
      'placeText',
      'placeW',
      'placeX',
      'placeY',
    ]);
    expect(parts.placeText).toBe('Home');
  });

  it('writes numbers the API accepts (digits and at most 15 decimals), inside their range', () => {
    const accepted = /^\d{1,10}(\.\d{1,15})?$/;
    for (const value of [0, 1, 0.5, 1e-9, 0.1 + 0.2, -3, 7, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(boxNumber(value)).toMatch(accepted);
      expect(Number(boxNumber(value))).toBeGreaterThanOrEqual(0);
      expect(Number(boxNumber(value))).toBeLessThanOrEqual(1);
    }
    for (const value of Object.values(placeParts({ kind: 'label', text: 'a' }, BOX))) {
      if (value !== 'a') expect(value).toMatch(accepted);
    }
  });

  it('takes the box from the pill at its scale, as fractions of the 1080 by 1920 frame', () => {
    expect(
      boxOf(
        { x: 0.5, y: 0.78, scale: 2, rotation: 0.25 },
        { width: 270, height: 96 },
        { width: 1080, height: 1920 },
      ),
    ).toEqual({ x: 0.5, y: 0.78, w: 0.5, h: 0.1, rot: 0.25 });
  });

  it('keeps a box the API accepts: never empty, never past the frame, the turn in [0, 1)', () => {
    const frame = { width: 1080, height: 1920 };
    const wide = boxOf(
      { x: 2, y: -1, scale: 9, rotation: -0.25 },
      { width: 5000, height: 0 },
      frame,
    );
    expect(wide.x).toBe(1);
    expect(wide.y).toBe(0);
    expect(wide.w).toBe(1);
    expect(wide.h).toBeGreaterThan(0);
    expect(wide.rot).toBe(0.75);
    expect(boxOf({ x: 0, y: 0, scale: 1, rotation: 1 }, { width: 1, height: 1 }, frame).rot).toBe(
      0,
    );
  });

  it('stops sending a token a minute before the API would refuse it', () => {
    const token = { kind: 'token', token: 't', issuedAt: 1000 } as const;
    expect(tokenExpired(token, 1000 + TOKEN_FRESH_MS - 1)).toBe(false);
    expect(tokenExpired(token, 1000 + TOKEN_FRESH_MS)).toBe(true);
    expect(tokenExpired({ kind: 'label', text: 'x' }, 1e15)).toBe(false);
  });
});

describe('where the page is, and where Back goes', () => {
  it('links a place with a key from the live, Destacado and archive viewers, each in its context', () => {
    expect(placeHref('/en', PLACE, { kind: 'live', flashId: 'F1' })).toBe(
      '/en/place/N123?flash=F1',
    );
    expect(
      placeHref('/en/swipe', PLACE, { kind: 'highlight', flashId: 'F1', highlightId: 'H1' }),
    ).toBe('/en/swipe/place/N123?flash=F1&highlight=H1');
    expect(placeHref('/en', PLACE, { kind: 'archive', flashId: 'F1' })).toBe(
      '/en/place/N123?flash=F1&archive=1',
    );
  });

  it('has no page for a label', () => {
    expect(placeHref('/en', { ...PLACE, key: null }, { kind: 'live', flashId: 'F1' })).toBeNull();
  });

  it('puts nothing of the place but its key in the address', () => {
    const href = placeHref('/en', PLACE, { kind: 'live', flashId: 'F1' })!;
    expect(href).not.toMatch(/Cafe|lat|lon|0\.5/);
  });

  it('goes back to the Destacado, the archived Flash or the Flash, as it came', () => {
    expect(placeBackHref('/en', { flash: 'F1', highlight: 'H1', archive: false })).toBe(
      '/en/highlight/H1',
    );
    expect(placeBackHref('/en', { flash: 'F1', highlight: null, archive: true })).toBe(
      '/en/archive/F1',
    );
    expect(placeBackHref('/en', { flash: 'F1', highlight: null, archive: false })).toBe(
      '/en/flash/F1',
    );
  });

  it('names the kinds it has words for and hides any other', () => {
    expect(knownKind('cafe')).toBe('cafe');
    expect(knownKind('embassy')).toBeNull();
    expect(knownKind(null)).toBeNull();
    expect(KNOWN_KINDS).toHaveLength(17);
  });
});

describe('the nine tiles of the map', () => {
  // The API's own `tileOf` (neoqlick-backend swipe-places.rules.ts), repeated so the two agree.
  const apiTile = (lat: number, lon: number, zoom: number) => {
    const size = 2 ** zoom;
    const rad = (lat * Math.PI) / 180;
    return {
      x: Math.floor(((lon + 180) / 360) * size),
      y: Math.floor(((1 - Math.asinh(Math.tan(rad)) / Math.PI) / 2) * size),
    };
  };

  it('puts the place in the middle tile, the one the API serves the token for', () => {
    for (const [lat, lon] of [
      [40.417, -3.704],
      [-33.8688, 151.2093],
      [51.5074, -0.1278],
      [0.001, 0.001],
    ] as const) {
      const grid = placeGrid(lat, lon);
      expect(grid.tiles[4]).toEqual(apiTile(lat, lon, 15));
      expect(grid.tiles).toHaveLength(9);
    }
  });

  it('is Madrid at zoom 15, with the marker inside the middle tile', () => {
    const grid = placeGrid(40.417, -3.704);
    expect(grid.tiles[4]).toEqual({ x: 16_046, y: 12_355 });
    expect(grid.tiles[0]).toEqual({ x: 16_045, y: 12_354 });
    expect(grid.marker.x).toBeGreaterThan(1 / 3);
    expect(grid.marker.x).toBeLessThan(2 / 3);
    expect(grid.marker.y).toBeGreaterThan(1 / 3);
    expect(grid.marker.y).toBeLessThan(2 / 3);
  });

  it('leaves no tile outside the world: at the date line and at the poles', () => {
    const east = placeGrid(0, 179.9999);
    expect(east.tiles.filter((tile) => tile === null)).toHaveLength(3);
    expect(east.tiles[2]).toBeNull();
    const north = placeGrid(89, 0);
    expect(north.tiles.slice(0, 3)).toEqual([null, null, null]);
    expect(north.tiles[4]).toEqual({ x: 16_384, y: 0 });
    const corner = placeGrid(-90, -180);
    expect(corner.tiles.filter((tile) => tile !== null)).toHaveLength(4);
  });

  it('points a tile at the website’s own route and keeps the token out of the path', () => {
    expect(tileSrc('/en/swipe', 'osm', { x: 1, y: 2 }, 'a.b~c')).toBe(
      '/en/swipe/place-tile/osm/15/1/2.png?t=a.b~c',
    );
    expect(tileSrc('/en', 'sat', { x: 1, y: 2 }, 'a b&c')).toBe(
      '/en/place-tile/sat/15/1/2.png?t=a%20b%26c',
    );
  });
});

describe('the position rounding the lookups share', () => {
  it('is the one of src/lib/position', () => {
    expect(roundPosition(40.41683, -3.70379)).toEqual({ lat: 40.417, lon: -3.704 });
  });
});

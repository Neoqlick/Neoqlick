import { describe, expect, it } from 'vitest';
import { signToken } from '../../common/signed-token.js';
import { MAP_TOKEN_DOMAIN, MapTokenService } from '../cruising/map-token.service.js';
import { PlaceMapTokens, PLACE_MAP_TOKEN_TTL_SECONDS } from './swipe-places.map-token.js';
import { issuePlaceToken, PLACE_MAP_TOKEN_DOMAIN, TILE_BUDGET } from './swipe-places.rules.js';

const SECRET = 'm'.repeat(40);
const centre = { z: 15, x: 17017, y: 10978 };
const now = Date.UTC(2026, 11, 19, 12, 0, 0);
const near = { z: 15, x: centre.x + 1, y: centre.y - 1 };

describe('the map token of a place page', () => {
  it('opens the nine tiles of its place for the member it was issued to', () => {
    const tokens = new PlaceMapTokens();
    const token = tokens.issue(SECRET, 'member-1', centre, now);
    let opened = 0;
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const tile = { z: 15, x: centre.x + dx, y: centre.y + dy };
        if (tokens.consume(SECRET, token, 'member-1', 'osm', tile, now)) opened++;
      }
    }
    expect(opened).toBe(9);
  });

  it('carries the scope, the tile chosen by the server, the member and the expiry', () => {
    const token = new PlaceMapTokens().issue(SECRET, 'member-1', centre, now);
    const payload = JSON.parse(Buffer.from(token.split('.')[0]!, 'base64url').toString());
    expect(payload).toEqual({
      scope: 'place-map',
      exp: Math.floor(now / 1000) + PLACE_MAP_TOKEN_TTL_SECONDS,
      z: 15,
      x: centre.x,
      y: centre.y,
      sub: 'member-1',
    });
  });

  it('refuses a tile outside the nine and another zoom', () => {
    const tokens = new PlaceMapTokens();
    const token = tokens.issue(SECRET, 'member-1', centre, now);
    for (const tile of [
      { z: 15, x: centre.x + 2, y: centre.y },
      { z: 15, x: centre.x, y: centre.y - 2 },
      { z: 15, x: centre.x + 1, y: centre.y + 2 },
      { z: 14, x: centre.x, y: centre.y },
      { z: 16, x: centre.x, y: centre.y },
    ]) {
      expect(tokens.consume(SECRET, token, 'member-1', 'osm', tile, now)).toBe(false);
    }
  });

  it('is the token of one member: another member gets nothing from it', () => {
    const tokens = new PlaceMapTokens();
    const token = tokens.issue(SECRET, 'member-1', centre, now);
    expect(tokens.consume(SECRET, token, 'member-2', 'osm', near, now)).toBe(false);
    expect(tokens.consume(SECRET, token, 'member-1', 'osm', near, now)).toBe(true);
  });

  it('runs out at its expiry, to the millisecond', () => {
    const tokens = new PlaceMapTokens();
    const token = tokens.issue(SECRET, 'member-1', centre, now);
    const end = now + PLACE_MAP_TOKEN_TTL_SECONDS * 1000;
    expect(tokens.consume(SECRET, token, 'member-1', 'osm', near, end - 1)).toBe(true);
    expect(tokens.consume(SECRET, token, 'member-1', 'osm', near, end)).toBe(false);
  });

  it('is refused when it was made with another secret or changed', () => {
    const tokens = new PlaceMapTokens();
    const token = tokens.issue(SECRET, 'member-1', centre, now);
    expect(tokens.consume('o'.repeat(40), token, 'member-1', 'osm', near, now)).toBe(false);
    expect(tokens.consume(SECRET, `${token}x`, 'member-1', 'osm', near, now)).toBe(false);
    expect(tokens.consume(SECRET, 'garbage', 'member-1', 'osm', near, now)).toBe(false);
    expect(tokens.consume(SECRET, '', 'member-1', 'osm', near, now)).toBe(false);
  });

  it('is not made from any other kind of token, and none of them opens a tile', () => {
    const tokens = new PlaceMapTokens();
    const payload = {
      scope: 'place-map',
      exp: Math.floor(now / 1000) + 600,
      z: 15,
      x: centre.x,
      y: centre.y,
      sub: 'member-1',
    };
    // The same payload under another domain (the Cruising map token's, a place token's) is no token.
    for (const domain of [
      MAP_TOKEN_DOMAIN,
      'neoqlick:place-token:v1',
      'neoqlick:spot-link-token:v1',
    ]) {
      const forged = signToken(SECRET, domain, payload);
      expect(tokens.consume(SECRET, forged, 'member-1', 'osm', near, now)).toBe(false);
    }
    expect(PLACE_MAP_TOKEN_DOMAIN).not.toBe(MAP_TOKEN_DOMAIN);
    const place = issuePlaceToken(
      SECRET,
      { key: 'N1', name: 'Bar', kind: null, lat: 1, lon: 1, area: null },
      now,
    );
    expect(tokens.consume(SECRET, place, 'member-1', 'osm', near, now)).toBe(false);
    const cruising = new MapTokenService({ placeTokenSecret: SECRET } as never).issue(
      '203.0.113.9',
      undefined,
      now,
    );
    expect(cruising).not.toBeNull();
    expect(tokens.consume(SECRET, cruising!.token, 'member-1', 'osm', near, now)).toBe(false);
  });

  it('is not accepted by the Cruising map either', () => {
    const token = new PlaceMapTokens().issue(SECRET, 'member-1', centre, now);
    const cruising = new MapTokenService({ placeTokenSecret: SECRET } as never);
    expect(() =>
      cruising.consume(token, '203.0.113.9', { z: 15, x: centre.x, y: centre.y }, now),
    ).toThrow(/\S/);
  });

  it('opens the 18 different tiles of its two layers, any number of times, and not a nineteenth', () => {
    const tokens = new PlaceMapTokens();
    const token = tokens.issue(SECRET, 'member-1', centre, now);
    const open = (layer: string, dx: number, dy: number) =>
      tokens.consume(
        SECRET,
        token,
        'member-1',
        layer as 'osm',
        { z: 15, x: centre.x + dx, y: centre.y + dy },
        now,
      );
    expect(TILE_BUDGET).toBe(18);
    // A page reloaded five times asks for the same tiles again: that is not new tiles.
    for (let reload = 0; reload < 5; reload++) {
      for (const layer of ['osm', 'sat']) {
        for (let dx = -1; dx <= 1; dx++) {
          for (let dy = -1; dy <= 1; dy++) expect(open(layer, dx, dy)).toBe(true);
        }
      }
    }
    // The nine tiles of a layer that does not exist are tiles the token never opened: over its budget.
    expect(open('other', 0, 0)).toBe(false);
    expect(open('osm', 0, 0)).toBe(true);
  });

  it('counts the budget of one token apart from the budget of another', () => {
    const tokens = new PlaceMapTokens();
    const first = tokens.issue(SECRET, 'member-1', centre, now);
    const second = tokens.issue(SECRET, 'member-1', centre, now + 1000);
    for (const layer of ['osm', 'sat'] as const) {
      for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
          const tile = { z: 15, x: centre.x + dx, y: centre.y + dy };
          expect(tokens.consume(SECRET, first, 'member-1', layer, tile, now)).toBe(true);
        }
      }
    }
    expect(
      tokens.consume(SECRET, second, 'member-1', 'osm', { z: 15, x: centre.x, y: centre.y }, now),
    ).toBe(true);
  });
});

import { NotFoundException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { signToken } from '../../common/signed-token.js';
import type { AppConfigService } from '../../config/app-config.service.js';
import {
  MAP_TOKEN_DOMAIN,
  MAP_TOKEN_MAX_TILES,
  MAP_TOKEN_TTL_SECONDS,
  MapTokenService,
} from './map-token.service.js';

const SECRET = 'a-secret-of-its-own-a-secret-of-its-own';
const NOW = Date.parse('2026-12-04T10:00:00Z');
const IP = '203.0.113.5';
const TILE = { z: 10, x: 518, y: 382 };

function service(secret: string | null = SECRET): MapTokenService {
  return new MapTokenService({
    placeTokenSecret: secret ?? undefined,
  } as unknown as AppConfigService);
}

function issued(s: MapTokenService, ip = IP, bbox?: Parameters<MapTokenService['issue']>[1]) {
  const result = s.issue(ip, bbox, NOW);
  if (!result) throw new Error('no token');
  return result;
}

function refused(run: () => void): void {
  expect(run).toThrow(NotFoundException);
}

describe('MapTokenService', () => {
  it('issues a token that expires in 30 minutes and serves a tile of the visitor`s network', () => {
    const s = service();
    const { token, expiresAt } = issued(s);
    expect(Date.parse(expiresAt) - NOW).toBe(MAP_TOKEN_TTL_SECONDS * 1000);
    expect(() => s.consume(token, IP, TILE, NOW + 1000)).not.toThrow();
    // Another machine of the same /24 is the same network.
    expect(() => s.consume(token, '203.0.113.200', TILE, NOW + 1000)).not.toThrow();
  });

  it('refuses a missing, malformed, forged or other-purpose token', () => {
    const s = service();
    refused(() => s.consume(undefined, IP, TILE, NOW));
    expect(() => s.consume('', IP, TILE, NOW)).toThrow(NotFoundException);
    refused(() => s.consume('garbage', IP, TILE, NOW));
    const forged = signToken('another-secret-another-secret-another', MAP_TOKEN_DOMAIN, {
      scope: 'map',
      exp: NOW / 1000 + 100,
      nonce: 'n',
      ip: '4:203.0.113',
    });
    refused(() => s.consume(forged, IP, TILE, NOW));
    const otherDomain = signToken(SECRET, 'neoqlick:place-token:v1', {
      scope: 'map',
      exp: NOW / 1000 + 100,
      nonce: 'n',
      ip: '4:203.0.113',
    });
    refused(() => s.consume(otherDomain, IP, TILE, NOW));
    const wrongScope = signToken(SECRET, MAP_TOKEN_DOMAIN, {
      scope: 'place',
      exp: NOW / 1000 + 100,
      nonce: 'n',
      ip: '4:203.0.113',
    });
    refused(() => s.consume(wrongScope, IP, TILE, NOW));
  });

  it('refuses an expired token', () => {
    const s = service();
    const { token } = issued(s);
    expect(() => s.consume(token, IP, TILE, NOW + MAP_TOKEN_TTL_SECONDS * 1000 - 1)).not.toThrow();
    refused(() => s.consume(token, IP, TILE, NOW + MAP_TOKEN_TTL_SECONDS * 1000));
  });

  it('refuses a token used from another network, IPv4 or IPv6', () => {
    const s = service();
    const { token } = issued(s);
    refused(() => s.consume(token, '198.51.100.5', TILE, NOW));
    refused(() => s.consume(token, '203.0.114.5', TILE, NOW));
    refused(() => s.consume(token, undefined, TILE, NOW));
    const v6 = issued(s, '2001:db8:abcd:1::1');
    expect(() => s.consume(v6.token, '2001:db8:abcd:ffff::9', TILE, NOW)).not.toThrow();
    refused(() => s.consume(v6.token, '2001:db8:abce:1::1', TILE, NOW));
    refused(() => s.consume(v6.token, IP, TILE, NOW));
  });

  it('refuses a tile outside the city`s box plus half a degree, and serves the ones inside', () => {
    const s = service();
    // The box of tile 10/518/382 (Barcelona), grown by 0.5 degrees by the service.
    const { token } = issued(s, IP, { minLng: 2.1, minLat: 41.3, maxLng: 2.2, maxLat: 41.4 });
    expect(() => s.consume(token, IP, TILE, NOW)).not.toThrow();
    // The next tile east: inside the margin.
    expect(() => s.consume(token, IP, { z: 10, x: 519, y: 382 }, NOW)).not.toThrow();
    // Madrid is far outside.
    refused(() => s.consume(token, IP, { z: 10, x: 520, y: 382 }, NOW));
    refused(() => s.consume(token, IP, { z: 10, x: 501, y: 386 }, NOW));
    refused(() => s.consume(token, IP, { z: 3, x: 0, y: 0 }, NOW));
  });

  it('serves a free-panning token (no box) any tile, up to 600 of them per token', () => {
    const s = service();
    const { token } = issued(s);
    for (let i = 0; i < MAP_TOKEN_MAX_TILES; i++) {
      s.consume(token, IP, { z: 12, x: i, y: 0 }, NOW);
    }
    refused(() => s.consume(token, IP, TILE, NOW));
    // The count is per token: a new one has its own 600.
    const second = issued(s);
    expect(() => s.consume(second.token, IP, TILE, NOW)).not.toThrow();
  });

  it('does not count a refused request against the 600', () => {
    const s = service();
    const { token } = issued(s, IP, { minLng: 2.1, minLat: 41.3, maxLng: 2.2, maxLat: 41.4 });
    for (let i = 0; i < 1000; i++) refused(() => s.consume(token, IP, { z: 3, x: 0, y: 0 }, NOW));
    expect(() => s.consume(token, IP, TILE, NOW)).not.toThrow();
  });

  it('issues nothing without the secret or without a usable address', () => {
    expect(service(null).issue(IP, undefined, NOW)).toBeNull();
    expect(service().issue(undefined, undefined, NOW)).toBeNull();
    expect(service().issue('nonsense', undefined, NOW)).toBeNull();
    refused(() => service(null).consume('x.y', IP, TILE, NOW));
  });
});

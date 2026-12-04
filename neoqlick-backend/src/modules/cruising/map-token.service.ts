import { randomBytes } from 'node:crypto';
import { Injectable, NotFoundException } from '@nestjs/common';
import { signToken, verifyToken } from '../../common/signed-token.js';
import { AppConfigService } from '../../config/app-config.service.js';
import type { Bbox } from './cruising.rules.js';
import { networkPrefix } from '../../common/network.js';
import { growBbox, tileTouches, type TileCoords } from './map-tiles.rules.js';

/** The HMAC's own domain prefix (6.3): a map token never verifies as any other kind of token. */
export const MAP_TOKEN_DOMAIN = 'neoqlick:map-token:v1';
/** A token lives 30 minutes; the map asks for a new one before that. */
export const MAP_TOKEN_TTL_SECONDS = 30 * 60;
/** Tiles one token (one nonce) may fetch. */
export const MAP_TOKEN_MAX_TILES = 600;
/** A city's token covers its box plus this many degrees. */
export const MAP_BBOX_MARGIN_DEGREES = 0.5;

interface MapTokenPayload {
  scope: 'map';
  /** Expiry, seconds since the epoch. */
  exp: number;
  nonce: string;
  /** The visitor's network (the /24 or /48), `networkPrefix`. */
  ip: string;
  bbox?: [number, number, number, number];
}

export interface IssuedMapToken {
  token: string;
  expiresAt: string;
}

function isPayload(value: unknown): value is MapTokenPayload {
  if (typeof value !== 'object' || value === null) return false;
  const p = value as Record<string, unknown>;
  const box = p.bbox;
  const boxOk =
    box === undefined ||
    (Array.isArray(box) && box.length === 4 && box.every((n) => typeof n === 'number'));
  return (
    p.scope === 'map' &&
    typeof p.exp === 'number' &&
    typeof p.nonce === 'string' &&
    typeof p.ip === 'string' &&
    boxOk
  );
}

/**
 * The map token of the satellite view (architecture 6.3): an HMAC-SHA256 of `{ scope, exp, nonce,
 * ipPrefix, bbox? }`, valid 30 minutes, bound to the visitor's network, good for 600 tiles (counted
 * per nonce in memory) and, for a city's map, only for tiles touching its box.
 */
@Injectable()
export class MapTokenService {
  /** Tiles served per nonce, with the nonce's expiry so a spent one is forgotten. */
  private readonly used = new Map<string, { count: number; exp: number }>();

  constructor(private readonly config: AppConfigService) {}

  /** A token for a visitor at this address, or null when there is no secret or no usable address. */
  issue(ip: string | undefined, bbox?: Bbox, now = Date.now()): IssuedMapToken | null {
    const secret = this.config.placeTokenSecret;
    const network = networkPrefix(ip);
    if (!secret || !network) return null;
    const exp = Math.floor(now / 1000) + MAP_TOKEN_TTL_SECONDS;
    const box = bbox ? growBbox(bbox, MAP_BBOX_MARGIN_DEGREES) : undefined;
    const payload: MapTokenPayload = {
      scope: 'map',
      exp,
      nonce: randomBytes(12).toString('base64url'),
      ip: network,
      ...(box ? { bbox: [box.minLng, box.minLat, box.maxLng, box.maxLat] } : {}),
    };
    this.forgetSpent(now);
    return {
      token: signToken(secret, MAP_TOKEN_DOMAIN, payload),
      expiresAt: new Date(exp * 1000).toISOString(),
    };
  }

  /**
   * Counts a tile against the token and says nothing when it is good. Throws 404 (the route does
   * not say why) when the token is missing, forged, expired, from another network, asked for a tile
   * outside its box, or has already served 600 tiles.
   */
  consume(
    token: string | undefined,
    ip: string | undefined,
    tile: TileCoords,
    now = Date.now(),
  ): void {
    const secret = this.config.placeTokenSecret;
    if (!secret || !token) throw new NotFoundException();
    const payload = verifyToken(secret, MAP_TOKEN_DOMAIN, token);
    if (!isPayload(payload)) throw new NotFoundException();
    if (payload.exp * 1000 <= now) throw new NotFoundException();
    if (payload.ip !== networkPrefix(ip)) throw new NotFoundException();
    if (payload.bbox) {
      const [minLng, minLat, maxLng, maxLat] = payload.bbox;
      if (!tileTouches(tile, { minLng, minLat, maxLng, maxLat })) throw new NotFoundException();
    }
    const spent = this.used.get(payload.nonce) ?? { count: 0, exp: payload.exp * 1000 };
    if (spent.count >= MAP_TOKEN_MAX_TILES) throw new NotFoundException();
    spent.count += 1;
    this.used.set(payload.nonce, spent);
  }

  private forgetSpent(now: number): void {
    for (const [nonce, spent] of this.used) {
      if (spent.exp <= now) this.used.delete(nonce);
    }
  }
}

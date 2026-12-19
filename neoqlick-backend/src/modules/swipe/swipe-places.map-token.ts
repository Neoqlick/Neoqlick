import { Injectable } from '@nestjs/common';
import { signToken, verifyToken } from '../../common/signed-token.js';
import {
  inNineTiles,
  isPlaceMapPayload,
  PLACE_MAP_TOKEN_DOMAIN,
  PLACE_TILE_ZOOM,
  TILE_BUDGET,
  type Tile,
  type TileLayer,
} from './swipe-places.rules.js';

/** A map token lives 30 minutes, as a place token does. */
export const PLACE_MAP_TOKEN_TTL_SECONDS = 30 * 60;

/**
 * The token that lets a place page's map ask for its tiles: an HMAC with a domain of its own over the
 * place's tile (made by the server from the stored coordinates), an expiry and the member it was
 * issued to. It opens the nine tiles around that one tile and nothing else, at most 18 distinct
 * `(layer, x, y)` per token (counted by the token's own MAC, in memory), so it is not a way to pull
 * a region of the map. Every refusal is the same: false.
 */
@Injectable()
export class PlaceMapTokens {
  private readonly spent = new Map<string, { tiles: Set<string>; exp: number }>();

  issue(secret: string, memberId: string, centre: Tile, now = Date.now()): string {
    this.forget(now);
    return signToken(secret, PLACE_MAP_TOKEN_DOMAIN, {
      scope: 'place-map',
      exp: Math.floor(now / 1000) + PLACE_MAP_TOKEN_TTL_SECONDS,
      z: PLACE_TILE_ZOOM,
      x: centre.x,
      y: centre.y,
      sub: memberId,
    });
  }

  /** Counts the tile against the token when it is good; false for everything else. */
  consume(
    secret: string,
    token: string,
    memberId: string,
    layer: TileLayer,
    tile: Tile,
    now = Date.now(),
  ): boolean {
    const payload = verifyToken(secret, PLACE_MAP_TOKEN_DOMAIN, token);
    if (!isPlaceMapPayload(payload)) return false;
    if (payload.exp * 1000 <= now || payload.sub !== memberId) return false;
    if (!inNineTiles({ z: payload.z, x: payload.x, y: payload.y }, tile)) return false;
    const mac = token.split('.')[1] ?? '';
    const entry = this.spent.get(mac) ?? { tiles: new Set<string>(), exp: payload.exp * 1000 };
    const id = `${layer}/${tile.x}/${tile.y}`;
    if (!entry.tiles.has(id)) {
      if (entry.tiles.size >= TILE_BUDGET) return false;
      entry.tiles.add(id);
    }
    this.spent.set(mac, entry);
    return true;
  }

  private forget(now: number): void {
    for (const [mac, entry] of this.spent) if (entry.exp <= now) this.spent.delete(mac);
  }
}

/**
 * The Map / Satellite view of Cruising's maps (architecture 6.3, decision 61), the parts that need
 * neither Leaflet nor the server: what the browser remembers, the attribution, how a tile's
 * address is checked and what a tile response may carry. The key lives only in the API.
 */

import type { Bbox } from '@/lib/cruising';

export type MapLayerName = 'map' | 'satellite';

/** Where the browser remembers the layer (a layer name only; never sent to the server). */
export const MAP_LAYER_STORAGE_KEY = 'nq-map-layer';

/**
 * The attribution shown while Satellite is on (the text Esri's documentation asks for), in
 * Leaflet's attribution control instead of OpenStreetMap's. One constant, so a change of wording
 * is one line.
 */
export const SATELLITE_ATTRIBUTION =
  'Powered by Esri | Esri, Vantor, Earthstar Geographics, and the GIS User Community';

/** The token lasts 30 minutes; the map asks for another before that. */
export const MAP_TOKEN_REFRESH_MS = 25 * 60 * 1000;

/** The highest zoom the satellite route serves. */
export const SATELLITE_MAX_ZOOM = 18;

/** What a map needs to offer Satellite: the page's token and the same-origin routes. */
export type SatelliteConfig = {
  token: string;
  /** `/es/cruising/api/satellite` (`/{z}/{x}/{y}?t=` follows). */
  tileBase: string;
  /** The same-origin route that answers with a fresh token. */
  tokenEndpoint: string;
  /** `minLng,minLat,maxLng,maxLat` of a city's or the health map's box; null for the free map. */
  bbox: string | null;
};

/** What the API answers to `POST /cruising/map/token`. */
export type MapTokenResponse = {
  token: string | null;
  expiresAt: string | null;
  satellite: boolean;
};

/**
 * The box of a city's or the health map's token: its places' box, a little wider so a single
 * place still has an area. Null for a box that crosses the antimeridian (no satellite there).
 */
export function satelliteBox(
  bounds: { south: number; west: number; north: number; east: number } | null,
): Bbox | null {
  if (!bounds || bounds.west > bounds.east) return null;
  const pad = 0.01;
  return {
    minLng: Math.max(-180, bounds.west - pad),
    minLat: Math.max(-90, bounds.south - pad),
    maxLng: Math.min(180, bounds.east + pad),
    maxLat: Math.min(90, bounds.north + pad),
  };
}

/** How far outside its box the API serves a city's or the health map's token (degrees). */
export const TOKEN_BOX_MARGIN = 0.5;

/**
 * The area a token serves as Leaflet corners (`[lat, lng]` south-west and north-east): the
 * page's box plus the API's margin. Null for the free map, which pans anywhere. The layer asks for
 * no tile outside it, so panning away never produces a refused request.
 */
export function tokenBounds(bbox: string | null): [[number, number], [number, number]] | null {
  const parts = bbox?.split(',').map(Number);
  if (!parts || parts.length !== 4 || !parts.every(Number.isFinite)) return null;
  const [minLng, minLat, maxLng, maxLat] = parts as [number, number, number, number];
  return [
    [minLat - TOKEN_BOX_MARGIN, minLng - TOKEN_BOX_MARGIN],
    [maxLat + TOKEN_BOX_MARGIN, maxLng + TOKEN_BOX_MARGIN],
  ];
}

/** The seconds a 429 asks for (`Retry-After`), kept between 1 and 30; 2 when it says nothing. */
export function retryDelaySeconds(header: string | null): number {
  const seconds = header && /^\d{1,4}$/.test(header) ? Number(header) : 2;
  return Math.min(30, Math.max(1, seconds));
}

/** The remembered layer; Map when nothing is stored or the storage is blocked. */
export function readStoredLayer(): MapLayerName {
  try {
    return window.localStorage.getItem(MAP_LAYER_STORAGE_KEY) === 'satellite' ? 'satellite' : 'map';
  } catch {
    return 'map';
  }
}

export function writeStoredLayer(layer: MapLayerName): void {
  try {
    window.localStorage.setItem(MAP_LAYER_STORAGE_KEY, layer);
  } catch {
    // A blocked storage just means the choice is not remembered.
  }
}

/** The tile route answers a paused service with 429 and `X-Satellite: paused`. */
export function isPausedResponse(status: number, header: string | null): boolean {
  return status === 429 && header === 'paused';
}

/** A tile coordinate in the address: digits only and short, else null. */
export function tilePart(value: string): number | null {
  if (!/^\d{1,8}$/.test(value)) return null;
  return Number(value);
}

/** A token as the API issues it: URL-safe characters and a sane length. */
export function isTokenShape(value: string | null): value is string {
  return value !== null && /^[A-Za-z0-9._~-]{16,1024}$/.test(value);
}

/** The statuses of the API's tile route that reach the browser as they are. */
export function satelliteStatus(status: number): number {
  return status === 200 || status === 404 || status === 429 ? status : 502;
}

/**
 * The headers of a tile the proxy sends: the type (images only) and the `Cache-Control` the API
 * passes on from Esri, plus `X-Satellite: paused` when the API says so. Nothing else of what
 * the API sent leaves this site.
 */
export function satelliteResponseHeaders(upstream: Headers): Headers {
  const headers = new Headers();
  const type = upstream.get('Content-Type');
  if (type?.startsWith('image/')) headers.set('Content-Type', type);
  headers.set('Cache-Control', upstream.get('Cache-Control') ?? 'private, no-store');
  if (upstream.get('X-Satellite') === 'paused') headers.set('X-Satellite', 'paused');
  // Seconds only: how long a quota's 429 asks the map to wait before one more try.
  const wait = upstream.get('Retry-After');
  if (wait && /^\d{1,4}$/.test(wait)) headers.set('Retry-After', wait);
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('X-Robots-Tag', 'noindex');
  return headers;
}

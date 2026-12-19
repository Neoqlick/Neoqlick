/**
 * Pure rules of the location sticker's places: the rounded position, the search text, what a
 * result must be to be offered, the signed tokens, the tile arithmetic and the label's box.
 * Nothing here reads the database or the network.
 */
import { BadRequestException } from '@nestjs/common';
import { z } from 'zod';
import { signToken, verifyToken } from '../../common/signed-token.js';
import { sharesContact } from './swipe-chat-guard.js';

/** The HMAC's own domain prefix: a place token never verifies as any other kind of token. */
export const PLACE_TOKEN_DOMAIN = 'neoqlick:place-token:v1';
/** The map token of a place page has its own domain too, never the Cruising map token's. */
export const PLACE_MAP_TOKEN_DOMAIN = 'neoqlick:place-map-token:v1';
export const PLACE_TOKEN_TTL_SECONDS = 30 * 60;

export const PLACE_NAME_MAX = 80;
export const PLACE_KIND_MAX = 40;
export const PLACE_TEXT_MAX = 40;
export const PLACE_QUERY_MIN = 3;
export const PLACE_QUERY_MAX = 100;
/** The longest list a sheet gets. */
export const PLACE_RESULTS_MAX = 10;
/** What the search service is asked for (the filter leaves fewer than it returns). */
export const NEARBY_RADIUS_KM = 1;
export const NEARBY_LIMIT = 30;
export const SEARCH_LIMIT = 20;
/** The position the bias of a search is sent with: 2 decimals, about 1 km. */
export const SEARCH_BIAS_DECIMALS = 2;

/** `N`, `W` or `R` and the OSM id. */
export const PLACE_KEY_PATTERN = /^[NWR][1-9]\d{0,18}$/;

/**
 * The OSM keys of a named public venue, or a named place (a suburb, a city): what the search is
 * asked for (`osm_tag`, one parameter each) and what a result must be to stay.
 */
export const PLACE_OSM_KEYS = ['amenity', 'shop', 'leisure', 'tourism', 'office', 'place'] as const;
/** A `place` that is somebody's home, not a place anybody goes to. */
const PRIVATE_PLACE_VALUES = new Set(['house', 'houses', 'residential', 'isolated_dwelling']);

/** The zoom of the place page's map and its nine tiles. */
export const PLACE_TILE_ZOOM = 15;
export const TILE_BUDGET = 18;

// ---- The position -------------------------------------------------------------------------------

/** How many decimals a number is written with (`1e-7` and the float noise of `0.1 + 0.2` have many). */
export function decimalsOf(value: number): number {
  const text = String(value);
  if (/e/i.test(text)) return Number.POSITIVE_INFINITY;
  const dot = text.indexOf('.');
  return dot === -1 ? 0 : text.length - dot - 1;
}

const coordinate = (label: string, max: number) =>
  z
    .number({ error: `${label} must be a number` })

    .min(-max)
    .max(max)
    .refine((value) => decimalsOf(value) <= 3, {
      message: `${label} has at most 3 decimals: round the position before sending it`,
    });

/** What the browser sends: a position rounded to three decimals. */
export const roundedLat = () => coordinate('lat', 90);
export const roundedLon = () => coordinate('lon', 180);

export const nearbyBodySchema = z.object({ lat: roundedLat(), lon: roundedLon() });
export type NearbyBody = z.infer<typeof nearbyBodySchema>;

const hasControl = (text: string): boolean => /\p{Cc}/u.test(text);

export const searchBodySchema = z
  .object({
    q: z
      .string()
      .transform((text) => text.trim())
      .refine((text) => text.length >= PLACE_QUERY_MIN && text.length <= PLACE_QUERY_MAX, {
        message: `q is ${PLACE_QUERY_MIN} to ${PLACE_QUERY_MAX} characters`,
      })
      .refine((text) => !hasControl(text), { message: 'q has no control characters' }),
    lat: roundedLat().optional(),
    lon: roundedLon().optional(),
  })
  .refine((body) => (body.lat === undefined) === (body.lon === undefined), {
    message: 'lat and lon come together',
    path: ['lat'],
  });
export type SearchBody = z.infer<typeof searchBodySchema>;

/** A body parsed by the service after the gate: a 400 that never repeats what was sent. */
export function parseBody<T>(schema: z.ZodType<T>, body: unknown): T {
  const parsed = schema.safeParse(body);
  if (parsed.success) return parsed.data;
  throw new BadRequestException({
    message: 'Validation failed',
    errors: parsed.error.issues.map((issue) => ({
      path: issue.path.join('.'),
      message: issue.message,
    })),
  });
}

/** A position at `decimals` decimals, as text for the search bias (no float noise). */
export function atDecimals(value: number, decimals: number): string {
  return (Math.round(value * 10 ** decimals) / 10 ** decimals).toFixed(decimals);
}

/** The search text as the cache sees it: lower-cased, spaces collapsed. */
export function normaliseQuery(text: string): string {
  return text.trim().replace(/\s+/g, ' ').toLowerCase();
}

// ---- What a result must be to be offered --------------------------------------------------------

/** A place a sheet lists; the token that goes with it is made when the answer is. */
export interface PlaceCandidate {
  key: string;
  name: string;
  kind: string | null;
  lat: number;
  lon: number;
  area: string | null;
}

const featureSchema = z.object({
  properties: z.object({
    osm_type: z.enum(['N', 'W', 'R']),
    osm_id: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    osm_key: z.string(),
    osm_value: z.string().optional(),
    name: z.string().optional(),
    city: z.string().optional(),
    district: z.string().optional(),
    locality: z.string().optional(),
    county: z.string().optional(),
  }),
  geometry: z.object({ coordinates: z.tuple([z.number(), z.number()]) }),
});

/** Control, bidirectional-override and zero-width characters: OSM is edited by anybody. */
const INVISIBLE = /[\p{Cc}​-‏؜‪-‮⁠-⁩﻿]/gu;

/** A text from the search service as a label: nothing invisible, one space, at most `max` characters. */
export function cleanLabel(text: string | undefined, max: number): string | null {
  if (text === undefined) return null;
  const clean = text.replace(INVISIBLE, ' ').replace(/\s+/g, ' ').trim();
  if (clean === '') return null;
  return Array.from(clean).slice(0, max).join('');
}

/**
 * The places of an answer of the search service that may be offered: a named public venue (OSM key
 * `amenity`, `shop`, `leisure`, `tourism` or `office`) or a named `place` that is not somebody's home.
 * Decided by the OSM key and value only: the service gives most point venues `type: house` and many
 * a house number, and neither is a reason to drop one. A street, a house number and a postcode are
 * never read, so they are never returned or stored. A result with no name, with a name that gives a
 * way to contact someone, with a bad key or bad coordinates is left out; so is a repeat.
 */
export function placesFrom(collection: unknown): PlaceCandidate[] {
  const features = (collection as { features?: unknown } | null)?.features;
  if (!Array.isArray(features)) return [];
  const seen = new Set<string>();
  const out: PlaceCandidate[] = [];
  for (const raw of features) {
    const parsed = featureSchema.safeParse(raw);
    if (!parsed.success) continue;
    const { properties: p, geometry } = parsed.data;
    const key = `${p.osm_type}${p.osm_id}`;
    if (!PLACE_KEY_PATTERN.test(key) || seen.has(key)) continue;
    if (!(PLACE_OSM_KEYS as readonly string[]).includes(p.osm_key)) continue;
    if (p.osm_key === 'place' && PRIVATE_PLACE_VALUES.has(p.osm_value ?? '')) continue;
    const name = cleanLabel(p.name, PLACE_NAME_MAX);
    if (name === null || sharesContact(name)) continue;
    const [lon, lat] = geometry.coordinates;
    if (lat < -90 || lat > 90 || lon < -180 || lon > 180) continue;
    const kind =
      p.osm_value !== undefined && /^[a-z0-9_:-]{1,40}$/.test(p.osm_value) ? p.osm_value : null;
    const area = cleanLabel(p.city ?? p.district ?? p.locality ?? p.county, PLACE_NAME_MAX);
    seen.add(key);
    out.push({ key, name, kind, lat, lon, area });
    if (out.length === PLACE_RESULTS_MAX) break;
  }
  return out;
}

// ---- The place token ----------------------------------------------------------------------------

const placeTokenPayload = z.object({
  k: z.string().regex(PLACE_KEY_PATTERN),
  // Counted in code points, as `cleanLabel` cuts: an emoji is one, though two UTF-16 units.
  n: z.string().refine((name) => {
    const length = Array.from(name).length;
    return length >= 1 && length <= PLACE_NAME_MAX;
  }),
  t: z
    .string()
    .regex(/^[a-z0-9_:-]{1,40}$/)
    .nullable(),
  la: z.number().min(-90).max(90),
  lo: z.number().min(-180).max(180),
  exp: z.number().int(),
});

/** What a verified place token carries: the only place data a publish stores. */
export interface PlaceData {
  key: string;
  name: string;
  kind: string | null;
  lat: number;
  lon: number;
}

/** A signed token of a place, valid 30 minutes. */
export function issuePlaceToken(secret: string, place: PlaceCandidate, now: number): string {
  return signToken(secret, PLACE_TOKEN_DOMAIN, {
    k: place.key,
    n: place.name,
    t: place.kind,
    la: place.lat,
    lo: place.lon,
    exp: Math.floor(now / 1000) + PLACE_TOKEN_TTL_SECONDS,
  });
}

/** The place of a token this secret signed and that has not run out, else null. */
export function readPlaceToken(secret: string, token: string, now: number): PlaceData | null {
  const payload = placeTokenPayload.safeParse(verifyToken(secret, PLACE_TOKEN_DOMAIN, token));
  if (!payload.success || payload.data.exp * 1000 <= now) return null;
  const { k, n, t, la, lo } = payload.data;
  return { key: k, name: n, kind: t, lat: la, lon: lo };
}

// ---- The label's box ----------------------------------------------------------------------------

/** The label's place in the frame: the centre and size as fractions of it, the rotation in turns. */
export interface PlaceBox {
  x: number;
  y: number;
  w: number;
  h: number;
  rot: number;
}

const NUMBER_TEXT = /^\d{1,10}(?:\.\d{1,15})?$/;

function read(text: string | undefined): number | null {
  return text !== undefined && NUMBER_TEXT.test(text.trim()) ? Number(text.trim()) : null;
}

/** A box from five multipart strings, or null when any is missing, not a plain number or out of range. */
export function parseBox(parts: {
  x?: string;
  y?: string;
  w?: string;
  h?: string;
  rot?: string;
}): PlaceBox | null {
  const x = read(parts.x);
  const y = read(parts.y);
  const w = read(parts.w);
  const h = read(parts.h);
  const rot = read(parts.rot);
  if (x === null || y === null || w === null || h === null || rot === null) return null;
  if (x > 1 || y > 1 || rot > 1 || w <= 0 || w > 1 || h <= 0 || h > 1) return null;
  return { x, y, w, h, rot };
}

/** A plain label as typed: trimmed, 1 to 40 characters, nothing invisible. */
export function cleanPlaceText(text: string): string | null {
  const clean = cleanLabel(text, PLACE_TEXT_MAX + 1);
  if (clean === null || Array.from(clean).length > PLACE_TEXT_MAX) return null;
  return clean;
}

// ---- The tiles ----------------------------------------------------------------------------------

export interface Tile {
  z: number;
  x: number;
  y: number;
}

/** The Web Mercator tile a position falls in. */
export function tileOf(lat: number, lon: number, zoom: number): Tile {
  const size = 2 ** zoom;
  const clamped = Math.max(-85.0511287798, Math.min(85.0511287798, lat));
  const rad = (clamped * Math.PI) / 180;
  const x = Math.floor(((lon + 180) / 360) * size);
  const y = Math.floor(((1 - Math.asinh(Math.tan(rad)) / Math.PI) / 2) * size);
  return { z: zoom, x: Math.min(size - 1, Math.max(0, x)), y: Math.min(size - 1, Math.max(0, y)) };
}

/** Whether a tile is the centre or one of the eight around it (the world has no wrap here). */
export function inNineTiles(centre: Tile, tile: Tile): boolean {
  return (
    tile.z === centre.z &&
    Math.abs(tile.x - centre.x) <= 1 &&
    Math.abs(tile.y - centre.y) <= 1 &&
    tile.x >= 0 &&
    tile.y >= 0 &&
    tile.x < 2 ** tile.z &&
    tile.y < 2 ** tile.z
  );
}

/** The `y` of a tile route is `<digits>.png`. */
export function parseTileY(text: string): string | null {
  const match = /^(\d{1,8})\.png$/.exec(text);
  return match ? match[1]! : null;
}

export const TILE_LAYERS = ['osm', 'sat'] as const;
export type TileLayer = (typeof TILE_LAYERS)[number];

/** The first bytes of a PNG. */
export function isPng(bytes: Uint8Array): boolean {
  const magic = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  return bytes.length > magic.length && magic.every((byte, index) => bytes[index] === byte);
}

/** The map token's payload. */
export interface PlaceMapPayload {
  scope: 'place-map';
  exp: number;
  z: number;
  x: number;
  y: number;
  /** The member the token was issued to. */
  sub: string;
}

export function isPlaceMapPayload(value: unknown): value is PlaceMapPayload {
  if (typeof value !== 'object' || value === null) return false;
  const p = value as Record<string, unknown>;
  return (
    p.scope === 'place-map' &&
    typeof p.exp === 'number' &&
    p.z === PLACE_TILE_ZOOM &&
    Number.isInteger(p.x) &&
    Number.isInteger(p.y) &&
    typeof p.sub === 'string'
  );
}

/** What a publish stores of the place: the token's data or a plain label, and the label's box. */
export interface PlaceToStore {
  placeKey: string | null;
  placeName: string;
  placeKind: string | null;
  placeLat: number | null;
  placeLon: number | null;
  placeX: number;
  placeY: number;
  placeW: number;
  placeH: number;
  placeRot: number;
}

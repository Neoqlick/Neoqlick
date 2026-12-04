import { isIPv4, isIPv6 } from 'node:net';
import type { Bbox } from './cruising.rules.js';

/** The zoom levels the satellite route serves (architecture 6.3). */
export const SAT_MIN_ZOOM = 1;
export const SAT_MAX_ZOOM = 18;

export interface TileCoords {
  z: number;
  x: number;
  y: number;
}

/**
 * A tile asked for in the URL: three whole numbers, zoom 1 to 18, `x` and `y` inside the grid of
 * that zoom. Anything else (a letter, a sign, a decimal, too long) is not a tile: null.
 */
export function parseTile(z: string, x: string, y: string): TileCoords | null {
  if (![z, x, y].every((part) => /^\d{1,8}$/.test(part))) return null;
  const tile = { z: Number(z), x: Number(x), y: Number(y) };
  if (tile.z < SAT_MIN_ZOOM || tile.z > SAT_MAX_ZOOM) return null;
  const size = 2 ** tile.z;
  return tile.x < size && tile.y < size ? tile : null;
}

/** The longitude and latitude edges of a Web Mercator tile. */
export function tileBounds({ z, x, y }: TileCoords): Bbox {
  const size = 2 ** z;
  const lat = (row: number): number =>
    (Math.atan(Math.sinh(Math.PI * (1 - (2 * row) / size))) * 180) / Math.PI;
  return {
    minLng: (x / size) * 360 - 180,
    maxLng: ((x + 1) / size) * 360 - 180,
    minLat: lat(y + 1),
    maxLat: lat(y),
  };
}

/** Whether a tile overlaps a box (the tiles that draw a city's map are the ones that touch it). */
export function tileTouches(tile: TileCoords, box: Bbox): boolean {
  const edges = tileBounds(tile);
  return (
    edges.minLng < box.maxLng &&
    edges.maxLng > box.minLng &&
    edges.minLat < box.maxLat &&
    edges.maxLat > box.minLat
  );
}

/** A box grown by `degrees` on every side and kept inside the world. */
export function growBbox(box: Bbox, degrees: number): Bbox {
  return {
    minLng: Math.max(-180, box.minLng - degrees),
    minLat: Math.max(-90, box.minLat - degrees),
    maxLng: Math.min(180, box.maxLng + degrees),
    maxLat: Math.min(90, box.maxLat + degrees),
  };
}

/**
 * The network a visitor's address belongs to: the /24 of an IPv4 address and the /48 of an IPv6
 * one (an IPv4-mapped IPv6 address is read as the IPv4 one). Null when it is neither.
 */
export function networkPrefix(ip: string | undefined): string | null {
  if (!ip) return null;
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(ip);
  const address = mapped?.[1] ?? ip;
  if (isIPv4(address)) return `4:${address.split('.').slice(0, 3).join('.')}`;
  if (isIPv6(address)) {
    const groups = expandIPv6(address);
    return groups ? `6:${groups.slice(0, 3).join(':')}` : null;
  }
  return null;
}

/** The eight 16-bit groups of an IPv6 address, as four hex digits each. */
function expandIPv6(address: string): string[] | null {
  const bare = address.split('%')[0] ?? address;
  const [head, tail, ...rest] = bare.split('::');
  if (rest.length > 0) return null;
  const left = head === undefined || head === '' ? [] : head.split(':');
  const right = tail === undefined || tail === '' ? [] : tail.split(':');
  const missing = 8 - left.length - right.length;
  if (tail === undefined ? missing !== 0 : missing < 1) return null;
  const zeros = tail === undefined ? [] : Array<string>(missing).fill('0');
  const groups = [...left, ...zeros, ...right];
  if (groups.length !== 8 || !groups.every((group) => /^[0-9a-f]{1,4}$/i.test(group))) return null;
  return groups.map((group) => group.toLowerCase().padStart(4, '0'));
}

/** The UTC day (`2026-12-04`) and month (`2026-12`) a moment falls in: the keys of the counters. */
export function usagePeriods(now: Date): { day: string; month: string } {
  const day = now.toISOString().slice(0, 10);
  return { day, month: day.slice(0, 7) };
}

/** The first moment after the UTC day and after the UTC month of `now`. */
export function periodEnds(now: Date): { day: number; month: number } {
  const year = now.getUTCFullYear();
  const month = now.getUTCMonth();
  return {
    day: Date.UTC(year, month, now.getUTCDate() + 1),
    month: Date.UTC(year, month + 1, 1),
  };
}

/**
 * How many seconds Esri's `Cache-Control` lets a tile be kept (`s-maxage`, else `max-age`, less its
 * `Age`); 0 when it says not to keep it (`no-store`, `no-cache`, `private`) or says nothing.
 */
export function keepSeconds(cacheControl: string | null, age: string | null): number {
  if (!cacheControl) return 0;
  const directives = cacheControl
    .toLowerCase()
    .split(',')
    .map((part) => part.trim());
  if (directives.some((part) => ['no-store', 'no-cache', 'private'].includes(part))) return 0;
  const value = (name: string): number | null => {
    const found = directives.find((part) => part.startsWith(`${name}=`));
    const seconds = found ? Number(found.slice(name.length + 1).replace(/"/g, '')) : Number.NaN;
    return Number.isFinite(seconds) && seconds >= 0 ? Math.floor(seconds) : null;
  };
  const lifetime = value('s-maxage') ?? value('max-age');
  if (lifetime === null) return 0;
  const aged = age !== null && /^\d{1,9}$/.test(age.trim()) ? Number(age) : 0;
  return Math.max(0, lifetime - aged);
}

/** Hides the API key, and any `token=` query value, in a text bound for a log. */
export function redactSecrets(text: string, apiKey: string): string {
  const withoutKey = apiKey ? text.split(apiKey).join('[redacted]') : text;
  return withoutKey.replace(/([?&]token=)[^&\s"']*/gi, '$1[redacted]');
}

/**
 * Spaces the requests sent to Esri: one slot every `1000 / perSecond` ms. A request gets the wait
 * until its slot, or null when that wait would pass `maxWaitMs` (the caller answers 429).
 */
export class UpstreamPacer {
  private nextSlot = 0;

  constructor(
    private readonly perSecond: number,
    private readonly maxWaitMs: number,
  ) {}

  reserve(now: number): number | null {
    const slot = Math.max(this.nextSlot, now);
    const wait = slot - now;
    if (wait > this.maxWaitMs) return null;
    this.nextSlot = slot + 1000 / this.perSecond;
    return wait;
  }
}

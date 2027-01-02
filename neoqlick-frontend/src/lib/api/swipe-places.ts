import 'server-only';
import { cookies, headers as requestHeaders } from 'next/headers';
import { ACCESS_COOKIE } from '@/lib/auth/constants';
import { clientHeaders } from '@/lib/auth/refresh';
import { env } from '@/lib/env';
import {
  parsePlaceItems,
  type PlaceItem,
  type PlacePageData,
  type Position,
  type TileLayerName,
} from '../swipe-places';
import { apiFetch } from './client';
import type { TrayPerson } from './swipe-social';

/**
 * The Flash location sticker's calls to the API. The lookups carry a position and a typed text in
 * a POST body (never in an address, so neither reaches a log); every call sets `forwardClientIp`
 * because the API limits per visitor. Nothing here logs or keeps what it is given.
 */

/** The places near a position (already rounded to three decimals by the browser). */
export async function nearbyPlaces(position: Position): Promise<PlaceItem[]> {
  const answer = await apiFetch<unknown>('/swipe/places/nearby', {
    method: 'POST',
    body: { lat: position.lat, lon: position.lon },
    auth: 'required',
    forwardClientIp: true,
  });
  return parsePlaceItems(answer);
}

/** The places a typed text finds, with the position only as a bias. */
export async function searchPlaces(q: string, position: Position | null): Promise<PlaceItem[]> {
  const answer = await apiFetch<unknown>('/swipe/places/search', {
    method: 'POST',
    body: position ? { q, lat: position.lat, lon: position.lon } : { q },
    auth: 'required',
    forwardClientIp: true,
  });
  return parsePlaceItems(answer);
}

/** The context a place page is asked in: what the link said, passed on as it came. */
export type PlacePageQuery = { flash: string; highlight?: string; archive?: string };

/** `GET /swipe/places/:key`: 404 for every cause, as the API answers it. */
export function getPlacePage(key: string, query: PlacePageQuery) {
  return apiFetch<PlacePageData & { people: TrayPerson[] }>(
    `/swipe/places/${encodeURIComponent(key)}`,
    { auth: 'required', forwardClientIp: true, query },
  );
}

const PRIVATE_HEADERS = {
  'Cache-Control': 'private, no-store',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'X-Robots-Tag': 'noindex',
};

/** The API's tile route takes longer than 9 s at worst; the call waits a little more. */
export const TILE_TIMEOUT_MS = 12_000;

/**
 * One map tile through the API's authenticated route, with the visitor's session. Only an image
 * is passed on; a refusal is its status with no body. The map token is in the query of the call to
 * the API and nowhere else. `Retry-After` and, for satellite, `X-Satellite` are passed on.
 */
export async function fetchPlaceTile(
  layer: TileLayerName,
  z: string,
  x: string,
  y: string,
  token: string,
): Promise<Response> {
  const store = await cookies();
  const bearer = store.get(ACCESS_COOKIE)?.value;
  if (!bearer) return new Response(null, { status: 401, headers: PRIVATE_HEADERS });
  const forwarded = clientHeaders(await requestHeaders());
  let upstream: Response;
  try {
    upstream = await fetch(
      `${env.API_URL}/swipe/tiles/${layer}/${z}/${x}/${y}.png?t=${encodeURIComponent(token)}`,
      {
        headers: { Authorization: `Bearer ${bearer}`, ...forwarded },
        cache: 'no-store',
        redirect: 'manual',
        signal: AbortSignal.timeout(TILE_TIMEOUT_MS),
      },
    );
  } catch {
    return new Response(null, { status: 502, headers: PRIVATE_HEADERS });
  }
  if (!upstream.ok) {
    await upstream.body?.cancel();
    const extra: Record<string, string> = {};
    const wait = upstream.headers.get('retry-after');
    if (upstream.status === 429 && wait && /^\d{1,3}$/.test(wait)) extra['Retry-After'] = wait;
    if (
      layer === 'sat' &&
      upstream.status === 429 &&
      upstream.headers.get('x-satellite') === 'paused'
    ) {
      extra['X-Satellite'] = 'paused';
    }
    const status = [401, 404, 429].includes(upstream.status) ? upstream.status : 502;
    return new Response(null, { status, headers: { ...PRIVATE_HEADERS, ...extra } });
  }
  const type = upstream.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase();
  if ((type !== 'image/png' && type !== 'image/jpeg') || !upstream.body) {
    await upstream.body?.cancel();
    return new Response(null, { status: 502, headers: PRIVATE_HEADERS });
  }
  return new Response(upstream.body, {
    status: 200,
    headers: { ...PRIVATE_HEADERS, 'Content-Type': type },
  });
}

import 'server-only';
import { headers as requestHeaders } from 'next/headers';
import { clientHeaders } from '@/lib/auth/refresh';
import { env } from '@/lib/env';
import { cruisingPath, formatBbox, type Bbox } from '@/lib/cruising';
import {
  satelliteResponseHeaders,
  satelliteStatus,
  type MapTokenResponse,
  type SatelliteConfig,
} from '@/lib/cruising-satellite';
import { apiFetch } from './client';

/**
 * A map token (`POST /cruising/map/token`, server to server with the visitor's IP: the token is
 * bound to their network). A city's or the health map's call carries the box its tokens are
 * limited to. Null when the API is unreachable or refuses: the map then has no toggle.
 */
export async function requestMapToken(bbox: string | null): Promise<MapTokenResponse | null> {
  try {
    const result = await apiFetch<MapTokenResponse>('/cruising/map/token', {
      method: 'POST',
      body: bbox ? { bbox } : {},
      forwardClientIp: true,
    });
    return typeof result?.satellite === 'boolean' &&
      (!result.satellite || typeof result.token === 'string')
      ? result
      : null;
  } catch {
    return null;
  }
}

/**
 * What a map page needs to offer Satellite, or null (no toggle) when satellite is off, paused or
 * the API cannot be reached. `box` is a city's or the health map's box; omit it for /map.
 */
export async function getSatelliteConfig(
  locale: string,
  onHost: boolean,
  box?: Bbox | null,
): Promise<SatelliteConfig | null> {
  const bbox = box ? formatBbox(box) : null;
  const issued = await requestMapToken(bbox);
  if (!issued?.satellite || !issued.token) return null;
  return {
    token: issued.token,
    tileBase: cruisingPath(locale, '/api/satellite', onHost),
    tokenEndpoint: cruisingPath(locale, '/api/map-token', onHost),
    bbox,
  };
}

/**
 * One satellite tile for the same-origin route: the API gets the token and the visitor's IP and
 * its answer's type and `Cache-Control` come back. Any status the contract does not name is a 502.
 */
export async function fetchSatelliteTile(
  z: number,
  x: number,
  y: number,
  token: string,
): Promise<Response> {
  const upstream = await fetch(
    `${env.API_URL}/cruising/map/satellite/${z}/${x}/${y}?t=${encodeURIComponent(token)}`,
    {
      headers: clientHeaders(await requestHeaders()),
      cache: 'no-store',
      signal: AbortSignal.timeout(10_000),
    },
  ).catch(() => null);
  if (!upstream) {
    return new Response(null, { status: 502, headers: { 'Cache-Control': 'no-store' } });
  }
  const status = satelliteStatus(upstream.status);
  if (status !== 200 || !upstream.body) {
    await upstream.body?.cancel().catch(() => undefined);
    const headers = satelliteResponseHeaders(upstream.headers);
    headers.delete('Content-Type');
    headers.set('Cache-Control', 'no-store');
    return new Response(null, { status, headers });
  }
  return new Response(upstream.body, {
    status,
    headers: satelliteResponseHeaders(upstream.headers),
  });
}

import { headers } from 'next/headers';
import { clientHeaders } from '@/lib/auth/refresh';
import { env } from '@/lib/env';
import { osmDataResponse } from '@/lib/osm-data';
import { webappForHost } from '@/lib/webapps';

/**
 * `/osm-data.geojson` on Cruising's host: the open data file of the venues imported from
 * OpenStreetMap, under the ODbL. The API's file is fetched here, on the server (the browser never
 * calls the API), and passed on as it is. A path with a dot is left alone by the proxy.
 */
export const dynamic = 'force-dynamic';

export async function GET(): Promise<Response> {
  const incoming = await headers();
  if (webappForHost(incoming.get('host')) !== 'cruising')
    return new Response(null, { status: 404 });
  try {
    const upstream = await fetch(`${env.API_URL}/cruising/osm/data`, {
      // The visitor's address goes along, so the API's limit is per visitor and not per server.
      headers: { ...clientHeaders(incoming), Accept: 'application/geo+json, application/json' },
      cache: 'no-store',
      signal: AbortSignal.timeout(15_000),
    });
    return osmDataResponse(upstream);
  } catch {
    return osmDataResponse(new Response(null, { status: 502 }));
  }
}

import { fetchSatelliteTile } from '@/lib/api/cruising-map';
import { isTokenShape, tilePart } from '@/lib/cruising-satellite';

export const dynamic = 'force-dynamic';

type Context = { params: Promise<{ z: string; x: string; y: string }> };

/**
 * One satellite tile for the maps (a BFF: the browser never calls the API, and Esri's key never
 * leaves it). Not a general proxy: the tile needs the map token the page was given (`?t=`), and
 * the API refuses it past its box, quota or cap (429 with `X-Satellite: paused`, which the map
 * answers by falling back to Map). Only the tile, its type and its `Cache-Control` are passed on.
 */
export async function GET(request: Request, { params }: Context) {
  const { z, x, y } = await params;
  const token = new URL(request.url).searchParams.get('t');
  const zoom = tilePart(z);
  const column = tilePart(x);
  const row = tilePart(y);
  if (zoom === null || column === null || row === null || !isTokenShape(token)) {
    return new Response(null, { status: 404, headers: { 'Cache-Control': 'no-store' } });
  }
  return fetchSatelliteTile(zoom, column, row, token);
}

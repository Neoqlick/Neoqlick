import { fetchPlaceTile } from '@/lib/api/swipe-places';
import { PLACE_ZOOM } from '@/lib/swipe-places';

const HEADERS = {
  'Cache-Control': 'private, no-store',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'X-Robots-Tag': 'noindex',
};

const DIGITS = /^\d{1,8}$/;
const TILE_Y = /^(\d{1,8})\.png$/;
/** The map token: what the API issues, a cheap filter so junk never reaches it (the API decides). */
const TOKEN = /^[A-Za-z0-9._~-]{16,1024}$/;

type Context = { params: Promise<{ layer: string; z: string; x: string; y: string }> };

/**
 * One tile of a place's map, through the API's authenticated route: `/<lang>/swipe/place-tile/
 * <layer>/15/<x>/<y>.png?t=<map token>`. It is not a tile proxy: the shapes are checked here, the
 * API checks the token (the place's nine tiles, 18 at most) and answers 404 for every other cause.
 * The browser never calls the API; the token travels in this request and the one to the API only.
 */
export async function GET(request: Request, { params }: Context) {
  const { layer, z, x, y } = await params;
  const row = TILE_Y.exec(y)?.[1];
  const token = new URL(request.url).searchParams.get('t') ?? '';
  if (
    (layer !== 'osm' && layer !== 'sat') ||
    z !== String(PLACE_ZOOM) ||
    !DIGITS.test(x) ||
    !row ||
    !TOKEN.test(token)
  ) {
    return new Response(null, { status: 404, headers: HEADERS });
  }
  return fetchPlaceTile(layer, z, x, row, token);
}

import { fetchFlashImage } from '@/lib/api/swipe-social';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const PRIVATE_HEADERS = {
  'Cache-Control': 'no-store, private',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'X-Robots-Tag': 'noindex',
};

/**
 * Serves a Destacado's cover (`GET /swipe/highlights/:id/cover`) with the Destacado's own access:
 * the API answers 404 when the viewer may not see it (the circle then draws the initial). Never
 * cached, never indexed.
 */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!UUID.test(id)) return new Response(null, { status: 404, headers: PRIVATE_HEADERS });
  return fetchFlashImage(`/swipe/highlights/${id}/cover`, { requireWebp: true });
}

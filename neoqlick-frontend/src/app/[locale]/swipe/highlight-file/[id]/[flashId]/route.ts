import { fetchFlashImage } from '@/lib/api/swipe-social';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const PRIVATE_HEADERS = {
  'Cache-Control': 'no-store, private',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'X-Robots-Tag': 'noindex',
};

/**
 * Serves one Flash of a Destacado (`GET /swipe/highlights/:id/items/:flashId/file`). There is no
 * token and nothing is spent or listed: the API checks the audience, the blocks, the standing and
 * the Flash's status on every call and answers 404 otherwise. Never cached, never indexed.
 */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string; flashId: string }> },
) {
  const { id, flashId } = await params;
  if (!UUID.test(id) || !UUID.test(flashId)) {
    return new Response(null, { status: 404, headers: PRIVATE_HEADERS });
  }
  return fetchFlashImage(`/swipe/highlights/${id}/items/${flashId}/file`, { requireWebp: true });
}

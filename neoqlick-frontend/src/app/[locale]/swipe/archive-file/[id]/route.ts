import { fetchFlashImage } from '@/lib/api/swipe-social';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const PRIVATE_HEADERS = {
  'Cache-Control': 'no-store, private',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'X-Robots-Tag': 'noindex',
};

/**
 * Serves the author's own archived Flash (`GET /swipe/archive/:id/file`): the thumbnail of the
 * Archive screen and the picture of its viewer. The API answers 404 for anyone else's. Never cached,
 * never indexed; whatever the API answers other than a webp image goes out as that status, no body.
 */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!UUID.test(id)) return new Response(null, { status: 404, headers: PRIVATE_HEADERS });
  return fetchFlashImage(`/swipe/archive/${id}/file`, { requireWebp: true });
}

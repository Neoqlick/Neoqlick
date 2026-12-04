import { fetchFlashImage } from '@/lib/api/swipe-social';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const PRIVATE_HEADERS = {
  'Cache-Control': 'no-store, private',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'X-Robots-Tag': 'noindex',
};

/**
 * Serves the author's own live Flash image (`GET /swipe/flashes/:id/file`). The API writes nothing
 * for it: no view, no list entry, no ONCE spending. Never cached, never indexed; whatever the API
 * answers other than a webp image (401, 403, 404, 409) goes out as that status with no body.
 */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!UUID.test(id)) {
    return new Response(null, { status: 404, headers: PRIVATE_HEADERS });
  }
  return fetchFlashImage(`/swipe/flashes/${id}/file`, { requireWebp: true });
}

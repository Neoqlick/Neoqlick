import { fetchRecordingVideo } from '@/lib/api/swipe-recordings';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const dynamic = 'force-dynamic';

/**
 * The host's own recording (`GET /swipe/live-recordings/:id/video`), for the player and for the
 * download (`?download=1`). The API decides who may open it (only the host: 404 for anyone else);
 * `Range` and `If-Range` go along so that a player can seek, and the answer comes back as it is.
 * There is no address that works without the session. Never cached, never indexed.
 */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!UUID.test(id)) {
    return new Response(null, { status: 404, headers: { 'Cache-Control': 'no-store, private' } });
  }
  const download = new URL(request.url).searchParams.get('download') === '1';
  return fetchRecordingVideo(`/swipe/live-recordings/${id}/video`, request, download);
}

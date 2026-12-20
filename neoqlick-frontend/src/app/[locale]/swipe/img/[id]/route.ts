import { fetchSwipeImage } from '@/lib/api/swipe';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * A Swipe photo for the signed-in person. The API decides who may see it; the browser never calls
 * the API (BFF). The verification photo has its own route (`img/verification`), never cached.
 */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!UUID.test(id)) return new Response(null, { status: 404 });
  return fetchSwipeImage(`/swipe/photos/${id}/file`);
}

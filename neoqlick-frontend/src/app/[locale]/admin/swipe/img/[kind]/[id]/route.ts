import { fetchVerificationPhoto } from '@/lib/api/adult-photo';
import { fetchSwipeImage } from '@/lib/api/swipe';
import { fetchFlashImage } from '@/lib/api/swipe-social';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const dynamic = 'force-dynamic';

/**
 * Images for Swipe's moderation (admins only, API-side):
 * - `photo`: standard Swipe image proxy; `verification`: the strict one, `no-store` (the API logs the opening)
 * - `flash` / `held`: strict no-store + no-referrer proxy (`fetchFlashImage`); the API logs the
 *   moderator opening fail-closed before reading the bytes.
 */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ kind: string; id: string }> },
) {
  const { kind, id } = await params;
  if (!UUID.test(id)) return new Response(null, { status: 404 });
  if (kind === 'photo') return fetchSwipeImage(`/swipe/photos/${id}/file`);
  if (kind === 'verification') {
    return fetchVerificationPhoto(`/admin/adult/verifications/${id}/file`);
  }
  if (kind === 'flash') return fetchFlashImage(`/admin/swipe/flashes/${id}/file`);
  if (kind === 'held') return fetchFlashImage(`/admin/swipe/held-cases/${id}/file`);
  return new Response(null, { status: 404 });
}

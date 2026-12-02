import { fetchFlashImage } from '@/lib/api/swipe-social';

/** Base64url 32-byte view token (43 chars); allow 32–128 URL-safe chars. */
const TOKEN = /^[A-Za-z0-9_-]{32,128}$/;

const PRIVATE_HEADERS = {
  'Cache-Control': 'no-store, private',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'X-Robots-Tag': 'noindex',
};

/**
 * Serves one opened Flash image by its single-use token (architecture 10.8).
 * Never caches, never leaks referrer, never indexed, and answers 404 without a valid token.
 */
export async function GET(_request: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  if (!TOKEN.test(token)) {
    return new Response(null, { status: 404, headers: PRIVATE_HEADERS });
  }
  return fetchFlashImage(`/swipe/flash-files/${encodeURIComponent(token)}`);
}

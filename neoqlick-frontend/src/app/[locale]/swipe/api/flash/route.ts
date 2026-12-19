import { cookies } from 'next/headers';
import { ACCESS_COOKIE } from '@/lib/auth/constants';
import { clientHeaders } from '@/lib/auth/refresh';
import { env } from '@/lib/env';
import { handleFlashUpload } from '@/lib/flash-composer/upload-route';

export const dynamic = 'force-dynamic';

/**
 * A Flash's upload from the composer: the browser posts here by this folder's own address
 * (`/{locale}/swipe/api/flash`, on every host) and this route calls the API with the session's token.
 * `src/proxy.ts` leaves the path out of its matcher (as for Cruising's media upload), so the body is
 * never buffered before the route answers; the route checks the session itself: no cookie is a 401,
 * and an access token the API no longer accepts comes back as its 401 (the composer refreshes the
 * session through a page call and sends once more). No CORS and no OPTIONS: only a page of this
 * site may call it.
 */
export async function POST(request: Request) {
  const token = (await cookies()).get(ACCESS_COOKIE)?.value;
  return handleFlashUpload(request, {
    token,
    apiUrl: env.API_URL,
    forwarded: clientHeaders(request.headers),
  });
}

import 'server-only';
import { fetchFlashImage } from './swipe-social';

/**
 * A verification photo for the browser: the member's own while it waits (or during the team's
 * 7-day view), or the team's opening of one, which the API logs before it reads a byte. Always
 * `private, no-store` and never read through Next's fetch cache (the strict proxy fetches with
 * `cache: 'no-store'`); the route handlers that call it are `force-dynamic`.
 */
export function fetchVerificationPhoto(path: string): Promise<Response> {
  return fetchFlashImage(path);
}

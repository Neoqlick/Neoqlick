import 'server-only';
import { redirect } from 'next/navigation';
import { isApiError } from '@/lib/api/errors';

/** What an admin page got from one API call: the data, or a plain "it failed". */
export type Loaded<T> = { ok: true; data: T } | { ok: false };

/**
 * Awaits one API call of an admin page. A 401 (the session ended) goes to the sign-in page; any
 * other failure comes back as `{ ok: false }` so the page shows an error panel with a retry,
 * never an empty list that reads as "nothing to review".
 */
export async function loadAdmin<T>(locale: string, call: Promise<T>): Promise<Loaded<T>> {
  try {
    return { ok: true, data: await call };
  } catch (error) {
    if (isApiError(error) && error.status === 401) redirect(`/${locale}/login`);
    console.error('Admin: an API call failed', isApiError(error) ? error.status : 'unreachable');
    return { ok: false };
  }
}

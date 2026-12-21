import 'server-only';
import { redirect, unstable_rethrow } from 'next/navigation';
import { getInbox } from '@/lib/api/inbox';
import { isApiError } from '@/lib/api/errors';
import type { InboxFilter, InboxPage } from '@/lib/inbox';

/**
 * One page of the person's conversations, or null when the API refused it (a cursor it rejects, the
 * API down): the caller shows an error with a way back, never an empty list. A lost session goes to
 * sign in and comes back to `next`. A redirect or a render signal is not ours to swallow, and
 * neither is anything that is not an ApiError (a bug must show).
 */
export async function loadInbox(
  filter: InboxFilter,
  locale: string,
  next: string,
): Promise<InboxPage | null> {
  try {
    return await getInbox(filter);
  } catch (error) {
    unstable_rethrow(error);
    if (!isApiError(error)) throw error;
    if (error.status === 401) redirect(`/${locale}/login?next=${encodeURIComponent(next)}`);
    return null;
  }
}

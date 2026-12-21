import 'server-only';
import { inboxApiQuery, type InboxFilter, type InboxPage } from '@/lib/inbox';
import { apiFetch } from './client';

/**
 * The person's conversations across the apps (`GET /inbox`), read-only, never cached: the API
 * answers `private, no-store` and this call is `no-store` too. The browser never calls it. `limit` is
 * the caller's own (the bar's count), never one from an address; without it, the API's default.
 * `signal` cuts the wait short.
 */
export function getInbox(
  filter: InboxFilter,
  { limit, signal }: { limit?: number; signal?: AbortSignal } = {},
) {
  return apiFetch<InboxPage>('/inbox', {
    query: { ...inboxApiQuery(filter), limit },
    auth: 'required',
    cache: 'no-store',
    signal,
  });
}

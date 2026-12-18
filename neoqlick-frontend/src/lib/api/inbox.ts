import 'server-only';
import { inboxApiQuery, type InboxFilter, type InboxPage } from '@/lib/inbox';
import { apiFetch } from './client';

/**
 * The person's conversations across the apps (`GET /inbox`), read-only, never cached: the API
 * answers `private, no-store` and this call is `no-store` too. The browser never calls it.
 */
export function getInbox(filter: InboxFilter) {
  return apiFetch<InboxPage>('/inbox', {
    query: inboxApiQuery(filter),
    auth: 'required',
    cache: 'no-store',
  });
}

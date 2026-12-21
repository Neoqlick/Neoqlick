import 'server-only';
import { cache } from 'react';
import { getInbox } from '@/lib/api/inbox';
import { isShellHost } from '@/lib/hosts';
import { requestHost } from '@/lib/request-host';
import { CHATS_COUNT_MAX, chatsUnread } from '@/lib/shell-bar';
import { webappUrl } from '@/lib/webapp-seo';
import type { Webapp } from '@/lib/webapps';

/** Whether this request came to the app host (app.neoqlick.com). */
export async function onShellHost(): Promise<boolean> {
  return isShellHost(await requestHost());
}

/**
 * A page of an app as a link of this request's page: on the app host its address there (for a plain
 * `<a>`: a page load of its own), elsewhere absolute on the app's own host. `path` is the page's
 * address on its own host (`/matches/<id>`). Links meant to be shared use `webappUrl`.
 */
export async function appPageUrl(app: Webapp, locale: string, path = ''): Promise<string> {
  return (await onShellHost()) ? `/${locale}/${app}${path}` : webappUrl(app, locale, path);
}

/** How many conversations have something unread (`chatsUnread`), read once per request. */
export const chatsUnreadOnce = cache(async (): Promise<number> =>
  chatsUnread(await getInbox({ app: null, unread: true, cursor: null }, CHATS_COUNT_MAX)),
);

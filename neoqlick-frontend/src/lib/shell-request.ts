import 'server-only';
import type { Metadata } from 'next';
import { cache } from 'react';
import { getInbox } from '@/lib/api/inbox';
import { BRAND } from '@/lib/brand';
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

/**
 * How the home screen names what is installed from this page: Neoqlick from the app host, whatever
 * app the page is of, and the app's own name from its host.
 */
export async function installName(
  app: string,
): Promise<Pick<Metadata, 'applicationName' | 'appleWebApp'>> {
  const shell = await onShellHost();
  return {
    ...(shell ? { applicationName: BRAND.name } : {}),
    appleWebApp: { capable: true, title: shell ? BRAND.name : app, statusBarStyle: 'default' },
  };
}

/** The longest a page of the app host waits for the count of the bar, and its poll. */
const PAGE_WAIT_MS = 1_000;
const POLL_WAIT_MS = 5_000;

/** How many conversations have something unread (`chatsUnread`), or a failure after `wait` ms. */
const chatsUnreadWithin = async (wait: number): Promise<number> =>
  chatsUnread(
    await getInbox(
      { app: null, unread: true, cursor: null },
      { limit: CHATS_COUNT_MAX, signal: AbortSignal.timeout(wait) },
    ),
  );

/** The count for a page's header, read once per request: a slow list must not hold up the page. */
export const chatsUnreadOnce = cache(() => chatsUnreadWithin(PAGE_WAIT_MS));

/** The count for the minute's poll, which holds up no page: a list that takes longer still counts. */
export const chatsUnreadPoll = () => chatsUnreadWithin(POLL_WAIT_MS);

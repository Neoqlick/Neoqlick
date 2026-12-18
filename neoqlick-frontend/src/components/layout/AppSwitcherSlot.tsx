import { AppSwitcher } from '@/components/layout/AppSwitcher';
import { appsOnce, unreadOnce } from '@/lib/api/switcher';
import type { AuthUser } from '@/lib/api/types';
import {
  accountNotificationsEndpoint,
  countsByApp,
  notificationsEndpoint,
} from '@/lib/notifications';
import { portalUrl } from '@/lib/portal-links';
import { onAccountHost, requestWebapp } from '@/lib/webapp-request';
import { webappHomeUrl } from '@/lib/webapp-seo';
import { splitApps, WEBAPPS, type Webapp } from '@/lib/webapps';

/**
 * The server part of the app switcher, for a header (`panel`) or the drawer (`list`). Without a
 * session (`user` null: the portal, a visitor) it reads nothing and is the plain list of the
 * three apps. For a signed-in person it reads `GET /auth/apps` and `GET /notifications/unread` in
 * parallel (once per request, whoever asks first), so the first paint has the split and the
 * counts; either failing leaves the plain list or the list without counts, never an error. It
 * never takes a person from the request but the session, and nothing of this is sent to a
 * page's other readers. The panel asks the route handler again only where the person may use it
 * (an app they have entered, or the account host).
 */
export async function AppSwitcherSlot({
  variant,
  current,
  locale,
  user,
  fromWide,
  align,
}: {
  variant: 'panel' | 'list';
  current: Webapp | null;
  locale: string;
  user: AuthUser | null;
  fromWide?: boolean;
  align?: 'start' | 'end';
}) {
  const [apps, unread] = user ? await Promise.allSettled([appsOnce(), unreadOnce()]) : [null, null];
  const split = apps?.status === 'fulfilled' ? splitApps(apps.value.items) : null;
  const counts =
    split && unread?.status === 'fulfilled' ? countsByApp({ apps: unread.value.apps }) : null;

  let endpoint: string | null = null;
  if (split) {
    if (current === null) {
      endpoint = accountNotificationsEndpoint(locale, await onAccountHost());
    } else if (split.entered.includes(current)) {
      endpoint = notificationsEndpoint(current, locale, (await requestWebapp()) === current);
    }
  }

  const hrefs = Object.fromEntries(
    WEBAPPS.map((app) => [app, webappHomeUrl(app, locale)]),
  ) as Record<Webapp, string>;

  return (
    <AppSwitcher
      variant={variant}
      current={current}
      split={split}
      counts={counts}
      hrefs={hrefs}
      portalHref={portalUrl(locale)}
      endpoint={endpoint}
      fromWide={fromWide}
      align={align}
    />
  );
}

import { getUnreadCounts } from '@/lib/api/notifications';
import { apiApp, notificationsEndpoint } from '@/lib/notifications';
import type { Webapp } from '@/lib/webapps';
import { NotificationBell } from './NotificationBell';

/**
 * The bell of an app's header for someone who has entered the app: the first count is read on
 * the server (a failure shows no count, never an error), then the bell asks the app's own route
 * handler every minute. `onHost` says whether the request came on the app's own host.
 */
export async function BellSlot({
  app,
  locale,
  onHost,
}: {
  app: Webapp;
  locale: string;
  onHost: boolean;
}) {
  const initial = await getUnreadCounts()
    .then((counts) => counts.apps[apiApp(app)])
    .catch(() => 0);
  return (
    <NotificationBell
      app={app}
      initial={initial}
      endpoint={notificationsEndpoint(app, locale, onHost)}
    />
  );
}

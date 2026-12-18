import 'server-only';
import { NextResponse } from 'next/server';
import { accountApps } from '@/lib/api/auth';
import { isApiError } from '@/lib/api/errors';
import { getUnreadCounts } from '@/lib/api/notifications';
import { apiApp } from '@/lib/notifications';
import type { Webapp } from '@/lib/webapps';

const PRIVATE = { 'Cache-Control': 'private, no-store' };

/** The refusals the bell passes through: not signed in, not an app of the person's, slowed down. */
const PASSED = [401, 403, 429];

/**
 * The bell's route handler of one app (a BFF over `GET /notifications/unread` and `GET
 * /auth/apps`: the browser never calls the API). The app is the one of the route's own folder
 * (`app/[locale]/<app>/api/notifications/route.ts`, hence the request's host), never a parameter
 * of the browser: the request's query is not read at all. It answers `{ app: n, total, apps }`
 * and, with no app (the account host), `{ total, apps }`, always `private, no-store`.
 */
export function notificationsRoute(app: Webapp | null) {
  return async function GET(): Promise<NextResponse> {
    try {
      const [counts, entered] = await Promise.all([
        getUnreadCounts(),
        app ? accountApps() : Promise.resolve(null),
      ]);
      if (app && !entered?.items.some((item) => item.app === app)) {
        return NextResponse.json({ error: 'not-entered' }, { status: 403, headers: PRIVATE });
      }
      const body = app
        ? { app: counts.apps[apiApp(app)], total: counts.total, apps: counts.apps }
        : { total: counts.total, apps: counts.apps };
      return NextResponse.json(body, { headers: PRIVATE });
    } catch (error) {
      const status = isApiError(error) && PASSED.includes(error.status) ? error.status : 502;
      return NextResponse.json({ error: 'unavailable' }, { status, headers: PRIVATE });
    }
  };
}

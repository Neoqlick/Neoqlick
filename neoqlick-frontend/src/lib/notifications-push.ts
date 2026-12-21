import 'server-only';
import { checkPushDevice, subscribePush, unsubscribePush } from '@/lib/api/notifications';
import { webApp, type ApiApp } from '@/lib/notifications';
import { pushEndpointSchema, pushInputSchema } from '@/lib/notifications-input';
import { isShellHost } from '@/lib/hosts';
import { requestHost } from '@/lib/request-host';
import { requestWebapp } from '@/lib/webapp-request';

/**
 * A request that came to another app's host is refused: the action's app must be the host's own
 * (the portal and the dev address, which belong to no app, are let through). So is one that came to
 * the app host: its device is one for the three apps, which the API cannot store yet, and a row that
 * says it is one app's would send people to addresses this host does not have.
 */
async function onOwnHost(app: ApiApp): Promise<boolean> {
  if (isShellHost(await requestHost())) return false;
  const host = await requestWebapp();
  return host === null || host === webApp(app);
}

/**
 * What the three apps' Server Actions do to subscribe and unsubscribe a browser. Each action
 * passes its own app, the one of the route folder it lives in: the app is never a value the
 * browser sends, so a page of Cruising's host cannot subscribe a device for Swipe.
 */

/**
 * Stores this browser's device for `app` (`PUT /notifications/push/:app`). Everything the browser
 * sent is parsed first; what is not a subscription is refused without calling the API.
 * `enableKinds` is the screen's own offer (never the browser's).
 */
export async function subscribeDevice(
  app: ApiApp,
  input: unknown,
  enableKinds?: string[],
): Promise<{ ok: boolean }> {
  const parsed = pushInputSchema.safeParse(input);
  if (!parsed.success || !(await onOwnHost(app))) return { ok: false };
  try {
    await subscribePush(app, {
      endpoint: parsed.data.endpoint,
      keys: parsed.data.keys,
      locale: parsed.data.locale,
      ...(parsed.data.timeZone ? { timeZone: parsed.data.timeZone } : {}),
      ...(enableKinds ? { enableKinds } : {}),
    });
    return { ok: true };
  } catch {
    return { ok: false };
  }
}

/** Forgets this browser's device (`DELETE /notifications/push`), best effort. */
export async function unsubscribeDevice(endpoint: unknown): Promise<{ ok: boolean }> {
  if (typeof endpoint !== 'string' || endpoint.length === 0 || endpoint.length > 2_000) {
    return { ok: false };
  }
  try {
    await unsubscribePush(endpoint);
    return { ok: true };
  } catch {
    return { ok: false };
  }
}

/**
 * Whether this exact browser endpoint is stored for the account and `app`. Only the answer goes
 * back to the browser (`null` when the check failed, e.g. 429); an endpoint that is not a plain https url is never sent on.
 */
export async function deviceStored(
  app: ApiApp,
  endpoint: unknown,
): Promise<{ stored: boolean | null }> {
  const parsed = pushEndpointSchema.safeParse(endpoint);
  if (!parsed.success) return { stored: false };
  try {
    return { stored: await checkPushDevice(app, parsed.data) };
  } catch {
    // Throttled or down: not known, which is not "not stored".
    return { stored: null };
  }
}

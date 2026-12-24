import 'server-only';
import {
  checkPushDevice,
  patchNotificationPreferences,
  releasePushDevice,
  subscribePush,
  unsubscribePush,
} from '@/lib/api/notifications';
import { webApp, type ApiApp } from '@/lib/notifications';
import { pushEndpointSchema, pushInputSchema } from '@/lib/notifications-input';
import { isShellHost } from '@/lib/hosts';
import { requestHost } from '@/lib/request-host';
import { requestWebapp } from '@/lib/webapp-request';

/** Whether the request came to the app host, whose one device is for the three apps. */
async function fromAppHost(): Promise<boolean> {
  return isShellHost(await requestHost());
}

/**
 * A request that came to another app's host is refused: the action's app must be the host's own
 * (the app host serves the three; the portal and the dev address, which belong to no app, are let
 * through).
 */
async function onOwnHost(app: ApiApp): Promise<boolean> {
  if (await fromAppHost()) return true;
  const host = await requestWebapp();
  return host === null || host === webApp(app);
}

/**
 * What the three apps' Server Actions do to subscribe and unsubscribe a browser. Each action
 * passes its own app, the one of the route folder it lives in, and whether the device is the app
 * host's is read from the request's host: neither is ever a value the browser sends, so a page of Cruising's host cannot subscribe a device for Swipe.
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
      ...((await fromAppHost()) ? { appHost: true } : {}),
    });
    return { ok: true };
  } catch {
    return { ok: false };
  }
}

/**
 * Turns `app`'s push off (`PATCH /notifications/preferences`): what its switch does on the app host,
 * where taking the browser's device away would silence the other apps too.
 */
export async function turnOffApp(app: ApiApp): Promise<{ ok: boolean }> {
  try {
    await patchNotificationPreferences({ apps: { [app]: { pushOn: false } } });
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
 * On the app host, lets go of a subscription the last account left in this browser. `released` is
 * null when it could not be told (another host, no session, throttled, an API that does not know
 * the route): the browser then keeps what it has.
 */
export async function releaseSharedDevice(
  endpoint: unknown,
): Promise<{ released: boolean | null }> {
  const parsed = pushEndpointSchema.safeParse(endpoint);
  if (!parsed.success || !(await fromAppHost())) return { released: null };
  try {
    return { released: await releasePushDevice(parsed.data) };
  } catch {
    return { released: null };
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
    return { stored: await checkPushDevice(app, parsed.data, await fromAppHost()) };
  } catch {
    // Throttled or down: not known, which is not "not stored".
    return { stored: null };
  }
}

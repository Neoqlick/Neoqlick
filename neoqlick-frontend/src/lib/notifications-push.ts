import 'server-only';
import { subscribePush, unsubscribePush } from '@/lib/api/notifications';
import type { ApiApp } from '@/lib/notifications';
import { pushInputSchema } from '@/lib/notifications-input';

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
  if (!parsed.success) return { ok: false };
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

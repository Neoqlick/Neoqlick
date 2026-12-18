'use server';

import type { PushInput } from '@/lib/notifications-input';
import { subscribeDevice, unsubscribeDevice } from '@/lib/notifications-push';

/**
 * Swipe's push actions. The app a device is stored for is this file's own, the one of the route
 * folder it lives in: nothing the browser sends can name another one.
 */

/** Stores this browser's device for Swipe (`PUT /notifications/push/SWIPE`). */
export async function swipePushSubscribeAction(input: PushInput): Promise<{ ok: boolean }> {
  return subscribeDevice('SWIPE', input);
}

/** Forgets this browser's device (`DELETE /notifications/push`). */
export async function swipePushUnsubscribeAction(endpoint: string): Promise<{ ok: boolean }> {
  return unsubscribeDevice(endpoint);
}

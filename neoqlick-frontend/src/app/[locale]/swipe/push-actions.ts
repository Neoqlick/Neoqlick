'use server';

import type { PushInput } from '@/lib/notifications-input';
import {
  deviceStored,
  subscribeDevice,
  turnOffApp,
  unsubscribeDevice,
} from '@/lib/notifications-push';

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

/** Turns Swipe off on the app host, whose device the other apps go on using. */
export async function swipePushOffAction(): Promise<{ ok: boolean }> {
  return turnOffApp('SWIPE');
}

/** Whether this browser's endpoint is a device of Swipe's for this account (only that is said). */
export async function swipePushStatusAction(endpoint: string): Promise<{ stored: boolean | null }> {
  return deviceStored('SWIPE', endpoint);
}

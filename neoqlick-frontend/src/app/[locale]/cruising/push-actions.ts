'use server';

import type { PushInput } from '@/lib/notifications-input';
import {
  deviceStored,
  subscribeDevice,
  turnOffApp,
  unsubscribeDevice,
} from '@/lib/notifications-push';

/**
 * Cruising's push actions. The app a device is stored for is this file's own, the one of the route
 * folder it lives in: nothing the browser sends can name another one.
 */

/** Stores this browser's device for Cruising (`PUT /notifications/push/CRUISING`). */
export async function cruisingPushSubscribeAction(input: PushInput): Promise<{ ok: boolean }> {
  return subscribeDevice('CRUISING', input);
}

/** Forgets this browser's device (`DELETE /notifications/push`). */
export async function cruisingPushUnsubscribeAction(endpoint: string): Promise<{ ok: boolean }> {
  return unsubscribeDevice(endpoint);
}

/** Turns Cruising off on the app host, whose device the other apps go on using. */
export async function cruisingPushOffAction(): Promise<{ ok: boolean }> {
  return turnOffApp('CRUISING');
}

/** Whether this browser's endpoint is a device of Cruising's for this account (only that is said). */
export async function cruisingPushStatusAction(
  endpoint: string,
): Promise<{ stored: boolean | null }> {
  return deviceStored('CRUISING', endpoint);
}

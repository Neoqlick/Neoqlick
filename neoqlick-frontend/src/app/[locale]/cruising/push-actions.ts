'use server';

import type { PushInput } from '@/lib/notifications-input';
import { subscribeDevice, unsubscribeDevice } from '@/lib/notifications-push';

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

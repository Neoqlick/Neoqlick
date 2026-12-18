'use server';

import type { PushInput } from '@/lib/notifications-input';
import { subscribeDevice, unsubscribeDevice } from '@/lib/notifications-push';

/**
 * Videochat's push actions. The app a device is stored for is this file's own, the one of the route
 * folder it lives in: nothing the browser sends can name another one.
 */

/** Stores this browser's device for Videochat (`PUT /notifications/push/VIDEOCHAT`).
 * The screen's button says "Tell me when someone is there", so it also turns that kind on. */
export async function pushSubscribeAction(input: PushInput): Promise<{ ok: boolean }> {
  return subscribeDevice('VIDEOCHAT', input, ['WAITING']);
}

/** Forgets this browser's device (`DELETE /notifications/push`). */
export async function pushUnsubscribeAction(endpoint: string): Promise<{ ok: boolean }> {
  return unsubscribeDevice(endpoint);
}

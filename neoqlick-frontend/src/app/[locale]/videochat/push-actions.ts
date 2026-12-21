'use server';

import type { PushInput } from '@/lib/notifications-input';
import {
  deviceStored,
  subscribeDevice,
  turnOffApp,
  unsubscribeDevice,
} from '@/lib/notifications-push';

/**
 * Videochat's push actions. The app a device is stored for is this file's own, the one of the route
 * folder it lives in: nothing the browser sends can name another one.
 */

/** Stores this browser's device for Videochat (`PUT /notifications/push/VIDEOCHAT`).
 * The screen's button says "Tell me when someone is there": the first enable (the app's push was
 * off) also turns that kind on; "Turn on for this device" only adds the device. */
export async function pushSubscribeAction(
  input: PushInput,
  firstEnable?: boolean,
): Promise<{ ok: boolean }> {
  return subscribeDevice('VIDEOCHAT', input, firstEnable === true ? ['WAITING'] : undefined);
}

/** Forgets this browser's device (`DELETE /notifications/push`). */
export async function pushUnsubscribeAction(endpoint: string): Promise<{ ok: boolean }> {
  return unsubscribeDevice(endpoint);
}

/** Turns Videochat off on the app host, whose device the other apps go on using. */
export async function pushOffAction(): Promise<{ ok: boolean }> {
  return turnOffApp('VIDEOCHAT');
}

/** Whether this browser's endpoint is a device of Videochat's for this account (only that is said). */
export async function pushStatusAction(endpoint: string): Promise<{ stored: boolean | null }> {
  return deviceStored('VIDEOCHAT', endpoint);
}

'use server';

import { releaseSharedDevice, unsubscribeDevice } from '@/lib/notifications-push';

/** Signing out on the app host forgets its one device, for the three apps. */
export async function shellPushForgetAction(endpoint: string): Promise<{ ok: boolean }> {
  return unsubscribeDevice(endpoint);
}

/** Whether this browser's subscription was another account's, which has just lost it. */
export async function shellPushReleaseAction(
  endpoint: string,
): Promise<{ released: boolean | null }> {
  return releaseSharedDevice(endpoint);
}

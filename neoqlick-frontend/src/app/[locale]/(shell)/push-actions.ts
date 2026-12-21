'use server';

import { unsubscribeDevice } from '@/lib/notifications-push';

/** Signing out on the app host forgets its one device, for the three apps. */
export async function shellPushForgetAction(endpoint: string): Promise<{ ok: boolean }> {
  return unsubscribeDevice(endpoint);
}

import 'server-only';
import type { ApiApp, NotificationList, UnreadCounts } from '@/lib/notifications';
import { apiFetch } from './client';

/**
 * The notification centre of the three apps (`/notifications`). Every call is for a signed-in
 * account, and none is cached: the API answers `private, no-store` and so does the website.
 */

export type NotificationKindPreference = {
  app: ApiApp;
  kind: string;
  centre: boolean;
  push: boolean;
  mandatory: boolean;
};

export type NotificationPreferences = {
  settings: {
    timeZone: string | null;
    quietEnabled: boolean;
    quietFrom: string;
    quietTo: string;
    dailyLimit: number;
  };
  apps: Record<ApiApp, { pushOn: boolean }>;
  kinds: NotificationKindPreference[];
};

export type PreferencesPatch = {
  settings?: {
    timeZone?: string;
    quietEnabled?: boolean;
    quietFrom?: string;
    quietTo?: string;
    dailyLimit?: number;
  };
  kinds?: { app: ApiApp; kind: string; centre?: boolean; push?: boolean }[];
  /** An app's push can only be turned off here: on is done by subscribing on the app's host. */
  apps?: Partial<Record<ApiApp, { pushOn: false }>>;
};

export type PushDevice = { id: string; originApp: ApiApp; createdAt: string };

export type PushSubscribeBody = {
  endpoint: string;
  keys: { p256dh: string; auth: string };
  locale: string;
  timeZone?: string;
  enableKinds?: string[];
};

/** `GET /notifications`: newest first, by cursor (the head of the list moves while it is read). */
export function listNotifications(query: {
  app?: ApiApp;
  unread?: boolean;
  cursor?: string | null;
  limit?: number;
}): Promise<NotificationList> {
  return apiFetch('/notifications', {
    query: {
      app: query.app,
      unread: query.unread === undefined ? undefined : String(query.unread),
      cursor: query.cursor,
      limit: query.limit,
    },
    auth: 'required',
    cache: 'no-store',
  });
}

/** `GET /notifications/unread`: the bell's and the switcher's counts. */
export function getUnreadCounts(): Promise<UnreadCounts> {
  return apiFetch('/notifications/unread', { auth: 'required', cache: 'no-store' });
}

export function markNotificationsRead(ids: string[]): Promise<void> {
  return apiFetch('/notifications/read', { method: 'POST', body: { ids }, auth: 'required' });
}

/** Every unread entry of one app, or of all of them without `app`. */
export function markAllNotificationsRead(app?: ApiApp): Promise<void> {
  return apiFetch('/notifications/read-all', {
    method: 'POST',
    body: app ? { app } : {},
    auth: 'required',
  });
}

export function getNotificationPreferences(): Promise<NotificationPreferences> {
  return apiFetch('/notifications/preferences', { auth: 'required', cache: 'no-store' });
}

export function patchNotificationPreferences(
  body: PreferencesPatch,
): Promise<NotificationPreferences> {
  return apiFetch('/notifications/preferences', { method: 'PATCH', body, auth: 'required' });
}

/** The server's public key and this account's devices (never their endpoints). */
export function getPushDevices(): Promise<{ publicKey: string | null; devices: PushDevice[] }> {
  return apiFetch('/notifications/push', { auth: 'required', cache: 'no-store' });
}

/**
 * This browser's device for `app`. `app` is filled by the Server Action from its own route
 * folder, never from anything the browser sends. `409` while push is off on the server or the
 * app's rules are old.
 */
export function subscribePush(app: ApiApp, body: PushSubscribeBody): Promise<void> {
  return apiFetch(`/notifications/push/${app}`, {
    method: 'PUT',
    body,
    auth: 'required',
    forwardClientIp: true,
  });
}

export function unsubscribePush(endpoint: string): Promise<void> {
  return apiFetch('/notifications/push', {
    method: 'DELETE',
    body: { endpoint },
    auth: 'required',
    forwardClientIp: true,
  });
}

export function removePushDevice(id: string): Promise<void> {
  return apiFetch(`/notifications/push/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    auth: 'required',
  });
}

/**
 * What an app's push switch needs to show: the server's public key, whether the app's push is on
 * for the account and whether the server holds a device of this app's origin (never an endpoint:
 * the list does not carry one). Null when either read fails or the server has no key.
 */
export async function getPushState(
  app: ApiApp,
): Promise<{ publicKey: string; pushOn: boolean; hasDevice: boolean } | null> {
  try {
    const [push, preferences] = await Promise.all([getPushDevices(), getNotificationPreferences()]);
    if (!push.publicKey) return null;
    return {
      publicKey: push.publicKey,
      pushOn: preferences.apps[app].pushOn,
      hasDevice: push.devices.some((device) => device.originApp === app),
    };
  } catch {
    return null;
  }
}

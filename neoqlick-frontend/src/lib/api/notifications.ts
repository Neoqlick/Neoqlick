import 'server-only';
import type { ApiApp, NotificationList, UnreadCounts } from '@/lib/notifications';
import { isShellHost } from '@/lib/hosts';
import { requestHost } from '@/lib/request-host';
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

export type PushDevice = {
  id: string;
  /** The app whose host made it; on the app host's device it says nothing of who receives. */
  originApp: ApiApp;
  /** The app host's: one device for the three apps. Absent while the API does not say it. */
  appHost?: boolean;
  createdAt: string;
};

export type PushSubscribeBody = {
  endpoint: string;
  keys: { p256dh: string; auth: string };
  locale: string;
  timeZone?: string;
  enableKinds?: string[];
  /** The device is the app host's, read from the request's host. */
  appHost?: true;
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

/** The server's public key and this account's devices (never their endpoints), each with its `appHost`. */
export function getPushDevices(): Promise<{ publicKey: string | null; devices: PushDevice[] }> {
  return apiFetch('/notifications/push', {
    query: { appHost: 'true' },
    auth: 'required',
    cache: 'no-store',
  });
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

/**
 * Whether this exact endpoint is stored for the caller's account and `app` (`POST
 * /notifications/push/:app/check`). `app` is filled by the Server Action from its own route folder.
 */
export async function checkPushDevice(
  app: ApiApp,
  endpoint: string,
  appHost = false,
): Promise<boolean> {
  const result = await apiFetch<{ stored: boolean }>(`/notifications/push/${app}/check`, {
    method: 'POST',
    body: { endpoint, ...(appHost ? { appHost } : {}) },
    auth: 'required',
    cache: 'no-store',
  });
  return result.stored === true;
}

export function unsubscribePush(endpoint: string): Promise<void> {
  return apiFetch('/notifications/push', {
    method: 'DELETE',
    body: { endpoint },
    auth: 'required',
    forwardClientIp: true,
  });
}

/**
 * Whether this browser's endpoint is not the caller's; another account's device with it is deleted
 * (`POST /notifications/push/release`).
 */
export async function releasePushDevice(endpoint: string): Promise<boolean> {
  const result = await apiFetch<{ released: boolean }>('/notifications/push/release', {
    method: 'POST',
    body: { endpoint },
    auth: 'required',
    cache: 'no-store',
  });
  return result.released === true;
}

export function removePushDevice(id: string): Promise<void> {
  return apiFetch(`/notifications/push/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    auth: 'required',
  });
}

/**
 * What an app's push switch needs to show: the server's public key and whether the app's push is
 * on for the account. Whether this browser's own device is stored is asked with its endpoint (the
 * list carries none). No key means no push (null). `pushOn` is null when the switch could not be
 * read (throttled, down): it is not "off", and the screen must not act on it.
 */
export async function getPushState(app: ApiApp): Promise<{
  publicKey: string;
  pushOn: boolean | null;
  /** The page is on the app host: the browser's device is one for the three apps. */
  shared: boolean;
  /** On the app host, the person's devices from the apps' own hosts. */
  older: PushDevice[];
} | null> {
  try {
    const push = await getPushDevices();
    if (!push.publicKey) return null;
    const pushOn = await getNotificationPreferences()
      .then((preferences) => preferences.apps[app].pushOn)
      .catch(() => null);
    const shared = isShellHost(await requestHost());
    const older = shared ? push.devices.filter((device) => device.appHost === false) : [];
    return { publicKey: push.publicKey, pushOn, shared, older };
  } catch {
    return null;
  }
}

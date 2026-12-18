/**
 * Cruising's winks and profile visits, and the views of its notifications page. Shapes mirror the
 * API's; the helpers are pure (server and browser). The centre itself is shared by the three apps
 * (`notifications.ts`).
 */

export type CruisingWink = { nickname: string; verified: boolean; at: string; mutual: boolean };
export type CruisingVisitor = { nickname: string; verified: boolean; at: string };

/** The views of `/notifications`: everything, the winks received and my visitors. */
export const NOTIFICATION_VIEWS = ['all', 'winks', 'visitors'] as const;
export type NotificationView = (typeof NOTIFICATION_VIEWS)[number];

export function notificationView(value: string | undefined): NotificationView {
  return (NOTIFICATION_VIEWS as readonly string[]).includes(value ?? '')
    ? (value as NotificationView)
    : 'all';
}

export const NOTIFICATIONS_HREF = '/cruising/notifications';

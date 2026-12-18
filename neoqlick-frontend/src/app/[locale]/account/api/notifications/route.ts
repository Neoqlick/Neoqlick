import { notificationsRoute } from '@/lib/notifications-route';

/** The unread counts of every app, for the account host (the app switcher). */
export const GET = notificationsRoute(null);

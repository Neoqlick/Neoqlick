import { effectiveChoice, kindSpec } from '../notifications/notification-catalogue.js';
import { devicesReceiving } from '../notifications/notification.rules.js';

/**
 * What Cruising reads to decide how to tell a member: whether its push is on and has a device
 * that receives it (its own host's or the app host's), and the member's choice per kind (`NotificationPreference`). Selected next to the
 * member, so a producer needs no query of its own.
 */
export const pushStateSelect = {
  _count: { select: { pushSubscriptions: { where: devicesReceiving('CRUISING') } } },
  notificationAppSettings: {
    where: { app: 'CRUISING', pushOn: true },
    select: { pushOn: true },
  },
  notificationPreferences: {
    where: { app: 'CRUISING' },
    select: { kind: true, centre: true, push: true },
  },
} as const;

export interface PushState {
  _count: { pushSubscriptions: number };
  notificationAppSettings: { pushOn: boolean }[];
  notificationPreferences: { kind: string; centre: boolean; push: boolean }[];
}

/** Cruising's push is on and the member has a device that receives it. */
export function hasCruisingPush(state: PushState): boolean {
  return state._count.pushSubscriptions > 0 && state.notificationAppSettings.length > 0;
}

/** Whether the member's push for a Cruising kind is on (their row, else the catalogue's default). */
export function cruisingKindPush(state: PushState, kind: string): boolean {
  const entry = kindSpec('CRUISING', kind);
  if (!entry) return false;
  return effectiveChoice(
    entry,
    state.notificationPreferences.find((row) => row.kind === kind),
  ).push;
}

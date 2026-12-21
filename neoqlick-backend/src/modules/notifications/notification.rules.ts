/**
 * The pure rules of the notification centre: how long an entry lives, how a folded one merges,
 * and the local-time rules (the day of the daily limit and quiet hours) that need the person's
 * time zone.
 */
import type { AdultApp } from '../../generated/prisma/enums.js';

export const DAY_MS = 24 * 60 * 60 * 1000;
/** An entry is kept this long, read or not. */
export const NOTIFICATION_KEEP_MS = 30 * DAY_MS;
/** A person keeps at most this many entries, all apps together (the oldest go first). */
export const MAX_NOTIFICATIONS = 200;
/** What `data` may weigh once serialised. */
export const MAX_DATA_BYTES = 1024;
/** A person has at most this many push devices (the oldest goes). */
export const MAX_PUSH_DEVICES = 10;

export const DAILY_LIMIT_DEFAULT = 50;
export const DAILY_LIMIT_MIN = 5;
export const DAILY_LIMIT_MAX = 100;

export type NotificationData = Record<string, string | number | boolean>;

/** When an entry created at `createdAt` is deleted. Set by the API, never by a caller. */
export function expiresAtFor(createdAt: Date): Date {
  return new Date(createdAt.getTime() + NOTIFICATION_KEEP_MS);
}

/** Whether `data` fits the 1 KB the centre allows. */
export function dataFits(data: unknown): boolean {
  return Buffer.byteLength(JSON.stringify(data ?? {}), 'utf8') <= MAX_DATA_BYTES;
}

/** The data an unread folded entry ends with: counted kinds add up, the rest is replaced. */
export function mergeData(
  counted: boolean,
  previous: unknown,
  next: NotificationData,
): NotificationData {
  if (!counted) return next;
  const before =
    previous && typeof previous === 'object' && 'count' in previous
      ? Number((previous as { count: unknown }).count) || 0
      : 0;
  return { ...next, count: before + (Number(next.count) || 1) };
}

/** How many entries go when a person may keep `max`. */
export function entriesOver(total: number, max = MAX_NOTIFICATIONS): number {
  return Math.max(0, total - max);
}

/** Whether `name` is an IANA time zone the platform's `Intl` knows (what a browser reports). */
export function isValidTimeZone(name: unknown): name is string {
  if (typeof name !== 'string' || name.length === 0 || name.length > 64) return false;
  if (!/^[A-Za-z0-9_+\-/]+$/.test(name)) return false;
  // An IANA name (Region/City) or UTC: never a bare offset such as `+01`.
  if (name !== 'UTC' && !name.includes('/')) return false;
  try {
    return new Intl.DateTimeFormat('en', { timeZone: name }).resolvedOptions().timeZone.length > 0;
  } catch {
    return false;
  }
}

/** The calendar day of `now` on the clock of `timeZone`, as `YYYY-MM-DD`. */
export function localDay(now: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

/** The minutes since midnight of `now` on the clock of `timeZone`. */
export function localMinutes(now: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now);
  const get = (type: string) => Number(parts.find((part) => part.type === type)?.value ?? 0);
  return get('hour') * 60 + get('minute');
}

/** `HH:MM` as minutes since midnight; null when it is not a clock time. */
export function clockMinutes(clock: string): number | null {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(clock);
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
}

export interface QuietSettings {
  /** Null: no zone was ever sent, so quiet hours never apply. */
  timeZone: string | null;
  quietEnabled: boolean;
  quietFrom: string;
  quietTo: string;
}

/**
 * Whether `now` is inside the person's quiet hours: the local interval from `quietFrom` to
 * `quietTo`, which may cross midnight. Off unless the person turned it on; an interval whose ends
 * are equal is empty.
 */
export function inQuietHours(now: Date, settings: QuietSettings): boolean {
  if (!settings.quietEnabled || !settings.timeZone) return false;
  const from = clockMinutes(settings.quietFrom);
  const to = clockMinutes(settings.quietTo);
  if (from === null || to === null || from === to) return false;
  const minutes = localMinutes(now, settings.timeZone);
  return from < to ? minutes >= from && minutes < to : minutes >= from || minutes < to;
}

/**
 * The devices an app's push goes to, as a filter: those of its own host and those of the app host,
 * whose one worker the three apps share. The app's switch is checked apart (`pushOn`).
 */
export function devicesReceiving(app: AdultApp) {
  return { OR: [{ originApp: app }, { appHost: true }] };
}

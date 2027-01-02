import { intlLocale } from './locales';

/** What the API takes: a guard against a typo, not a limit of use. */
export const SCHEDULE_MIN_AHEAD_MS = 5 * 60_000;
export const SCHEDULE_MAX_AHEAD_MS = 365 * 24 * 60 * 60_000;
/** The title is the Live's own: the same length. */
export { LIVE_TITLE_MAX as SCHEDULE_TITLE_MAX } from './swipe-live';
/** A card whose time has passed says "Starting soon" until the API takes it away. */
const MAX_TIMEOUT_MS = 2 ** 31 - 1;

const pad = (value: number) => String(value).padStart(2, '0');

/** The value of a date-and-time field, in the browser's own zone. */
export function localInputValue(date: Date): string {
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `T${pad(date.getHours())}:${pad(date.getMinutes())}`
  );
}

/**
 * The instant a date-and-time field means, in the browser's own zone, or null when it is empty or
 * not a time. A time that does not exist (clocks went forward) is the one the browser moves it
 * to; one that happens twice is its first. The page shows the result, so nobody saves a guess.
 */
export function instantOfInput(value: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** Why a time cannot be saved, if it cannot. */
export function timeProblem(date: Date | null, now = Date.now()): 'time' | 'range' | null {
  if (!date) return 'time';
  const ahead = date.getTime() - now;
  return ahead < SCHEDULE_MIN_AHEAD_MS || ahead > SCHEDULE_MAX_AHEAD_MS ? 'range' : null;
}

/**
 * The time as it will be stored, written in the person's own zone with its name, so an hour that
 * does not exist or that happens twice is seen before it is saved.
 */
export function formatStored(date: Date, locale: string): string {
  return new Intl.DateTimeFormat(intlLocale(locale), {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZoneName: 'short',
  }).format(date);
}

/** The time of a card, in the reader's own zone. */
export function formatCardTime(iso: string, locale: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat(intlLocale(locale), {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

/**
 * The next moment a card changes by itself (its time passes), in milliseconds from now, or null
 * when none will. Long waits are cut, so that a timer never overflows.
 */
export function nextChangeIn(times: string[], now: number): number | null {
  let soonest: number | null = null;
  for (const iso of times) {
    const at = new Date(iso).getTime();
    if (Number.isNaN(at) || at <= now) continue;
    if (soonest === null || at < soonest) soonest = at;
  }
  return soonest === null ? null : Math.min(soonest - now + 50, MAX_TIMEOUT_MS);
}

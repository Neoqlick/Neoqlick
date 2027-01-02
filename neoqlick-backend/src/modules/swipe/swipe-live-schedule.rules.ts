/**
 * Pure constants and rules of the scheduled Lives: the range of a time, the window in which a start
 * links a schedule, and the cursor of the lists. Nothing here limits how many a host schedules or how
 * many reminders a person asks for.
 */

/** A time must be at least this far ahead: a guard against a typo, not a limit of use. */
export const SCHEDULE_MIN_AHEAD_MS = 5 * 60 * 1000;
/** ... and at most this far (one year). */
export const SCHEDULE_MAX_AHEAD_MS = 365 * 24 * 60 * 60 * 1000;
/** A start links the host's nearest schedule within this long of now, before or after. */
export const SCHEDULE_LINK_WINDOW_MS = 60 * 60 * 1000;
/** A schedule nobody started is deleted this long after its time. */
export const SCHEDULE_OVERDUE_MS = 60 * 60 * 1000;

/** Cards in a page of the lists. */
export const SCHEDULE_PAGE = 20;
export const SCHEDULE_MINE_PAGE = 50;
/** Candidates read together to find the visible ones, and the most batches one request reads. */
export const SCHEDULE_BATCH = 40;
export const SCHEDULE_BATCH_MAX = 8;

/** Whether a time is inside the accepted range, from `now`. */
export function startsAtInRange(startsAt: Date, now: Date): boolean {
  const ahead = startsAt.getTime() - now.getTime();
  return ahead >= SCHEDULE_MIN_AHEAD_MS && ahead <= SCHEDULE_MAX_AHEAD_MS;
}

export interface ScheduleCursor {
  startsAt: Date;
  id: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The cursor as it travels: the values of the last card read, never a row. */
export function formatCursor(cursor: ScheduleCursor): string {
  return `${cursor.startsAt.toISOString()}_${cursor.id}`;
}

/** The cursor of a query string, or null when it is not one. */
export function parseCursor(value: string): ScheduleCursor | null {
  const at = value.indexOf('_');
  if (at < 0) return null;
  const time = value.slice(0, at);
  const id = value.slice(at + 1);
  if (!UUID.test(id)) return null;
  const startsAt = new Date(time);
  if (Number.isNaN(startsAt.getTime()) || startsAt.toISOString() !== time) return null;
  return { startsAt, id };
}

/**
 * Pure constants and helpers for Swipe Now (city-level availability, zero geolocation).
 */

export const NOW_INTENTIONS = ['CHAT', 'DRINK', 'WALK', 'DATE', 'FUN'] as const;
export type NowIntention = (typeof NOW_INTENTIONS)[number];

export const NOW_MINUTES = [60, 120] as const;
export type NowDuration = (typeof NOW_MINUTES)[number];

export const NOW_LINE_MAX = 80;
export const NOW_POLL_MS = 60_000;

/** Whole minutes remaining until `expiresAt`, clamped to at least 0. */
export function minutesLeft(expiresAt: string, nowMs = Date.now()): number {
  const diff = new Date(expiresAt).getTime() - nowMs;
  if (!Number.isFinite(diff) || diff <= 0) return 0;
  return Math.ceil(diff / 60_000);
}

/** Whether a match's Now safety banner window is still in the future. */
export function isSafetyActive(
  safetyUntil: string | null | undefined,
  nowMs = Date.now(),
): boolean {
  if (!safetyUntil) return false;
  const end = new Date(safetyUntil).getTime();
  return Number.isFinite(end) && end > nowMs;
}

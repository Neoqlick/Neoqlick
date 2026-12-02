/** Pure moderation rules for Flashes (architecture 6.2.1.1, 6.2.1.2, 6.2.1.8). */
import type {
  SwipeFlashHiddenCause,
  SwipeFlashStatus,
  SwipeReportReason,
} from '../../generated/prisma/client.js';

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/** Member reports that hide a LIVE Flash at once; a member's STOLEN report waits (6.2.1.1 rule 5). */
export const FLASH_HIDE_AT_ONCE: readonly SwipeReportReason[] = ['MINOR', 'NON_CONSENSUAL'];

/** Anonymous removal requests that hide a LIVE Flash at once (O3); OTHER queues only. */
export const FLASH_TAKEDOWN_HIDE: readonly SwipeReportReason[] = [
  'MINOR',
  'NON_CONSENSUAL',
  'STOLEN',
  'ILLEGAL',
];

/** Serious reasons whose removed file stays privately for 30 days and whose cases never auto-close (O8). */
export const FLASH_SERIOUS_REASONS: readonly SwipeReportReason[] = [
  'MINOR',
  'NON_CONSENSUAL',
  'ILLEGAL',
];

/** Reasons where "block the image" defaults to on (6.2.1.8). */
export const FLASH_DEFAULT_BLOCK_REASONS: readonly SwipeReportReason[] = [
  'MINOR',
  'NON_CONSENSUAL',
];

/** Decision targets for hidden Flashes (6.2.1.8): 4 h for MINOR/NON_CONSENSUAL, 24 h for others. */
export const FLASH_TARGET_SERIOUS_MS = 4 * HOUR_MS;
export const FLASH_TARGET_OTHER_MS = 24 * HOUR_MS;

/** Serious removals keep the file privately for 30 days after the decision (6.2.1.2). */
export const FLASH_REMOVAL_KEEP_MS = 30 * DAY_MS;

/** Non-serious undecided reports on a HELD Flash auto-expire 90 days after the Flash ended (6.2.1.2). */
export const FLASH_AUTO_EXPIRE_MS = 90 * DAY_MS;

export function isSeriousFlashReason(reason: SwipeReportReason): boolean {
  return FLASH_SERIOUS_REASONS.includes(reason);
}

export function isFlashRef(normalized: string): boolean {
  return normalized.length === 10 && normalized.startsWith('F');
}

/**
 * Whether a member report hides this Flash at once (6.2.1.8 abuse rule):
 * - Only LIVE Flashes still in time can be hidden.
 * - Only MINOR and NON_CONSENSUAL hide on member report.
 * - MINOR always hides.
 * - After a review (`restoredAt` or any dismissed report on this Flash), NON_CONSENSUAL re-hides
 *   only when the reporter has not already had a report on this Flash dismissed AND this reason was
 *   not already dismissed on this Flash.
 */
export function shouldHideFlashOnReport(
  flash: { status: SwipeFlashStatus; expiresAt: Date; restoredAt: Date | null },
  reason: SwipeReportReason,
  history: {
    anyDismissed: boolean;
    reporterHadDismissed: boolean;
    reasonWasDismissed: boolean;
  },
  now: Date,
): boolean {
  if (flash.status !== 'LIVE' || flash.expiresAt <= now) return false;
  if (!FLASH_HIDE_AT_ONCE.includes(reason)) return false;
  if (reason === 'MINOR') return true;
  const reviewed = flash.restoredAt !== null || history.anyDismissed;
  if (!reviewed) return true;
  return !history.reporterHadDismissed && !history.reasonWasDismissed;
}

/**
 * Whether an anonymous takedown hides this Flash at once (O3 and 6.2.1.8):
 * - Only LIVE Flashes still in time can be hidden.
 * - Only MINOR, NON_CONSENSUAL, STOLEN or ILLEGAL hide (OTHER queues only).
 * - After a team review (`reviewedAt` or `restoredAt`), only MINOR can re-hide.
 */
export function shouldHideFlashOnTakedown(
  flash: {
    status: SwipeFlashStatus;
    expiresAt: Date;
    reviewedAt: Date | null;
    restoredAt: Date | null;
  },
  reason: SwipeReportReason,
  now: Date,
): boolean {
  if (flash.status !== 'LIVE' || flash.expiresAt <= now) return false;
  if (!FLASH_TAKEDOWN_HIDE.includes(reason)) return false;
  if (reason === 'MINOR') return true;
  return flash.reviewedAt === null && flash.restoredAt === null;
}

/**
 * Auto-restore when a report is dismissed or a takedown is closed (6.2.1.2): only when hidden by
 * REPORT or TAKEDOWN (never TEAM or SUSPENSION), still in time, owner not suspended, and no other
 * hiding case or group case remains open.
 */
export function canAutoRestoreFlash(
  flash: {
    status: SwipeFlashStatus;
    hiddenCause: SwipeFlashHiddenCause | null;
    expiresAt: Date;
  },
  remainingHidingCase: boolean,
  ownerSuspended: boolean,
  now: Date,
): boolean {
  if (flash.status !== 'HIDDEN') return false;
  if (flash.hiddenCause !== 'REPORT' && flash.hiddenCause !== 'TAKEDOWN') return false;
  if (flash.expiresAt <= now || ownerSuspended || remainingHidingCase) return false;
  return true;
}

/**
 * Team restore guard (6.2.1.2): only HIDDEN, not expired, no open report or takedown, owner not
 * suspended.
 */
export function teamRestoreProblem(
  flash: { status: SwipeFlashStatus; expiresAt: Date },
  hasOpenCase: boolean,
  ownerSuspended: boolean,
  now: Date,
): string | null {
  if (flash.status !== 'HIDDEN') return 'Only hidden Flashes can be restored';
  if (flash.expiresAt <= now) return 'This Flash has already expired';
  if (hasOpenCase) return 'Decide the open reports and removal requests about it first';
  if (ownerSuspended) return 'Cannot restore a Flash while its owner is suspended';
  return null;
}

/** Target time for a hidden Flash: 4 h for MINOR/NON_CONSENSUAL, 24 h otherwise. */
export function flashTarget(
  since: Date,
  openReasons: readonly SwipeReportReason[],
  now: Date,
): { targetAt: Date; overdue: boolean } {
  const fast = openReasons.some((r) => FLASH_HIDE_AT_ONCE.includes(r));
  const targetAt = new Date(
    since.getTime() + (fast ? FLASH_TARGET_SERIOUS_MS : FLASH_TARGET_OTHER_MS),
  );
  return { targetAt, overdue: targetAt <= now };
}

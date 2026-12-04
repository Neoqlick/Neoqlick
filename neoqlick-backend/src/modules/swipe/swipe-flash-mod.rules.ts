/** Pure moderation rules for Flashes. */
import type {
  SwipeFlashHiddenCause,
  SwipeFlashStatus,
  SwipeReportReason,
} from '../../generated/prisma/client.js';

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/** Member reports that hide a LIVE Flash at once; a member's STOLEN report waits. */
export const FLASH_HIDE_AT_ONCE: readonly SwipeReportReason[] = ['MINOR', 'NON_CONSENSUAL'];

/** Anonymous removal requests that hide a LIVE Flash at once; OTHER queues only. */
export const FLASH_TAKEDOWN_HIDE: readonly SwipeReportReason[] = [
  'MINOR',
  'NON_CONSENSUAL',
  'STOLEN',
  'ILLEGAL',
];

/** Serious reasons whose removed file stays privately for 30 days and whose cases never auto-close. */
export const FLASH_SERIOUS_REASONS: readonly SwipeReportReason[] = [
  'MINOR',
  'NON_CONSENSUAL',
  'ILLEGAL',
];

/** Reasons where "block the image" defaults to on. */
export const FLASH_DEFAULT_BLOCK_REASONS: readonly SwipeReportReason[] = [
  'MINOR',
  'NON_CONSENSUAL',
];

/** Decision targets for hidden Flashes: 4 h for MINOR/NON_CONSENSUAL, 24 h for others. */
export const FLASH_TARGET_SERIOUS_MS = 4 * HOUR_MS;
export const FLASH_TARGET_OTHER_MS = 24 * HOUR_MS;

/** Serious removals keep the file privately for 30 days after the decision. */
export const FLASH_REMOVAL_KEEP_MS = 30 * DAY_MS;

/** Non-serious undecided reports on a HELD Flash auto-expire 90 days after the Flash ended. */
export const FLASH_AUTO_EXPIRE_MS = 90 * DAY_MS;

export function isSeriousFlashReason(reason: SwipeReportReason): boolean {
  return FLASH_SERIOUS_REASONS.includes(reason);
}

export function isFlashRef(normalized: string): boolean {
  return normalized.length === 10 && normalized.startsWith('F');
}

/** What the team already dismissed, as a report needs to know it. */
export interface ReportHistory {
  anyDismissed: boolean;
  reporterHadDismissed: boolean;
  reasonWasDismissed: boolean;
}

/** A dismissed report: `sameCase` when it was about this very Flash or Live. */
export interface DismissedReport {
  reporterId: string | null;
  reason: SwipeReportReason;
  sameCase: boolean;
}

/**
 * The one dismissed-history rule of Flash and Live: `anyDismissed` and `reasonWasDismissed` look
 * at the case itself, `reporterHadDismissed` at everything of this reporter in the list.
 */
export function reportHistory(
  dismissed: readonly DismissedReport[],
  reporterId: string,
  reason: SwipeReportReason,
): ReportHistory {
  return {
    anyDismissed: dismissed.some((r) => r.sameCase),
    reporterHadDismissed: dismissed.some((r) => r.reporterId === reporterId),
    reasonWasDismissed: dismissed.some((r) => r.sameCase && r.reason === reason),
  };
}

/**
 * Whether a NON_CONSENSUAL report may hide or end the case at once. Before any review it may; after
 * one (`reviewed`, or any dismissed report on the case) only a reporter who has not already had a
 * report dismissed, for a reason not already dismissed.
 */
export function mayActAtOnce(history: ReportHistory, reviewed: boolean): boolean {
  if (!reviewed && !history.anyDismissed) return true;
  return !history.reporterHadDismissed && !history.reasonWasDismissed;
}

/**
 * Whether a member report hides this Flash at once (abuse rule):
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
  history: ReportHistory,
  now: Date,
): boolean {
  if (flash.status !== 'LIVE' || flash.expiresAt <= now) return false;
  if (!FLASH_HIDE_AT_ONCE.includes(reason)) return false;
  if (reason === 'MINOR') return true;
  return mayActAtOnce(history, flash.restoredAt !== null);
}

/**
 * Whether an anonymous takedown hides this Flash at once:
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
 * Auto-restore when a report is dismissed or a takedown is closed: only when hidden by
 * REPORT or TAKEDOWN (never TEAM or SUSPENSION), still in time, owner not suspended, and no other
 * hiding case or group case remains open.
 */
export function canAutoRestoreFlash(
  flash: {
    status: SwipeFlashStatus;
    hiddenCause: SwipeFlashHiddenCause | null;
    expiresAt: Date;
    /** Set on a Flash that had already ended when it was hidden (an archived one, 6.2.1.20). */
    endedAt?: Date | null;
  },
  remainingHidingCase: boolean,
  ownerSuspended: boolean,
  now: Date,
): boolean {
  if (flash.status !== 'HIDDEN') return false;
  if (flash.hiddenCause !== 'REPORT' && flash.hiddenCause !== 'TAKEDOWN') return false;
  if ((flash.expiresAt <= now && !flash.endedAt) || ownerSuspended || remainingHidingCase) {
    return false;
  }
  return true;
}

/**
 * The status a hidden Flash comes back to: `LIVE`, or `EXPIRED` (with its archive date) when it had
 * already ended by time when it was hidden (6.2.1.20): a restore never makes an ended Flash live.
 */
export function restoredStatus(flash: { endedAt: Date | null }): 'LIVE' | 'EXPIRED' {
  return flash.endedAt ? 'EXPIRED' : 'LIVE';
}

/**
 * Whether a member report hides an ENDED Flash that is kept for its author (archived or in a
 * Destacado) at once: the same abuse rule as for a live one (`shouldHideFlashOnReport`).
 */
export function shouldHideEndedFlashOnReport(
  flash: { status: SwipeFlashStatus; restoredAt: Date | null },
  reason: SwipeReportReason,
  history: ReportHistory,
): boolean {
  if (flash.status !== 'EXPIRED') return false;
  if (!FLASH_HIDE_AT_ONCE.includes(reason)) return false;
  if (reason === 'MINOR') return true;
  return mayActAtOnce(history, flash.restoredAt !== null);
}

/**
 * Team restore guard: only HIDDEN, not expired (unless it had already ended when it was hidden: it
 * returns as ended), no open report or takedown, owner not suspended.
 */
export function teamRestoreProblem(
  flash: { status: SwipeFlashStatus; expiresAt: Date; endedAt?: Date | null },
  hasOpenCase: boolean,
  ownerSuspended: boolean,
  now: Date,
): string | null {
  if (flash.status !== 'HIDDEN') return 'Only hidden Flashes can be restored';
  if (flash.expiresAt <= now && !flash.endedAt) return 'This Flash has already expired';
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

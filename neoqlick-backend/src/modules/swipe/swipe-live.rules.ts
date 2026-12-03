import type { SwipeReportReason } from '../../generated/prisma/client.js';
import { mayActAtOnce, type ReportHistory } from './swipe-flash-mod.rules.js';

/**
 * Pure constants and rules for Swipe Live (live broadcasts, nothing recorded).
 */

export const LIVE_TITLE_MAX = 80;
export const LIVE_COMMENT_MAX = 200;
/**
 * Viewers of one Live. Each viewer is its own encode and upload on the host's phone (one peer
 * connection per viewer), so 8 at 360p/15 fps is what a phone sustains; it grows with the SFU.
 */
export const LIVE_MAX_VIEWERS = 8;
export const LIVE_MAX_DURATION_MS = 2 * 60 * 60 * 1000;
export const LIVE_STARTS_PER_DAY = 5;
export const LIVE_TICKET_TTL_MS = 30_000;
export const LIVE_HOST_GRACE_MS = 15_000;
export const LIVE_TRANSCRIPT_MAX = 30;
export const LIVE_SNAPSHOT_KEEP_MS = 30 * 24 * 60 * 60 * 1000;
export const LIVE_LIST_MAX = 40;
/** A host who never connected gets this long after the Live started before the sweep ends it. */
export const LIVE_HOST_FIRST_CONNECT_MS = 60_000;
/** A report on a Live is accepted until this long after it ended (the transcript is kept as long). */
export const LIVE_REPORT_WINDOW_MS = 30 * 60 * 1000;

export const LIVE_REACTIONS = ['HEART', 'FIRE', 'CLAP', 'WOW', 'LAUGH'] as const;
export type LiveReactionKind = (typeof LIVE_REACTIONS)[number];

/** Report reasons that immediately terminate an active Live stream as an automatic precaution. */
export const LIVE_IMMEDIATE_END_REASONS: ReadonlySet<SwipeReportReason> = new Set([
  'MINOR',
  'NON_CONSENSUAL',
]);

/** Whether the reporter was in the Live: `unknown` for one that started before this API boot. */
export type LiveAttendance = 'yes' | 'no' | 'unknown';

/**
 * Whether a report from an attendee ends the Live at once, aligned with Flash: MINOR always ends it,
 * NON_CONSENSUAL unless the dismissed-history rule says no, and neither once the team reviewed the
 * Live (`reviewedAt`), as Flash's `restoredAt`. Only a Live still running can be ended.
 */
export function shouldEndLiveOnReport(
  stream: { status: string; reviewedAt: Date | null },
  reason: SwipeReportReason,
  history: ReportHistory,
): boolean {
  if (stream.status !== 'LIVE' || stream.reviewedAt !== null) return false;
  if (!LIVE_IMMEDIATE_END_REASONS.has(reason)) return false;
  if (reason === 'MINOR') return true;
  // Live only: a dismissed report of this person about any Live of this host also says no.
  return !history.reporterHadDismissed && mayActAtOnce(history, false);
}

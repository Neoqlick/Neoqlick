import type { SwipeReportReason } from '../../generated/prisma/client.js';
import { mayActAtOnce, type ReportHistory } from './swipe-flash-mod.rules.js';

/**
 * Pure constants and rules for Swipe Live (live broadcasts, nothing recorded).
 */

/**
 * A practice that nobody leaves or takes live ends after this long (it holds a seat and an upload
 * to the server): a technical cap, not a limit of use, and the host starts another in two taps.
 */
export const LIVE_PRACTICE_MAX_MS = 30 * 60 * 1000;

/** The statuses of a Live that still has a room: a practice is deleted when it ends, a Live is written. */
export const LIVE_OPEN_STATUSES = ['LIVE', 'PRACTICE'] as const;

/** The statuses of a Live that ended (a practice is never one of them: it leaves nothing). */
export const LIVE_ENDED_STATUSES = ['ENDED', 'ENDED_BY_TEAM'] as const;

export const isOpenStatus = (status: string): boolean =>
  (LIVE_OPEN_STATUSES as readonly string[]).includes(status);

export const LIVE_TITLE_MAX = 80;
export const LIVE_COMMENT_MAX = 200;
/**
 * Viewers of one Live. Each viewer is its own encode and upload on the host's phone (one peer
 * connection per viewer), so 8 at 360p/15 fps is what a phone sustains; it grows with the SFU.
 */
export const LIVE_MAX_VIEWERS = 8;
export const LIVE_MAX_DURATION_MS = 2 * 60 * 60 * 1000;
export const LIVE_TICKET_TTL_MS = 30_000;
export const LIVE_HOST_GRACE_MS = 15_000;
export const LIVE_TRANSCRIPT_MAX = 30;
/** The newest protocol of the room: hearts, joins, the pin and the comments toggle. */
export const LIVE_PROTOCOL_VERSION = 2;
/** Hearts in one `hearts` message, and how many such messages a socket may send a second. */
export const LIVE_HEARTS_PER_MESSAGE_MAX = 20;
export const LIVE_HEARTS_MESSAGES_PER_SECOND = 5;
/** Hearts of this long a window are gathered into one message per recipient. */
export const LIVE_HEART_WINDOW_MS = 300;
/** What the room counted for the summary is written to the row this often while it is not zero. */
export const LIVE_COUNTS_WRITE_MS = 30_000;
/** Joins of this long a window go out as one line. */
export const LIVE_JOIN_WINDOW_MS = 1_000;
/** Nicknames named in a "joined" line; the rest are counted. */
export const LIVE_JOIN_NAMES_MAX = 3;
/** Hearts an old page's room gets per window, in place of the grouped message. */
export const LIVE_OLD_HEARTS_PER_WINDOW_MAX = 5;
export const LIVE_SNAPSHOT_KEEP_MS = 30 * 24 * 60 * 60 * 1000;
export const LIVE_LIST_MAX = 40;
/** A host who never connected gets this long after the Live started before the sweep ends it. */
export const LIVE_HOST_FIRST_CONNECT_MS = 60_000;
/** A report on a Live is accepted until this long after it ended (the transcript is kept as long). */
export const LIVE_REPORT_WINDOW_MS = 30 * 60 * 1000;

/**
 * Live publishing rules, the start's and a guest's going on: entered with current terms, active,
 * nickname, not suspended, no open MINOR report.
 */
export const LIVE_PUBLISHING = {
  what: 'start a Live',
  needsPhoto: false,
  noNickname: 'ACCOUNT_INCOMPLETE',
} as const;

export const LIVE_REACTIONS = ['HEART', 'FIRE', 'CLAP', 'WOW', 'LAUGH'] as const;
export type LiveReactionKind = (typeof LIVE_REACTIONS)[number];

/** Report reasons that immediately terminate an active Live stream as an automatic precaution. */
export const LIVE_IMMEDIATE_END_REASONS: ReadonlySet<SwipeReportReason> = new Set([
  'MINOR',
  'NON_CONSENSUAL',
]);

/**
 * A review by the team speaks of what was on screen then, and a Live has no limit of duration: it
 * holds this long, and after it a serious report ends the Live at once again. The team can review
 * the Live again, for the same time.
 */
export const LIVE_REVIEW_HOLDS_MS = 60 * 60 * 1000;

export function liveReviewHoldsUntil(reviewedAt: Date | null): Date | null {
  return reviewedAt && new Date(reviewedAt.getTime() + LIVE_REVIEW_HOLDS_MS);
}

/** What is read about a viewer and a host to decide whether the viewer may see the host's Live. */
export interface LiveVisibilityFacts {
  /** The host is in good standing (`liveHostWhere`). */
  hostAllowed: boolean;
  /** One of the two blocked the other, in any of the three apps. */
  blocked: boolean;
  /** The two are matched. */
  matched: boolean;
}

/**
 * The one rule of who may see a Live, for the list, the card, the ticket, the reports, the ring on
 * avatars and the recipients of the start notification: the host is allowed to be on air, nobody
 * blocked anybody, and the audience is the deck or a match. The host sees their own.
 */
export function liveVisibility(
  viewerId: string,
  stream: { hostId: string; audience: 'DECK' | 'MATCHES' },
  facts: LiveVisibilityFacts,
): { visible: boolean; fromMatch: boolean } {
  if (stream.hostId === viewerId) return { visible: true, fromMatch: false };
  if (!facts.hostAllowed || facts.blocked) return { visible: false, fromMatch: false };
  if (stream.audience === 'MATCHES' && !facts.matched) return { visible: false, fromMatch: false };
  return { visible: true, fromMatch: facts.matched };
}

/** Whether the reporter was in the Live: `unknown` for one that started before this API boot. */
export type LiveAttendance = 'yes' | 'no' | 'unknown';

/**
 * Whether a report from an attendee ends the Live at once, aligned with Flash: MINOR always ends it,
 * NON_CONSENSUAL unless the dismissed-history rule says no, and neither while a review by the team
 * holds (`reviewedAt`, `LIVE_REVIEW_HOLDS_MS`). Only a Live still running can be ended.
 */
export function shouldEndLiveOnReport(
  stream: { status: string; reviewedAt: Date | null },
  reason: SwipeReportReason,
  history: ReportHistory,
  now: Date,
): boolean {
  if (stream.status !== 'LIVE') return false;
  const holdsUntil = liveReviewHoldsUntil(stream.reviewedAt);
  if (holdsUntil && now < holdsUntil) return false;
  if (!LIVE_IMMEDIATE_END_REASONS.has(reason)) return false;
  if (reason === 'MINOR') return true;
  // Live only: a dismissed report of this person about any Live of this host also says no.
  return !history.reporterHadDismissed && mayActAtOnce(history, false);
}

/**
 * The hearts one recipient is shown for a window: the window's total less their own and those of
 * people with a block with them (either way). `byUser` is hearts per sender account.
 */
export function heartsShownTo(
  byUser: ReadonlyMap<string, number>,
  total: number,
  recipientId: string,
  blockedWith: ReadonlySet<string> | undefined,
): number {
  let shown = total - (byUser.get(recipientId) ?? 0);
  if (blockedWith) {
    if (blockedWith.size <= byUser.size) {
      for (const other of blockedWith) {
        if (other !== recipientId) shown -= byUser.get(other) ?? 0;
      }
    } else {
      for (const [sender, hearts] of byUser) {
        if (sender !== recipientId && blockedWith.has(sender)) shown -= hearts;
      }
    }
  }
  return Math.max(0, shown);
}

export interface JoinedPerson {
  userId: string;
  nickname: string;
}

export interface JoinedLine {
  names: string[];
  others: number;
}

/**
 * The "joined" line one recipient gets: without themselves and without people they have a block
 * with. `null` when nobody is left (a line left empty is not sent).
 */
export function joinedLineFor(
  joined: readonly JoinedPerson[],
  recipientId: string,
  blockedWith: ReadonlySet<string> | undefined,
): JoinedLine | null {
  const people = joined.filter(
    (person) => person.userId !== recipientId && !blockedWith?.has(person.userId),
  );
  if (people.length === 0) return null;
  return {
    names: people.slice(0, LIVE_JOIN_NAMES_MAX).map((person) => person.nickname),
    others: Math.max(0, people.length - LIVE_JOIN_NAMES_MAX),
  };
}

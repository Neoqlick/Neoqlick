/**
 * Pure constants and rules for Swipe Live (Instagram-style live broadcasts, zero recording).
 */

export const LIVE_TITLE_MAX = 80;
export const LIVE_COMMENT_MAX = 200;
export const LIVE_MAX_VIEWERS = 20;
export const LIVE_MAX_DURATION_MS = 2 * 60 * 60 * 1000;
export const LIVE_STARTS_PER_DAY = 5;
export const LIVE_TICKET_TTL_MS = 30_000;
export const LIVE_HOST_GRACE_MS = 15_000;
export const LIVE_TRANSCRIPT_MAX = 30;
export const LIVE_SNAPSHOT_KEEP_MS = 30 * 24 * 60 * 60 * 1000;
export const LIVE_LIST_MAX = 40;

export const LIVE_REACTIONS = ['HEART', 'FIRE', 'CLAP', 'WOW', 'LAUGH'] as const;
export type LiveReactionKind = (typeof LIVE_REACTIONS)[number];

/** Report reasons that immediately terminate an active Live stream as an automatic precaution. */
export const LIVE_IMMEDIATE_END_REASONS = new Set(['MINOR', 'NON_CONSENSUAL']);

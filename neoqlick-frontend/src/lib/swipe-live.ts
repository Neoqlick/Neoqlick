/** Pure constants and helpers for Swipe Live broadcasts. */

export const LIVE_TITLE_MAX = 80;
export const LIVE_COMMENT_MAX = 200;
export const LIVE_POLL_MS = 15_000;

export const LIVE_REACTIONS = ['HEART', 'FIRE', 'CLAP', 'WOW', 'LAUGH'] as const;
export type LiveReactionKind = (typeof LIVE_REACTIONS)[number];

export const LIVE_REACTION_EMOJI: Record<LiveReactionKind, string> = {
  HEART: '❤️',
  FIRE: '🔥',
  CLAP: '👏',
  WOW: '😮',
  LAUGH: '😂',
};

/** Resolves the Swipe Live WebSocket URL for the current browser origin. */
export function swipeLiveWsUrl(override?: string | null): string {
  if (override) return override;
  if (typeof window === 'undefined') return '';
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  // Production & Nginx proxy `/ws` -> `/v1/swipe/ws` on the same host; local Next dev connects to :4000.
  if (window.location.port === '3000') {
    return `${proto}//${window.location.hostname}:4000/v1/swipe/ws`;
  }
  return `${proto}//${window.location.host}/ws`;
}

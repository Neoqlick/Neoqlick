/** Pure constants and helpers for Swipe Live broadcasts. */
import { appSocketPath } from './app-socket';

export const LIVE_TITLE_MAX = 80;
export const LIVE_COMMENT_MAX = 200;
/** The list of Lives, and how many people watch each one. */
export const LIVE_POLL_MS = 3_000;
/** The host's camera: 720×1280 portrait at 24 fps (one upload, whatever the number of viewers). */
export const LIVE_CAMERA = {
  width: { ideal: 720 },
  height: { ideal: 1280 },
  // A hint, not a limit: a camera that only offers 30 fps must still open (the sender caps the encode).
  frameRate: { ideal: 24 },
} as const;
/** The same picture for a phone that reads the sides the other way round (see `needsSwap`). */
export const LIVE_CAMERA_SWAPPED = {
  width: LIVE_CAMERA.height,
  height: LIVE_CAMERA.width,
  frameRate: LIVE_CAMERA.frameRate,
} as const;
/**
 * The waits between tries when a Live's connection is lost: just under the 60 seconds that a Live
 * waits for its host. A deploy of the API has its own schedule (`ws-restart`).
 */
export const LIVE_RETRY_WAITS_MS = [1_200, 2_400, 5_000, 10_000, 15_000, 20_000] as const;

export const LIVE_REACTIONS = ['HEART', 'FIRE', 'CLAP', 'WOW', 'LAUGH'] as const;
export type LiveReactionKind = (typeof LIVE_REACTIONS)[number];

export const LIVE_REACTION_EMOJI: Record<LiveReactionKind, string> = {
  HEART: '❤️',
  FIRE: '🔥',
  CLAP: '👏',
  WOW: '😮',
  LAUGH: '😂',
};

/** Whether a WebSocket close code represents a transient network drop worth a brief reconnect. */
export function isRecoverableLiveClose(code: number): boolean {
  return code !== 1000 && code !== 4003 && code !== 4008 && code !== 4009;
}

/** A Live can be reported this long after it ended or the viewer was removed. */
export const LIVE_REPORT_WINDOW_MS = 30 * 60 * 1000;

/**
 * Resolves the Swipe Live WebSocket URL for the current browser origin. `ownHost` is false on the
 * app host, where the path has the app's name (`appSocketPath`).
 */
export function swipeLiveWsUrl(override?: string | null, ownHost = true): string {
  if (override) return override;
  if (typeof window === 'undefined') return '';
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  // Production & Nginx proxy `/ws` -> `/v1/swipe/ws` on the same host; local Next dev connects to :4000.
  if (window.location.port === '3000') {
    return `${proto}//${window.location.hostname}:4000/v1/swipe/ws`;
  }
  return `${proto}//${window.location.host}${appSocketPath('swipe', ownHost)}`;
}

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

/**
 * The protocol this page speaks: 2 asks for hearts, joins, the pin and the comments switch, 3
 * adds the guests (the stage), 4 the questions and the moderators and 5 the recording (`record` and
 * `recording` in `ready`, and the `recording` message). An API that answers with less leaves the
 * page as it was; one that records a Live closes a page below 5 with `RELOAD`.
 */
export const LIVE_PROTOCOL = 5;
/** What the API closes a page that is too old for the Live it joins with (after `RELOAD`). */
export const LIVE_RELOAD_CLOSE = 4010;
/**
 * How long a question waits for a refusal before the page says it was sent: the API sends no
 * confirmation, only an error, and sends it as soon as it has read the question.
 */
export const LIVE_QUESTION_SETTLE_MS = 1_500;
/** Taps are counted and sent together this often. */
export const LIVE_HEART_BATCH_MS = 400;
/** The most hearts one message carries. */
export const LIVE_HEARTS_PER_MESSAGE = 20;
/** The most hearts drawn for one message from the room, and on screen at once. */
export const LIVE_HEARTS_DRAWN_PER_MESSAGE = 8;
export const LIVE_HEARTS_ON_SCREEN = 24;
/** An API that does not know hearts takes one reaction at a time: at most twice a second. */
export const LIVE_OLD_HEART_GAP_MS = 500;
/** How long a heart takes to rise: the animation's own time, in the stylesheet. */
export const LIVE_HEART_RISE_MS = 1_900;
/** Hearts that come in one message rise one after the other, this far apart. */
export const LIVE_HEART_STEP_MS = 90;
/** The lines (comments and joins) a page keeps. */
export const LIVE_LINES_KEPT = 100;

/** Whether a WebSocket close code represents a transient network drop worth a brief reconnect. */
export function isRecoverableLiveClose(code: number): boolean {
  return (
    code !== 1000 && code !== 4003 && code !== 4008 && code !== 4009 && code !== LIVE_RELOAD_CLOSE
  );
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

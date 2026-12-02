/** Pure constants and helpers for Swipe Live broadcasts. */

export const LIVE_TITLE_MAX = 80;
export const LIVE_COMMENT_MAX = 200;
export const LIVE_POLL_MS = 15_000;
/** Per-viewer video upload cap (500 kbps) so a mobile host stays stable with up to 20 viewers. */
export const LIVE_MAX_VIDEO_BITRATE = 500_000;
export const LIVE_RECONNECT_MAX = 2;
export const LIVE_RECONNECT_BASE_MS = 1_200;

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

/** Applies a per-peer video bitrate ceiling via RTCRtpSender.setParameters when supported. */
export async function capVideoBitrate(
  pc: RTCPeerConnection,
  maxBitrate = LIVE_MAX_VIDEO_BITRATE,
): Promise<void> {
  if (typeof pc.getSenders !== 'function') return;
  for (const sender of pc.getSenders()) {
    if (sender.track?.kind !== 'video') continue;
    if (typeof sender.getParameters !== 'function' || typeof sender.setParameters !== 'function') {
      continue;
    }
    try {
      const params = sender.getParameters();
      const encodings = params.encodings?.length ? params.encodings : [{}];
      encodings[0] = { ...encodings[0], maxBitrate };
      params.encodings = encodings;
      await sender.setParameters(params);
    } catch {
      // Browser declined bitrate tuning: continue with default encoding.
    }
  }
}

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

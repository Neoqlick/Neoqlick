/** Pure constants and helpers for Swipe Live broadcasts. */
import { appSocketPath } from './app-socket';

export const LIVE_TITLE_MAX = 80;
export const LIVE_COMMENT_MAX = 200;
export const LIVE_POLL_MS = 15_000;
/**
 * Per-viewer video upload cap. The host's phone encodes once per viewer (up to 8): 350 kbps at
 * 360p/15 fps keeps the upload near 3 Mbps and the phone cool.
 */
export const LIVE_MAX_VIDEO_BITRATE = 350_000;
export const LIVE_MAX_FRAMERATE = 15;
/** The host's camera: 360×640 portrait at 15 fps (what 8 encodes on a phone sustain). */
export const LIVE_CAMERA = {
  width: { ideal: 360 },
  height: { ideal: 640 },
  // A hint, not a limit: a camera that only offers 30 fps must still open (the sender caps the encode).
  frameRate: { ideal: LIVE_MAX_FRAMERATE },
} as const;
/** The same picture for a phone that reads the sides the other way round (see `needsSwap`). */
export const LIVE_CAMERA_SWAPPED = {
  width: LIVE_CAMERA.height,
  height: LIVE_CAMERA.width,
  frameRate: LIVE_CAMERA.frameRate,
} as const;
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
      encodings[0] = { ...encodings[0], maxBitrate, maxFramerate: LIVE_MAX_FRAMERATE };
      params.encodings = encodings;
      await sender.setParameters(params);
    } catch {
      // Browser declined bitrate tuning: continue with default encoding.
    }
  }
}

/** A peer that has not reached `connected` this long after its offer is rebuilt (host side). */
export const LIVE_PEER_CONNECT_TIMEOUT_MS = 15_000;
/** A `disconnected` peer gets this long to heal by itself before one ICE restart (host side). */
export const LIVE_DISCONNECT_GRACE_MS = 5_000;
/**
 * A viewer whose connection is not `connected` this long after it answered an offer, or after it
 * turned `disconnected`, reconnects by itself: some browsers never reach `failed` (relay refused).
 */
export const LIVE_VIEWER_CONNECT_TIMEOUT_MS = 20_000;
/** A peer younger than this is kept when the server repeats a viewer (ready, then the replay). */
export const LIVE_PEER_FRESH_MS = 3_000;
/** Rebuilds of one viewer's peer before the host leaves it to the viewer's own reconnect. */
export const LIVE_PEER_REBUILD_MAX = 3;
/** A Live can be reported this long after it ended or the viewer was removed. */
export const LIVE_REPORT_WINDOW_MS = 30 * 60 * 1000;

/**
 * The peer connection settings for a Live ticket. Live media is relay-only (neither side learns
 * the other's IP): the API says so with `iceTransportPolicy`; an API that does not say it yet
 * gets `relay` as soon as the ticket carries a TURN entry with credentials, `all` otherwise
 * (development and tests without a TURN server).
 */
export function liveRtcConfig(ticket: {
  iceServers: Array<{ urls: string[] | string; username?: string; credential?: string }>;
  iceTransportPolicy?: 'relay' | 'all';
}): RTCConfiguration {
  if (ticket.iceTransportPolicy === 'relay' || ticket.iceTransportPolicy === 'all') {
    return { iceServers: ticket.iceServers, iceTransportPolicy: ticket.iceTransportPolicy };
  }
  const hasTurn = ticket.iceServers.some((server) => {
    const urls = Array.isArray(server.urls) ? server.urls : [server.urls];
    return (
      Boolean(server.username && server.credential) && urls.some((url) => /^turns?:/i.test(url))
    );
  });
  return { iceServers: ticket.iceServers, iceTransportPolicy: hasTurn ? 'relay' : 'all' };
}

/**
 * Whether the host keeps a viewer's peer when the server says that viewer is (still) there:
 * connected, or negotiating with a settled signaling state. A peer stuck waiting for an answer
 * (the answer may have been lost while the host socket was down), failed or closed is rebuilt.
 */
export function shouldKeepLivePeer(
  pc: Pick<RTCPeerConnection, 'connectionState' | 'signalingState'>,
): boolean {
  if (pc.connectionState === 'connected') return true;
  if (pc.connectionState === 'connecting' || pc.connectionState === 'new') {
    return pc.signalingState === 'stable';
  }
  return false;
}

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

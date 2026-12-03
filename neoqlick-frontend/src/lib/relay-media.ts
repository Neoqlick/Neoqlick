/**
 * Videochat's media rules (architecture 6.1, "Real-time rules"): every call is relayed, every
 * `RTCPeerConnection` is built the same way, and what a person sends is capped.
 */

export type IceServer = { urls: string[]; username?: string; credential?: string };
export type IceConfig = {
  iceServers: IceServer[];
  iceTransportPolicy: 'relay' | 'all';
  /** When the credentials stop working (ms since the epoch); absent on the first ticket. */
  expiresAt?: number;
};

/**
 * The ICE configuration to build a connection with. With the relay policy only TURN entries with
 * credentials stay (a `stun:` entry would let the browser learn an address outside the relay).
 * An API that sends no policy is treated as relay when it sent credentials, `all` otherwise.
 */
export function normalizeIce(
  servers: IceServer[],
  policy?: 'relay' | 'all',
  expiresAt?: number,
  serverNow?: number,
): IceConfig {
  const relays = servers.filter((server) => server.credential !== undefined);
  const iceTransportPolicy = policy ?? (relays.length > 0 ? 'relay' : 'all');
  const iceServers =
    iceTransportPolicy === 'relay'
      ? relays.map((server) => ({
          ...server,
          urls: server.urls.filter((u) => !/^stuns?:/.test(u)),
        }))
      : servers;
  return {
    iceServers,
    iceTransportPolicy,
    expiresAt: localExpiry(expiresAt, serverNow) ?? expiryOf(relays),
  };
}

/**
 * The expiry the server sent, on this device's clock: the time left is measured against the
 * server's own `now`, so a clock that is minutes off renews neither too early nor too late.
 */
export function localExpiry(
  expiresAt: number | undefined,
  serverNow: number | undefined,
  now: number = Date.now(),
): number | undefined {
  if (expiresAt === undefined) return undefined;
  return serverNow === undefined ? expiresAt : now + (expiresAt - serverNow);
}

/** A TURN username is `<expiry in seconds>:<tag>`: when its credentials stop working (ms). */
function expiryOf(servers: IceServer[]): number | undefined {
  const seconds = Number(servers.find((server) => server.username)?.username?.split(':')[0]);
  return Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : undefined;
}

/** The one way every Videochat connection is configured. */
export function rtcConfiguration(ice: IceConfig): RTCConfiguration {
  return {
    iceServers: ice.iceServers,
    iceTransportPolicy: ice.iceTransportPolicy,
    bundlePolicy: 'max-bundle',
  };
}

/** A call still alive this long before its credentials expire renews them (`restartIce`). */
export const ICE_RENEW_LEAD_MS = 30 * 60_000;

/** Milliseconds until a call should renew its credentials (0: now); `undefined` without expiry. */
export function msUntilIceRenewal(expiresAt: number | undefined, now: number): number | undefined {
  if (expiresAt === undefined) return undefined;
  return Math.max(0, expiresAt - ICE_RENEW_LEAD_MS - now);
}

/** 1:1 camera: 640x480 at 24 fps preferred, never more than 1280x720 at 30 fps. */
export const VIDEO_CONSTRAINTS: MediaTrackConstraints = {
  width: { ideal: 640, max: 1280 },
  height: { ideal: 480, max: 720 },
  frameRate: { ideal: 24, max: 30 },
};

export function isCoarsePointer(): boolean {
  return typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
}

export type SenderCaps = {
  maxBitrate: number;
  maxFramerate: number;
  /** Group links: the video is scaled down towards this height. */
  targetHeight?: number;
};

/** A 1:1 call: 800 kbps on a desktop, 500 kbps on a phone, 24 fps. */
export function callCaps(coarse: boolean = isCoarsePointer()): SenderCaps {
  return { maxBitrate: coarse ? 500_000 : 800_000, maxFramerate: 24 };
}

/** A group link (a mesh: every person sends to up to three): about 360p, 15 fps, 300 kbps. */
export const GROUP_CAPS: SenderCaps = { maxBitrate: 300_000, maxFramerate: 15, targetHeight: 360 };

/**
 * Caps the video senders of a connection. Meant to run after `setLocalDescription` (the encodings
 * exist then). Audio is left alone. A browser that refuses is ignored: the caps are a limit, not
 * a requirement of the call.
 */
export async function applySenderCaps(pc: RTCPeerConnection, caps: SenderCaps): Promise<void> {
  let senders: RTCRtpSender[];
  try {
    senders = pc.getSenders();
  } catch {
    return;
  }
  for (const sender of senders) {
    if (sender.track?.kind !== 'video') continue;
    try {
      const parameters = sender.getParameters();
      if (!parameters.encodings || parameters.encodings.length === 0) parameters.encodings = [{}];
      const height = sender.track.getSettings?.().height;
      for (const encoding of parameters.encodings) {
        encoding.maxBitrate = caps.maxBitrate;
        encoding.maxFramerate = caps.maxFramerate;
        if (caps.targetHeight) {
          encoding.scaleResolutionDownBy = Math.max(
            1,
            (height ?? caps.targetHeight) / caps.targetHeight,
          );
        }
      }
      await sender.setParameters(parameters);
    } catch {
      // Not every browser accepts every field.
    }
  }
}

/**
 * Opens the same device again after its track ended. `deviceId` of the dead track when the
 * browser still reports it; when that device is gone (unplugged: `NotFoundError` or
 * `OverconstrainedError` for the exact id) it falls back once to the default device. Resolves
 * `null` when it cannot.
 */
export async function reacquireTrack(
  kind: 'video' | 'audio',
  deviceId: string | undefined,
): Promise<MediaStreamTrack | null> {
  if (!navigator.mediaDevices?.getUserMedia) return null;
  const open = async (id: string | undefined) => {
    const device = id ? { deviceId: { exact: id } } : {};
    const fresh = await navigator.mediaDevices.getUserMedia(
      kind === 'video'
        ? { video: { ...VIDEO_CONSTRAINTS, ...device }, audio: false }
        : { audio: id ? device : true, video: false },
    );
    const track = (kind === 'video' ? fresh.getVideoTracks() : fresh.getAudioTracks())[0];
    for (const other of fresh.getTracks()) if (other !== track) other.stop();
    return track ?? null;
  };
  try {
    return await open(deviceId);
  } catch (error) {
    const name = error instanceof DOMException || error instanceof Error ? error.name : '';
    if (!deviceId || (name !== 'OverconstrainedError' && name !== 'NotFoundError')) return null;
  }
  try {
    return await open(undefined);
  } catch {
    return null;
  }
}

/** How long a remote video must stay muted before "Video paused" shows. */
export const REMOTE_MUTE_MS = 2_000;

/**
 * Calls `onPaused(true)` when a remote video track has been muted for `REMOTE_MUTE_MS`, and
 * `onPaused(false)` when it unmutes. An `ended` track changes nothing here: the call waits for
 * signaling (or the server) to say the person is gone. Returns the cleanup.
 */
export function watchRemoteVideo(
  stream: MediaStream | null,
  onPaused: (paused: boolean) => void,
): () => void {
  if (!stream) return () => undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const clear = () => {
    if (timer) clearTimeout(timer);
    timer = undefined;
  };
  const watched = new Map<MediaStreamTrack, () => void>();
  const watch = (track: MediaStreamTrack) => {
    if (track.kind !== 'video' || watched.has(track)) return;
    const mute = () => {
      clear();
      timer = setTimeout(() => onPaused(true), REMOTE_MUTE_MS);
    };
    const unmute = () => {
      clear();
      onPaused(false);
    };
    track.addEventListener('mute', mute);
    track.addEventListener('unmute', unmute);
    track.addEventListener('ended', clear);
    watched.set(track, () => {
      track.removeEventListener('mute', mute);
      track.removeEventListener('unmute', unmute);
      track.removeEventListener('ended', clear);
    });
  };
  // The video often arrives after the audio, on the same stream.
  const added = (event: MediaStreamTrackEvent) => watch(event.track);
  stream.addEventListener('addtrack', added);
  for (const track of stream.getVideoTracks()) watch(track);
  return () => {
    clear();
    stream.removeEventListener('addtrack', added);
    for (const cleanup of watched.values()) cleanup();
  };
}

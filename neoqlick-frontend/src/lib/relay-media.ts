/**
 * Videochat's media rules that the page itself applies: what the camera is asked for, what a 1:1
 * call sends, and how a device that ended is opened again. The connection is the media server's
 * room ("lib/call-media", "lib/videochat-media"), not a peer connection of the page.
 */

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
};

/** A 1:1 call: 800 kbps on a desktop, 500 kbps on a phone, 24 fps. */
export function callCaps(coarse: boolean = isCoarsePointer()): SenderCaps {
  return { maxBitrate: coarse ? 500_000 : 800_000, maxFramerate: 24 };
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

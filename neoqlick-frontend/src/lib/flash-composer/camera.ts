/** What the camera does, apart from the browser: constraints, error cases, the torch and the mirror. */

export type Facing = 'user' | 'environment';

/** Where the person can be told "no camera" and offered the gallery. */
export type CameraCase = 'denied' | 'none' | 'inUse' | 'insecure' | 'other';

/** The constraints of a stream: never the microphone, `ideal` so a laptop has no `OverconstrainedError`. */
export function cameraConstraints(facing: Facing): MediaStreamConstraints {
  return {
    video: { facingMode: { ideal: facing }, width: { ideal: 1920 }, height: { ideal: 1080 } },
    audio: false,
  };
}

/** The retry when the first attempt is over-constrained. */
export const RELAXED_CONSTRAINTS: MediaStreamConstraints = { video: true, audio: false };

/** Whether the page may use a camera at all (secure context and the media API). */
export function cameraAvailable(env: {
  isSecureContext: boolean;
  mediaDevices?: unknown;
}): boolean {
  return env.isSecureContext && Boolean(env.mediaDevices);
}

/** The case an error of `getUserMedia` (or of `play()`) is. */
export function cameraCase(error: unknown): CameraCase {
  const name =
    error instanceof Error || (error && typeof error === 'object') ? errorName(error) : '';
  switch (name) {
    case 'NotAllowedError':
    case 'PermissionDeniedError':
    case 'SecurityError':
      return 'denied';
    case 'NotFoundError':
    case 'DevicesNotFoundError':
      return 'none';
    case 'NotReadableError':
    case 'TrackStartError':
    case 'AbortError':
      return 'inUse';
    default:
      return 'other';
  }
}

function errorName(error: object): string {
  const name = (error as { name?: unknown }).name;
  return typeof name === 'string' ? name : '';
}

/**
 * Whether a track has a torch: the method may not exist (Firefox, Safari) and, where it does, the
 * capability may be missing or false (a front camera, a desktop). Both are "no button".
 */
export function hasTorch(track: { getCapabilities?: () => MediaTrackCapabilities }): boolean {
  if (typeof track.getCapabilities !== 'function') return false;
  try {
    return (track.getCapabilities() as { torch?: unknown }).torch === true;
  } catch {
    return false;
  }
}

/** The front camera is mirrored in the preview and in the photo, because that is what was framed. */
export function needsMirror(facing: Facing): boolean {
  return facing === 'user';
}

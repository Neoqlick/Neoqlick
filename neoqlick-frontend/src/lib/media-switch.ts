/**
 * Switching a camera or microphone on phones that open one device at a time: the new device
 * cannot start while the old track still runs (`NotReadableError` on Android).
 */

/** Errors that mean "that device could not start", worth freeing the old track and retrying. */
export function isDeviceBusyError(error: unknown): boolean {
  const name = error && typeof error === 'object' ? (error as { name?: unknown }).name : null;
  return name === 'NotReadableError' || name === 'OverconstrainedError' || name === 'AbortError';
}

export type TrackSwitch =
  | { track: MediaStreamTrack; restored: boolean; released: boolean }
  | { track: null; error: unknown; released: boolean };

/**
 * Opens the new device. If the browser says it is busy, `release` stops the old track and the new
 * device is tried once more; if that fails too, `restore` reopens the previous device. `released`
 * tells whether the old track was stopped, so the caller knows it must replace it whatever happens.
 */
export async function switchTrack(steps: {
  open: () => Promise<MediaStreamTrack>;
  release: () => void;
  restore: () => Promise<MediaStreamTrack>;
}): Promise<TrackSwitch> {
  try {
    return { track: await steps.open(), restored: false, released: false };
  } catch (first) {
    if (!isDeviceBusyError(first)) return { track: null, error: first, released: false };
    steps.release();
    try {
      return { track: await steps.open(), restored: false, released: true };
    } catch (second) {
      try {
        return { track: await steps.restore(), restored: true, released: true };
      } catch {
        return { track: null, error: second, released: true };
      }
    }
  }
}

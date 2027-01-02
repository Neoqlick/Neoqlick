import { useCallback, useEffect, useRef, useState } from 'react';
import { reacquireTrack, watchRemoteVideo } from '@/lib/relay-media';

/** Whether the remote video has been muted for more than 2 seconds ("Video paused"). */
export function useRemoteVideoPaused(stream: MediaStream | null): boolean {
  const [paused, setPaused] = useState(false);
  useEffect(() => {
    const stop = watchRemoteVideo(stream, setPaused);
    return () => {
      stop();
      setPaused(false);
    };
  }, [stream]);
  return paused;
}

type Kind = 'video' | 'audio';

/**
 * A local track that ended (device unplugged, permission revoked, iOS backgrounding) is reopened
 * once from the same device and handed to the room with `replace` (nothing is negotiated again).
 * When that fails, `lost` names the medium so the room can show a notice with Retry; the call
 * goes on with the other track. Coming back to a visible page with a dead track tries the same.
 *
 * `stream` is read at the moment it is needed (the room replaces it as the person switches).
 */
export function useLocalMediaRecovery(options: {
  stream: () => MediaStream | null;
  /** Puts the reopened track into the room, when there is one (it is the page's stream's own). */
  replace: (kind: Kind, track: MediaStreamTrack) => Promise<void>;
  enabled: (kind: Kind) => boolean;
  /** The recovered track is already in the stream and the room. */
  onRecovered?: (kind: Kind, track: MediaStreamTrack) => void;
  /** True while the room itself is swapping a device (it stops the old track before the new one). */
  hold?: () => boolean;
  /** Only one hook owns recovery at a time: the one whose screen is up. */
  active: boolean;
}): { lost: Kind | null; retry: () => void } {
  const { active } = options;
  const latest = useRef(options);
  useEffect(() => {
    latest.current = options;
  });
  /** False once the hook is gone: a recovery still in flight must not touch the stream. */
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const [lost, setLost] = useState<Kind | null>(null);
  const busy = useRef<Set<Kind>>(new Set());

  const recover = useCallback(async (kind: Kind) => {
    if (busy.current.has(kind)) return;
    const current = latest.current;
    if (!current.active || current.hold?.()) return;
    const stream = current.stream();
    const dead = stream?.getTracks().find((t) => t.kind === kind && t.readyState === 'ended');
    if (!stream || !dead) {
      setLost((now) => (now === kind ? null : now));
      return;
    }
    busy.current.add(kind);
    try {
      const track = await reacquireTrack(kind, dead.getSettings?.().deviceId);
      // Still the same screen, the same stream and still mounted? Otherwise the new track has no
      // owner: stop it, so the camera light does not stay on.
      // A camera switch that started meanwhile owns the stream now: the switch puts its own track.
      const applies = () =>
        mounted.current &&
        latest.current.active &&
        !latest.current.hold?.() &&
        latest.current.stream() === stream;
      if (!applies()) {
        track?.stop();
        return;
      }
      if (!track) {
        setLost(kind);
        return;
      }
      track.enabled = latest.current.enabled(kind);
      await latest.current.replace(kind, track).catch(() => undefined);
      if (!applies()) {
        track.stop();
        return;
      }
      stream.removeTrack(dead);
      dead.stop();
      stream.addTrack(track);
      setLost((now) => (now === kind ? null : now));
      latest.current.onRecovered?.(kind, track);
    } finally {
      busy.current.delete(kind);
    }
  }, []);

  // Listens to every live track of the stream (it changes when the person switches devices).
  useEffect(() => {
    if (!active) return;
    const listeners = new Map<MediaStreamTrack, () => void>();
    const scan = () => {
      for (const track of latest.current.stream()?.getTracks() ?? []) {
        if (listeners.has(track)) continue;
        const onEnded = () => {
          if (latest.current.active) void recover(track.kind as Kind);
        };
        track.addEventListener('ended', onEnded);
        listeners.set(track, () => track.removeEventListener('ended', onEnded));
      }
    };
    scan();
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return;
      scan();
      for (const kind of ['video', 'audio'] as const) void recover(kind);
    };
    document.addEventListener('visibilitychange', onVisible);
    // A switch of device adds a track the scan has not seen: look again now and then.
    const timer = setInterval(scan, 3_000);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      clearInterval(timer);
      for (const remove of listeners.values()) remove();
      listeners.clear();
      // Gone inactive: the other hook owns the recovery now, and a stale alert must not return.
      setLost(null);
    };
  }, [active, recover]);

  const retry = useCallback(() => {
    for (const kind of ['video', 'audio'] as const) void recover(kind);
  }, [recover]);

  return { lost: active ? lost : null, retry };
}

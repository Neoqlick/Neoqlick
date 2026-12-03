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
 * once from the same device and swapped into every sender with `replaceTrack` (no renegotiation).
 * When that fails, `lost` names the medium so the room can show a notice with Retry; the call
 * goes on with the other track. Coming back to a visible page with a dead track tries the same.
 *
 * `stream` is read at the moment it is needed (the room replaces it as the person switches).
 */
export function useLocalMediaRecovery(options: {
  stream: () => MediaStream | null;
  senders: () => RTCRtpSender[];
  enabled: (kind: Kind) => boolean;
  /** The recovered track is already in the stream and the senders. */
  onRecovered?: (kind: Kind, track: MediaStreamTrack) => void;
  active: boolean;
}): { lost: Kind | null; retry: () => void } {
  const { active } = options;
  const latest = useRef(options);
  useEffect(() => {
    latest.current = options;
  });
  const [lost, setLost] = useState<Kind | null>(null);
  const busy = useRef<Set<Kind>>(new Set());
  const watched = useRef(new WeakSet<MediaStreamTrack>());

  const recover = useCallback(async (kind: Kind) => {
    if (busy.current.has(kind)) return;
    const current = latest.current;
    const stream = current.stream();
    const dead = stream?.getTracks().find((t) => t.kind === kind && t.readyState === 'ended');
    if (!stream || !dead) {
      setLost((now) => (now === kind ? null : now));
      return;
    }
    busy.current.add(kind);
    try {
      const track = await reacquireTrack(kind, dead.getSettings?.().deviceId);
      if (current.stream() !== stream) {
        track?.stop();
        return;
      }
      if (!track) {
        setLost(kind);
        return;
      }
      track.enabled = latest.current.enabled(kind);
      for (const sender of latest.current.senders()) {
        if (sender.track?.kind === kind) await sender.replaceTrack(track).catch(() => undefined);
      }
      stream.removeTrack(dead);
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
    const scan = () => {
      for (const track of latest.current.stream()?.getTracks() ?? []) {
        if (watched.current.has(track)) continue;
        watched.current.add(track);
        track.addEventListener('ended', () => void recover(track.kind as Kind));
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
    };
  }, [active, recover]);

  const retry = useCallback(() => {
    for (const kind of ['video', 'audio'] as const) void recover(kind);
  }, [recover]);

  return { lost, retry };
}

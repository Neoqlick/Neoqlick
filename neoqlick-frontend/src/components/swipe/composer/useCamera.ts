'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  cameraAvailable,
  cameraCase,
  cameraConstraints,
  hasTorch,
  needsMirror,
  RELAXED_CONSTRAINTS,
  type CameraCase,
  type Facing,
} from '@/lib/flash-composer/camera';
import { CAMERA_START_MS } from '@/lib/flash-composer/limits';
import { planShrink } from '@/lib/flash-composer/photo';
import { encodeJpeg, type PhotoFailure } from '@/lib/flash-composer/photo-io';

export type CameraState =
  | { phase: 'asking' } // the browser's permission question may be open: no clock runs
  | { phase: 'starting' } // permission given, waiting for the first frame
  | { phase: 'live' }
  | { phase: 'error'; reason: CameraCase }
  | { phase: 'stopped' };

function stopStream(stream: MediaStream | null): void {
  if (!stream) return;
  for (const track of stream.getTracks()) track.stop();
}

/**
 * The camera of the composer. It starts when `active`, stops every track when the step ends, the
 * tab is hidden or the page is left, and never leaves a late stream running: each start has a
 * number, and a stream that arrives after a newer start (or after the stop) is stopped at once.
 */
export function useCamera(active: boolean) {
  const video = useRef<HTMLVideoElement | null>(null);
  const attachVideo = useCallback((node: HTMLVideoElement | null) => {
    video.current = node;
  }, []);
  const stream = useRef<MediaStream | null>(null);
  const latest = useRef(0);
  const [facing, setFacing] = useState<Facing>('environment');
  const [state, setState] = useState<CameraState>({ phase: 'asking' });
  const [canFlip, setCanFlip] = useState(false);
  const [torchAvailable, setTorchAvailable] = useState(false);
  const [torchOn, setTorchOn] = useState(false);
  const [torchFailed, setTorchFailed] = useState(false);
  const facingRef = useRef<Facing>('environment');

  const stop = useCallback(() => {
    latest.current += 1;
    stopStream(stream.current);
    stream.current = null;
    if (video.current) video.current.srcObject = null;
    setTorchOn(false);
    setTorchAvailable(false);
  }, []);

  const start = useCallback(
    async (want: Facing) => {
      const mine = ++latest.current;
      stopStream(stream.current);
      stream.current = null;
      setTorchOn(false);
      setTorchAvailable(false);
      setState({ phase: 'asking' });
      if (
        typeof window === 'undefined' ||
        !cameraAvailable({
          isSecureContext: window.isSecureContext,
          mediaDevices: navigator.mediaDevices,
        })
      ) {
        setState({ phase: 'error', reason: 'insecure' });
        return;
      }
      let got: MediaStream;
      try {
        try {
          got = await navigator.mediaDevices.getUserMedia(cameraConstraints(want));
        } catch (error) {
          if ((error as { name?: string })?.name !== 'OverconstrainedError') throw error;
          got = await navigator.mediaDevices.getUserMedia(RELAXED_CONSTRAINTS);
        }
      } catch (error) {
        if (mine === latest.current) setState({ phase: 'error', reason: cameraCase(error) });
        return;
      }
      // Left, or started again, while the browser was asking: this stream is nobody's.
      if (mine !== latest.current) {
        stopStream(got);
        return;
      }
      stream.current = got;
      // The person answered: now the first frame has ten seconds.
      setState({ phase: 'starting' });
      const track = got.getVideoTracks()[0];
      track?.addEventListener('ended', () => {
        if (mine === latest.current) setState({ phase: 'stopped' });
      });
      setTorchAvailable(want === 'environment' && track ? hasTorch(track) : false);
      const element = video.current;
      if (!element) {
        stopStream(got);
        stream.current = null;
        return;
      }
      // Set before the stream, so Safari neither goes full screen nor refuses to play.
      element.muted = true;
      element.playsInline = true;
      element.srcObject = got;
      try {
        await element.play();
      } catch {
        // Nothing plays: the camera is let go at once, not left on behind a "stopped" note.
        stopStream(got);
        if (stream.current === got) stream.current = null;
        element.srcObject = null;
        if (mine === latest.current) setState({ phase: 'stopped' });
        return;
      }
      if (mine !== latest.current) return;
      setState({ phase: 'live' });
      try {
        const devices = await navigator.mediaDevices.enumerateDevices();
        if (mine === latest.current) {
          setCanFlip(devices.filter((device) => device.kind === 'videoinput').length > 1);
        }
      } catch {
        // The flip button stays hidden.
      }
    },
    [video],
  );

  // Starts when the step is the camera's, and stops when it ends or the page is left.
  useEffect(() => {
    if (!active) return;
    void start(facingRef.current);
    const hide = () => stop();
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') stop();
      else void start(facingRef.current);
    };
    const onShow = (event: PageTransitionEvent) => {
      if (event.persisted) void start(facingRef.current);
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', hide);
    window.addEventListener('pageshow', onShow);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', hide);
      window.removeEventListener('pageshow', onShow);
      stop();
    };
  }, [active, start, stop]);

  // A camera that gives no frame in ten seconds after the permission is the "in use" case, not an
  // endless spinner. The clock never runs while the browser is asking.
  useEffect(() => {
    if (!active || state.phase !== 'starting') return;
    const timer = window.setTimeout(() => {
      stop();
      setState({ phase: 'error', reason: 'inUse' });
    }, CAMERA_START_MS);
    return () => window.clearTimeout(timer);
  }, [active, state, stop]);

  const restart = useCallback(() => void start(facingRef.current), [start]);

  const flip = useCallback(() => {
    const next: Facing = facingRef.current === 'user' ? 'environment' : 'user';
    setFacing(next);
    facingRef.current = next;
    void start(next);
  }, [start]);

  const toggleTorch = useCallback(async () => {
    const track = stream.current?.getVideoTracks()[0];
    if (!track) return;
    const next = !torchOn;
    try {
      await track.applyConstraints({ advanced: [{ torch: next } as MediaTrackConstraintSet] });
      setTorchOn(next);
      setTorchFailed(false);
    } catch {
      setTorchAvailable(false);
      setTorchFailed(true);
    }
  }, [torchOn]);

  /** The current frame as a JPEG, mirrored for the front camera; the camera is stopped after it. */
  const capture = useCallback(async (): Promise<{ blob: Blob; mirror: boolean } | PhotoFailure> => {
    const element = video.current;
    if (!element || element.videoWidth < 1 || element.videoHeight < 1) return 'unreadable';
    const plan = planShrink({ width: element.videoWidth, height: element.videoHeight });
    const mirror = needsMirror(facingRef.current);
    try {
      const { blob } = await encodeJpeg(element, plan.size, mirror);
      stop();
      return { blob, mirror };
    } catch {
      return 'unreadable';
    }
  }, [stop]);

  return {
    attachVideo,
    state,
    mirrored: needsMirror(facing),
    canFlip,
    torchAvailable,
    torchOn,
    torchFailed,
    flip,
    toggleTorch,
    capture,
    restart,
    stop,
  };
}

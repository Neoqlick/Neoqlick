import { useTranslations } from 'next-intl';
import { useCallback, useEffect, useRef, useState } from 'react';
import { reportBrowserError } from '@/components/layout/ErrorReporter';
import { needsSwap, UPRIGHT_SETTLE_MS } from '@/lib/live-layer';
import { switchTrack } from '@/lib/media-switch';
import { LIVE_CAMERA, LIVE_CAMERA_SWAPPED } from '@/lib/swipe-live';

/** What the camera tells the broadcast it feeds: another camera, and what is turned off. */
type Cast = {
  replaceVideo: (track: MediaStreamTrack) => Promise<void>;
  applyOff: () => Promise<void>;
};

type LiveCameraOptions = {
  /** Open the camera and the microphone while true; let go of both when it turns false. */
  enabled: boolean;
  /** The broadcast the camera feeds, once there is one. */
  cast: () => Cast | null;
  /** What went wrong, in words (null clears it): shown by the screen that asked. */
  onError: (message: string | null) => void;
};

/**
 * The page's own camera and microphone, as the host's start sheet and a guest's preview use them:
 * the portrait size, the swap for a phone that reads its sensor sideways, the mirror of the front
 * camera, one camera at a time (a flip lets go of the first when the phone cannot open two), the
 * same messages when it is refused or missing, and the buttons that turn each off.
 *
 * Everything the page opened is stopped in `stop`, which also runs when `enabled` turns false and
 * when the page goes: the light of a camera never stays on for a screen that has none.
 */
export function useLiveCamera({ enabled, cast, onError }: LiveCameraOptions) {
  const t = useTranslations('Swipe.live');
  const tRef = useRef(t);
  const castRef = useRef(cast);
  const errorRef = useRef(onError);
  useEffect(() => {
    tRef.current = t;
    castRef.current = cast;
    errorRef.current = onError;
  });

  const [ready, setReady] = useState(false);
  const [facingMode, setFacingMode] = useState<'user' | 'environment'>('user');
  const [switching, setSwitching] = useState(false);
  const [micMuted, setMicMuted] = useState(false);
  const [camOff, setCamOff] = useState(false);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const mediaRef = useRef<MediaStream | null>(null);
  /** This phone reads the sides of the picture the other way round: every camera opens so. */
  const sidesSwappedRef = useRef(false);
  /** Asked once per visit: a camera that stays horizontal is not opened again and again. */
  const uprightAskedRef = useRef(false);
  const settleRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const askUprightRef = useRef<() => void>(() => undefined);
  const camOffRef = useRef(false);
  /** The person's own choice. The camera can also be off because it was lost: see `camOffRef`. */
  const hostOffRef = useRef(false);
  /** The camera a flip replaces, until the broadcast lets it go: the camera button acts on it too. */
  const outgoingRef = useRef<MediaStreamTrack[]>([]);
  const micOffRef = useRef(false);
  const unmountedRef = useRef(false);
  /** Each `stop` is a new one: an opening that began before it must not keep what it gets. */
  const epochRef = useRef(0);
  const facingRef = useRef(facingMode);
  const switchingRef = useRef(false);
  useEffect(() => {
    facingRef.current = facingMode;
  }, [facingMode]);

  /** Stops every track the page opened, now, and forgets them. */
  const stop = useCallback(() => {
    epochRef.current += 1;
    clearTimeout(settleRef.current);
    // Leaving in the middle of a flip: the old camera is not in the stream any more.
    for (const track of outgoingRef.current) track.stop();
    outgoingRef.current = [];
    const stream = mediaRef.current;
    mediaRef.current = null;
    if (stream) for (const track of stream.getTracks()) track.stop();
    if (videoRef.current) videoRef.current.srcObject = null;
    uprightAskedRef.current = false;
    sidesSwappedRef.current = false;
    camOffRef.current = false;
    hostOffRef.current = false;
    micOffRef.current = false;
    if (!unmountedRef.current) {
      setReady(false);
      setCamOff(false);
      setMicMuted(false);
      setFacingMode('user');
    }
  }, []);

  useEffect(() => {
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
      stop();
    };
  }, [stop]);

  // Acquire camera + mic once something asks for them.
  useEffect(() => {
    if (!enabled || mediaRef.current) return;
    const abort = new AbortController();
    const epoch = epochRef.current;
    async function initCamera() {
      if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
        errorRef.current(tRef.current('errors.noCamera'));
        return;
      }
      try {
        const local = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: 'user', ...LIVE_CAMERA },
          audio: true,
        });
        if (abort.signal.aborted || unmountedRef.current || epoch !== epochRef.current) {
          for (const track of local.getTracks()) track.stop();
          return;
        }
        mediaRef.current = local;
        if (videoRef.current) videoRef.current.srcObject = local;
        setReady(true);
      } catch {
        if (!abort.signal.aborted && !unmountedRef.current) {
          errorRef.current(tRef.current('errors.cameraDenied'));
        }
      }
    }
    void initCamera();
    return () => {
      abort.abort();
    };
  }, [enabled]);

  // Nothing asks for it any more: the camera and the microphone go at once.
  useEffect(() => {
    if (!enabled) stop();
  }, [enabled, stop]);

  /** The element the picture is drawn in: it shows the camera as soon as it exists. */
  const bindVideo = useCallback((element: HTMLVideoElement | null) => {
    videoRef.current = element;
    if (element && mediaRef.current) {
      element.srcObject = mediaRef.current;
      void element.play?.()?.catch(() => undefined);
    }
  }, []);

  async function openCamera(facing: 'user' | 'environment'): Promise<MediaStreamTrack> {
    const size = sidesSwappedRef.current ? LIVE_CAMERA_SWAPPED : LIVE_CAMERA;
    const fresh = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: facing }, ...size },
      audio: false,
    });
    const track = fresh.getVideoTracks()[0];
    if (!track) {
      for (const item of fresh.getTracks()) item.stop();
      throw new Error('The camera gave no video track');
    }
    return track;
  }

  function setBusy(busy: boolean) {
    switchingRef.current = busy;
    if (!unmountedRef.current) setSwitching(busy);
  }

  async function flip() {
    const current = mediaRef.current;
    if (
      !current ||
      switchingRef.current ||
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices?.getUserMedia
    ) {
      return;
    }
    const previousFacing = facingRef.current;
    const nextFacing = previousFacing === 'user' ? 'environment' : 'user';
    const before = current.getVideoTracks()[0];
    // A camera that was lost: the new one starts on, unless the person had turned it off.
    const lost = !before || before.readyState === 'ended';
    const shownDevice = before?.getSettings?.().deviceId;
    setBusy(true);
    errorRef.current(null);
    try {
      // Many phones open one camera at a time: if the second cannot start, free the first.
      const result = await switchTrack({
        open: () => openCamera(nextFacing),
        release: () => {
          for (const old of current.getVideoTracks()) old.stop();
        },
        restore: () => openCamera(previousFacing),
      });
      if (unmountedRef.current || mediaRef.current !== current) {
        result.track?.stop();
        return;
      }
      if (!result.track) {
        // The old camera was stopped to free the device and none came back: say the camera is off,
        // so the button can open it again, instead of showing a dead one as on.
        if (result.released) setCameraOff(true);
        errorRef.current(tRef.current('errors.flipFailed'));
        return;
      }
      if (lost) setCameraOff(hostOffRef.current);
      const installed = await installVideoTrack(current, result.track);
      if (!installed) return;
      if (result.restored) errorRef.current(tRef.current('errors.flipFailed'));
      // A computer with one webcam answers with the same one: it is still the front camera.
      else if (!shownDevice || result.track.getSettings?.().deviceId !== shownDevice) {
        setFacingMode(nextFacing);
      }
    } catch (error) {
      reportBrowserError(error);
      errorRef.current(tRef.current('errors.flipFailed'));
    } finally {
      setBusy(false);
    }
  }

  /** Puts a new camera track in the broadcast and in the preview; false when the room went away. */
  async function installVideoTrack(
    current: MediaStream,
    newTrack: MediaStreamTrack,
  ): Promise<boolean> {
    if (unmountedRef.current || mediaRef.current !== current) {
      newTrack.stop();
      return false;
    }
    newTrack.enabled = !camOffRef.current;

    // In the stream first: a room opened meanwhile (a lost connection) publishes the new one.
    const replaced = current.getVideoTracks();
    for (const old of replaced) current.removeTrack(old);
    current.addTrack(newTrack);
    outgoingRef.current = replaced;

    await castRef.current()?.replaceVideo(newTrack).catch(reportBrowserError);
    // LiveKit wrote it from its own mute, which is behind while the room is being restarted.
    newTrack.enabled = !camOffRef.current;
    outgoingRef.current = [];

    for (const old of replaced) old.stop();
    if (unmountedRef.current || mediaRef.current !== current) {
      newTrack.stop();
      return false;
    }

    if (videoRef.current) {
      // Let go first: the same stream set again would keep the size of the old picture.
      videoRef.current.srcObject = null;
      videoRef.current.srcObject = current;
      void videoRef.current.play?.()?.catch(() => undefined);
    }
    return true;
  }

  /**
   * Some phones read the size asked for in the sensor's terms: held upright, they answer a
   * vertical request with a horizontal picture. The camera is opened again with the sides
   * swapped, once; changing the open track instead leaves the picture small, in its old shape.
   *
   * Decided on what is there after a moment: while a phone is being turned, its window and its
   * picture change one after the other, and in between any camera looks horizontal.
   */
  function keepUpright() {
    clearTimeout(settleRef.current);
    if (uprightAskedRef.current) return;
    settleRef.current = setTimeout(() => askUprightRef.current(), UPRIGHT_SETTLE_MS);
  }

  function askUpright() {
    const video = videoRef.current;
    if (!video || uprightAskedRef.current || switchingRef.current || unmountedRef.current) return;
    const { videoWidth, videoHeight } = video;
    if (needsSwap(videoWidth, videoHeight, window.innerWidth, window.innerHeight)) {
      void openUpright();
    }
  }

  async function openUpright() {
    const current = mediaRef.current;
    if (!current || !navigator.mediaDevices?.getUserMedia) return;
    uprightAskedRef.current = true;
    sidesSwappedRef.current = true;
    setBusy(true);
    // One phone, one camera: the first is let go before it is asked again.
    for (const old of current.getVideoTracks()) old.stop();
    try {
      // Refused with the sides swapped: as it was, which fills the screen all the same.
      const track = await openCamera(facingRef.current).catch(() => {
        sidesSwappedRef.current = false;
        return openCamera(facingRef.current);
      });
      if (unmountedRef.current || mediaRef.current !== current) {
        track.stop();
        return;
      }
      await installVideoTrack(current, track);
    } catch (error) {
      reportBrowserError(error);
      setCameraOff(true);
      errorRef.current(tRef.current('errors.cameraDenied'));
    } finally {
      setBusy(false);
    }
  }

  // The wait ends in a later render than it began in: it reads that one's state.
  useEffect(() => {
    askUprightRef.current = askUpright;
  });

  function setCameraOff(off: boolean) {
    camOffRef.current = off;
    setCamOff(off);
    const cameras = [...(mediaRef.current?.getVideoTracks() ?? []), ...outgoingRef.current];
    for (const track of cameras) track.enabled = !off;
    void castRef.current()?.applyOff().catch(reportBrowserError);
  }

  /** Turning the camera on after it was lost (a failed flip): open it again. */
  async function reopen() {
    const current = mediaRef.current;
    if (!current || switchingRef.current || !navigator.mediaDevices?.getUserMedia) return;
    setBusy(true);
    errorRef.current(null);
    try {
      const track = await openCamera(facingRef.current);
      if (unmountedRef.current || mediaRef.current !== current) {
        track.stop();
        return;
      }
      hostOffRef.current = false;
      setCameraOff(false);
      if (!(await installVideoTrack(current, track))) return;
    } catch (error) {
      reportBrowserError(error);
      setCameraOff(true);
      errorRef.current(tRef.current('errors.cameraDenied'));
    } finally {
      setBusy(false);
    }
  }

  function toggleMic() {
    const next = !micMuted;
    micOffRef.current = next;
    setMicMuted(next);
    for (const track of mediaRef.current?.getAudioTracks() ?? []) track.enabled = !next;
    void castRef.current()?.applyOff().catch(reportBrowserError);
  }

  function toggleCam() {
    const next = !camOff;
    const tracks = mediaRef.current?.getVideoTracks() ?? [];
    const dead = tracks.every((track) => track.readyState === 'ended');
    if (!next && dead) {
      void reopen();
      return;
    }
    hostOffRef.current = next;
    setCameraOff(next);
  }

  return {
    ready,
    facingMode,
    switching,
    micMuted,
    camOff,
    videoRef,
    mediaRef,
    camOffRef,
    micOffRef,
    bindVideo,
    keepUpright,
    flip,
    reopen,
    toggleMic,
    toggleCam,
    stop,
  };
}

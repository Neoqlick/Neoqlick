import { useTranslations } from 'next-intl';
import { useCallback, useEffect, useRef, useState } from 'react';
import { reportBrowserError } from '@/components/layout/ErrorReporter';
import { needsSwap, UPRIGHT_SETTLE_MS } from '@/lib/live-layer';
import {
  createLookPipeline,
  looksSupported,
  readStoredLook,
  storeLook,
  type Look,
  type LookPipeline,
} from '@/lib/live-looks';
import { switchTrack } from '@/lib/media-switch';
import { LIVE_CAMERA, LIVE_CAMERA_SWAPPED } from '@/lib/swipe-live';

/** Read again each time it is asked: a camera can end while an await is pending. */
const hasEnded = (track: MediaStreamTrack) => track.readyState === 'ended';

/** The longest a change of camera waits for the broadcast to answer before the next one goes on. */
const REPLACE_LIMIT_MS = 5_000;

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
 * With a look on, the camera is drawn through it and what is published is the output. The raw
 * camera is kept apart (`rawRef`) and everything about the camera itself (the flip, the upright
 * swap, a reopening, a lost camera, `stop`) acts on it; `mediaRef` is the stream that is shown and
 * published (the raw video, or the output with a look). Without a look nothing of this exists.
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
  /** What is shown and published: the microphone, and the camera or, with a look, its output. */
  const mediaRef = useRef<MediaStream | null>(null);
  /** The real camera, always: the one the light belongs to. */
  const rawRef = useRef<MediaStreamTrack | null>(null);
  const pipelineRef = useRef<LookPipeline | null>(null);
  /** Which of the two the stream and the broadcast hold now. */
  const publishedRef = useRef<'raw' | 'output'>('raw');
  /** The look that was asked for last: what the broadcast must end up with. */
  const wantRef = useRef<Look>('NONE');
  const visibleRef = useRef(true);
  const endedOffRef = useRef<() => void>(() => undefined);
  /** Every change of what is published goes one after the other: the last asked is the last done. */
  const queueRef = useRef<Promise<unknown>>(Promise.resolve());
  /** New cameras that wait in the queue: in no other reference yet, so `stop` must find them. */
  const waitingRef = useRef<Set<MediaStreamTrack>>(new Set());
  const [look, setLookState] = useState<Look>('NONE');
  /** Asked when the camera opens, not on every page that has the hook: a viewer never needs it. */
  const [looksAvailable, setLooksAvailable] = useState(false);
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
    // A camera a flip opened that is still waiting its turn: its light goes with the rest.
    for (const track of waitingRef.current) track.stop();
    waitingRef.current.clear();
    // What was queued belongs to the screen that went: a job that never answers blocks no other.
    queueRef.current = Promise.resolve();
    const stream = mediaRef.current;
    mediaRef.current = null;
    if (stream) for (const track of stream.getTracks()) track.stop();
    // The real camera, also when what was published is the output.
    if (rawRef.current && !stream?.getTracks().includes(rawRef.current)) rawRef.current.stop();
    rawRef.current = null;
    endedOffRef.current();
    pipelineRef.current?.dispose();
    pipelineRef.current = null;
    publishedRef.current = 'raw';
    wantRef.current = 'NONE';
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
      setLookState('NONE');
      setLooksAvailable(false);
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
        rawRef.current = local.getVideoTracks()[0] ?? null;
        if (videoRef.current) videoRef.current.srcObject = local;
        setReady(true);
        // The look of last time, if this browser can: the preview shows it before anybody goes live.
        const canLook = looksSupported();
        setLooksAvailable(canLook);
        if (canLook) {
          const saved = readStoredLook();
          if (saved !== 'NONE') {
            wantRef.current = saved;
            setLookState(saved);
            void exclusive(() => reconcile(epoch));
          }
        }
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

  /** Lets go of the camera: what is published, and the real one when that is the output. */
  function stopCameras(current: MediaStream) {
    // With a look the published track is the pipeline's output, which does not come back: only the
    // real camera is let go, and the output goes on until the new camera is in the pipeline.
    if (publishedRef.current === 'output') {
      rawRef.current?.stop();
      return;
    }
    const published = current.getVideoTracks();
    for (const old of published) old.stop();
    if (rawRef.current && !published.includes(rawRef.current)) rawRef.current.stop();
  }

  function setBusy(busy: boolean) {
    switchingRef.current = busy;
    if (!unmountedRef.current) setSwitching(busy);
    // The old camera ended while it was being changed: say so now, if it is still the one.
    if (
      !busy &&
      !unmountedRef.current &&
      pipelineRef.current &&
      rawRef.current?.readyState === 'ended'
    ) {
      hostOffRef.current = false;
      setCameraOff(true);
    }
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
    const before = rawRef.current ?? current.getVideoTracks()[0];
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
          stopCameras(current);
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

  /**
   * Puts a new camera track in the broadcast and in the preview; false when the room went away.
   * With a look on the new camera goes into the pipeline and the broadcast is not touched.
   */
  function installVideoTrack(current: MediaStream, newTrack: MediaStreamTrack): Promise<boolean> {
    waitingRef.current.add(newTrack);
    const queuedIn = epochRef.current;
    return exclusive(async () => {
      // `stop` already stopped it if it ran meanwhile; if not, the track is the camera's now.
      if (
        !waitingRef.current.delete(newTrack) ||
        unmountedRef.current ||
        mediaRef.current !== current
      ) {
        newTrack.stop();
        return false;
      }
      newTrack.enabled = !camOffRef.current;
      const oldRaw = rawRef.current;
      rawRef.current = newTrack;
      const pipeline = pipelineRef.current;
      if (pipeline) {
        pipeline.setSource(newTrack);
        watchRaw(newTrack);
      }

      let replaced: MediaStreamTrack[] = [];
      if (publishedRef.current === 'raw') {
        // In the stream first: a room opened meanwhile (a lost connection) publishes the new one.
        replaced = current.getVideoTracks();
        for (const old of replaced) current.removeTrack(old);
        current.addTrack(newTrack);
        outgoingRef.current = replaced;

        await limited(castRef.current()?.replaceVideo(newTrack));
        // LiveKit wrote it from its own mute, which is behind while the room is being restarted.
        newTrack.enabled = !camOffRef.current;
        outgoingRef.current = [];
      }

      for (const old of replaced) old.stop();
      if (oldRaw && oldRaw.readyState !== 'ended' && !replaced.includes(oldRaw)) oldRaw.stop();
      if (unmountedRef.current || mediaRef.current !== current) {
        newTrack.stop();
        return false;
      }

      if (publishedRef.current === 'raw' && videoRef.current) {
        // Let go first: the same stream set again would keep the size of the old picture.
        videoRef.current.srcObject = null;
        videoRef.current.srcObject = current;
        void videoRef.current.play?.()?.catch(() => undefined);
      }
      // A look asked for while the camera was being changed is made now that there is one.
      await reconcile(queuedIn);
      return true;
    });
  }

  /** A change that never answers must not block the ones after it. */
  async function limited(work: Promise<void> | undefined) {
    if (!work) return;
    const timers: ReturnType<typeof setTimeout>[] = [];
    const late = new Promise<void>((resolve) => {
      timers.push(
        setTimeout(() => {
          reportBrowserError(new Error('The broadcast did not answer a change of camera'));
          resolve();
        }, REPLACE_LIMIT_MS),
      );
    });
    try {
      await Promise.race([work.catch(reportBrowserError), late]);
    } finally {
      for (const timer of timers) clearTimeout(timer);
    }
  }

  /** Runs one change of what is published after the one before it. */
  function exclusive<T>(job: () => Promise<T>): Promise<T> {
    const run = queueRef.current.then(job, job);
    queueRef.current = run.catch(() => undefined);
    return run;
  }

  /** The real camera ended (unplugged, taken by another app): the camera is off on the page. */
  function watchRaw(track: MediaStreamTrack) {
    endedOffRef.current();
    const onEnded = () => {
      // While a camera is being changed the old one ends on purpose: `setBusy` checks at the end.
      if (rawRef.current !== track || unmountedRef.current || switchingRef.current) return;
      hostOffRef.current = false;
      setCameraOff(true);
    };
    track.addEventListener?.('ended', onEnded);
    endedOffRef.current = () => {
      track.removeEventListener?.('ended', onEnded);
      endedOffRef.current = () => undefined;
    };
  }

  /** Shows and publishes one of the two video tracks, if it is not what is there already. */
  async function publish(current: MediaStream, track: MediaStreamTrack, which: 'raw' | 'output') {
    if (publishedRef.current === which && current.getVideoTracks()[0] === track) return;
    track.enabled = !camOffRef.current;
    const replaced = current.getVideoTracks();
    for (const old of replaced) current.removeTrack(old);
    current.addTrack(track);
    publishedRef.current = which;
    // Neither is stopped: the raw one is the camera's, the output is the pipeline's.
    await limited(castRef.current()?.replaceVideo(track));
    // The screen went, or a new camera is open, while the broadcast answered: touch nothing.
    if (unmountedRef.current || mediaRef.current !== current) return;
    track.enabled = !camOffRef.current;
    if (videoRef.current) {
      videoRef.current.srcObject = null;
      videoRef.current.srcObject = current;
      void videoRef.current.play?.()?.catch(() => undefined);
    }
  }

  /**
   * Makes what is published what was asked for last: the raw camera for "None" and while the page
   * is hidden, the output otherwise. Always run in `exclusive`, and reads the wish when it runs, so
   * two quick changes end in the second.
   */
  async function reconcile(queuedIn: number) {
    // Queued before a `stop`: what is there now belongs to another screen.
    if (queuedIn !== epochRef.current) return;
    const current = mediaRef.current;
    const raw = rawRef.current;
    if (!current || !raw || unmountedRef.current) return;
    const want = wantRef.current;
    // A camera that went away (a flip is opening another): the install reconciles again after it.
    if (raw.readyState === 'ended') return;
    const showing = want !== 'NONE' && visibleRef.current;

    if (want !== 'NONE' && !pipelineRef.current && showing) {
      const epoch = queuedIn;
      try {
        const made = await createLookPipeline(raw, want, () => {
          // A notice of a pipeline of an older screen says nothing about this one.
          if (epoch === epochRef.current) dropLook();
        });
        if (epoch !== epochRef.current || unmountedRef.current || rawRef.current !== raw) {
          made.dispose();
          return;
        }
        made.output.enabled = !camOffRef.current;
        pipelineRef.current = made;
        watchRaw(raw);
      } catch {
        // Not supported after all, or the camera was slow: quietly the raw camera. If the page was
        // closed, flipped or hidden meanwhile, the failure says nothing about the look: it stays
        // asked for and the next reconcile tries again.
        const same =
          epoch === epochRef.current &&
          !unmountedRef.current &&
          rawRef.current === raw &&
          !hasEnded(raw) &&
          visibleRef.current;
        if (same) {
          wantRef.current = 'NONE';
          setLookState('NONE');
          storeLook('NONE');
        }
      }
    }
    // The screen went, or opened again, while the creation was pending: nothing here is its own.
    const stale = () =>
      queuedIn !== epochRef.current || unmountedRef.current || mediaRef.current !== current;
    if (stale()) return;
    const pipeline = pipelineRef.current;
    if (pipeline && wantRef.current !== 'NONE') {
      pipeline.setLook(wantRef.current);
      pipeline.setPaused(!visibleRef.current);
    }
    if (pipeline && wantRef.current !== 'NONE' && visibleRef.current) {
      await publish(current, pipeline.output, 'output');
    } else {
      await publish(current, rawRef.current ?? raw, 'raw');
    }
    if (stale()) return;
    if (wantRef.current === 'NONE' && pipelineRef.current) {
      endedOffRef.current();
      pipelineRef.current.dispose();
      pipelineRef.current = null;
    }
  }

  /** Reconciles after what is queued, for the screen that asks now. */
  function queueReconcile() {
    const queuedIn = epochRef.current;
    return exclusive(() => reconcile(queuedIn));
  }

  /** The look costs too much or its graphics were lost: back to the raw camera, no message. */
  function dropLook() {
    wantRef.current = 'NONE';
    if (!unmountedRef.current) setLookState('NONE');
    storeLook('NONE');
    void queueReconcile();
  }

  function chooseLook(next: Look) {
    if (!mediaRef.current || (next !== 'NONE' && !looksSupported())) return;
    wantRef.current = next;
    setLookState(next);
    storeLook(next);
    void queueReconcile();
  }

  // A hidden page publishes the raw camera (a computer keeps sending from a hidden tab, and a
  // frozen filtered picture would be seen by everybody); the output comes back with the page.
  useEffect(() => {
    if (look === 'NONE') return undefined;
    const change = () => {
      visibleRef.current = document.visibilityState !== 'hidden';
      pipelineRef.current?.setPaused(!visibleRef.current);
      void queueReconcile();
    };
    change();
    document.addEventListener('visibilitychange', change);
    return () => document.removeEventListener('visibilitychange', change);
  }, [look]);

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
    stopCameras(current);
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
    const cameras = [
      ...(mediaRef.current?.getVideoTracks() ?? []),
      ...outgoingRef.current,
      ...(rawRef.current ? [rawRef.current] : []),
      ...(pipelineRef.current ? [pipelineRef.current.output] : []),
    ];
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
    const raw = rawRef.current;
    const dead = !raw || raw.readyState === 'ended';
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
    look,
    looksAvailable,
    setLook: chooseLook,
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

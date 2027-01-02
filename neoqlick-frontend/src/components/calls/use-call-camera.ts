'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { reportBrowserError } from '@/components/layout/ErrorReporter';
import type { LiveSource } from '@/lib/live-media';
import { switchTrack } from '@/lib/media-switch';
import { isCoarsePointer, reacquireTrack, VIDEO_CONSTRAINTS } from '@/lib/relay-media';

/** What the call sends of the page's own: its microphone, and its camera when it has one. */
export type CallCast = {
  replaceVideo: (track: MediaStreamTrack) => Promise<void>;
  replaceAudio: (track: MediaStreamTrack) => Promise<void>;
  applyOff: () => Promise<void>;
};

/**
 * `idle`: nothing asked yet. `opening`: the browser is asking. `ready`: there is a microphone (and
 * a camera, unless `camera` says it is missing). `blocked`: no microphone, so no call. `closed`:
 * `stop` was called: it stays so, and nothing opens by itself again; only an explicit `open(true)`
 * leaves it.
 */
export type CameraStatus = 'idle' | 'opening' | 'ready' | 'blocked' | 'closed';

/** Why there is no picture from this page: never given, or given and then taken away. */
export type CameraNotice = 'noCamera' | 'interrupted' | null;

const AUDIO: MediaTrackConstraints = {
  echoCancellation: true,
  noiseSuppression: true,
  autoGainControl: true,
  channelCount: 1,
};

/** Only a camera that says it faces away is mirrored no more: a webcam or a front camera is. */
const facingOf = (track: MediaStreamTrack | undefined): 'user' | 'environment' =>
  track?.getSettings?.().facingMode === 'environment' ? 'environment' : 'user';

type Options = {
  /** The call to send to: its `current` is the room once there is one. */
  cast: RefObject<CallCast | null>;
  /** The camera came back after the call began without one: the room must be joined again. */
  onCameraAdded: () => void;
};

/**
 * The page's own camera and microphone for a call. Opened once `open` is called (the call page
 * asks on load); everything it opens is stopped by `stop`, which also runs when the page goes, so
 * the light of a camera never stays on. A camera that is denied or missing leaves the call in audio
 * only, with a way to try it again; a camera that an interruption (a phone call, the lock screen)
 * takes away is opened again by itself when the page is seen, and by a button when that fails.
 * Turning the camera or the microphone off mutes the track in the room (`applyOff`), never only
 * `enabled`.
 */
export function useCallCamera({ cast, onCameraAdded }: Options) {
  const [status, setStatus] = useState<CameraStatus>('idle');
  const [notice, setNotice] = useState<CameraNotice>(null);
  /** The microphone was taken away and could not be had again: a notice of its own. */
  const [micStopped, setMicStopped] = useState(false);
  const [micOn, setMicOn] = useState(true);
  const [camOn, setCamOn] = useState(true);
  const [hasVideo, setHasVideo] = useState(false);
  const [facing, setFacing] = useState<'user' | 'environment'>('user');
  const [busy, setBusy] = useState(false);
  const [cameras, setCameras] = useState<MediaDeviceInfo[]>([]);
  const [microphones, setMicrophones] = useState<MediaDeviceInfo[]>([]);
  const [cameraId, setCameraId] = useState('');
  const [microphoneId, setMicrophoneId] = useState('');

  const streamRef = useRef<MediaStream | null>(null);
  const videoElement = useRef<HTMLVideoElement | null>(null);
  const micOff = useRef(false);
  const camOff = useRef(false);
  const addedRef = useRef(onCameraAdded);
  const unmounted = useRef(false);
  const opening = useRef(false);
  /** `stop` was called and nothing has asked for a new start since. */
  const closed = useRef(false);
  /** Each `stop` is a new epoch: an opening that began before it must keep nothing. */
  const epoch = useRef(0);
  useEffect(() => {
    addedRef.current = onCameraAdded;
  });

  const show = useCallback(() => {
    const element = videoElement.current;
    if (!element) return;
    if (element.srcObject !== streamRef.current) element.srcObject = streamRef.current;
    void element.play?.()?.catch(() => undefined);
  }, []);

  /** The element the page's own picture is drawn in. */
  const bindVideo = useCallback(
    (element: HTMLVideoElement | null) => {
      videoElement.current = element;
      if (element && streamRef.current) show();
    },
    [show],
  );

  const refreshDevices = useCallback(async () => {
    try {
      const devices = (await navigator.mediaDevices?.enumerateDevices?.()) ?? [];
      if (unmounted.current) return;
      setCameras(devices.filter((device) => device.kind === 'videoinput'));
      setMicrophones(devices.filter((device) => device.kind === 'audioinput'));
    } catch {
      // No list: the person has the camera they have.
    }
  }, []);

  /** Stops everything this hook opened, now. */
  const stop = useCallback(() => {
    epoch.current += 1;
    const stream = streamRef.current;
    streamRef.current = null;
    if (stream) for (const track of stream.getTracks()) track.stop();
    if (videoElement.current) videoElement.current.srcObject = null;
    opening.current = false;
    closed.current = true;
    if (!unmounted.current) {
      setStatus('closed');
      setHasVideo(false);
    }
  }, []);

  useEffect(() => {
    unmounted.current = false;
    closed.current = false;
    return () => {
      unmounted.current = true;
      stop();
    };
  }, [stop]);

  /** Applies what the person turned off to the tracks, and to the room. */
  const applyOff = useCallback(() => {
    for (const track of streamRef.current?.getAudioTracks() ?? []) track.enabled = !micOff.current;
    for (const track of streamRef.current?.getVideoTracks() ?? []) track.enabled = !camOff.current;
    void cast.current?.applyOff().catch(reportBrowserError);
  }, [cast]);

  /**
   * Camera and microphone, or the microphone alone when the camera cannot be had. After `stop` it
   * does nothing unless `explicit` says the person asked for it again.
   */
  const open = useCallback(
    async (explicit = false) => {
      if (closed.current && !explicit) return;
      if (opening.current || streamRef.current) return;
      closed.current = false;
      if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
        setStatus('blocked');
        return;
      }
      opening.current = true;
      const mine = epoch.current;
      setStatus('opening');
      setNotice(null);
      let stream: MediaStream | null = null;
      let withoutCamera = false;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { ...VIDEO_CONSTRAINTS, facingMode: 'user' },
          audio: AUDIO,
        });
      } catch {
        try {
          // The camera was refused or is missing: the call can still be heard.
          stream = await navigator.mediaDevices.getUserMedia({ audio: AUDIO, video: false });
          withoutCamera = true;
        } catch {
          stream = null;
        }
      }
      opening.current = false;
      if (!stream || unmounted.current || mine !== epoch.current) {
        for (const track of stream?.getTracks() ?? []) track.stop();
        if (!unmounted.current && mine === epoch.current) setStatus('blocked');
        return;
      }
      streamRef.current = stream;
      const video = stream.getVideoTracks()[0];
      setHasVideo(Boolean(video));
      setNotice(withoutCamera ? 'noCamera' : null);
      setCameraId(video?.getSettings?.().deviceId ?? '');
      setFacing(facingOf(video));
      setMicrophoneId(stream.getAudioTracks()[0]?.getSettings?.().deviceId ?? '');
      setStatus('ready');
      show();
      void refreshDevices();
    },
    [refreshDevices, show],
  );

  /** The call sends these: its tracks are this page's, and the room never stops them. */
  const source = useMemo<LiveSource>(
    () => ({
      tracks: () => streamRef.current?.getTracks() ?? [],
      isOff: (kind) => (kind === 'video' ? camOff.current : micOff.current),
    }),
    [],
  );

  function toggleMic() {
    micOff.current = !micOff.current;
    setMicOn(!micOff.current);
    applyOff();
  }

  function toggleCam() {
    const video = streamRef.current?.getVideoTracks()[0];
    if (!video || video.readyState === 'ended') {
      void retryCamera();
      return;
    }
    camOff.current = !camOff.current;
    setCamOn(!camOff.current);
    applyOff();
  }

  /** Puts a new video track in the stream and the room, in place of the old one. */
  async function installVideo(
    track: MediaStreamTrack,
    mine: number,
    hint?: 'user' | 'environment',
  ): Promise<boolean> {
    const stream = streamRef.current;
    if (!stream || unmounted.current || mine !== epoch.current) {
      track.stop();
      return false;
    }
    track.enabled = !camOff.current;
    const old = stream.getVideoTracks();
    for (const previous of old) stream.removeTrack(previous);
    stream.addTrack(track);
    await cast.current?.replaceVideo(track).catch(reportBrowserError);
    // LiveKit writes `enabled` from its own mute: the person's choice is put back.
    track.enabled = !camOff.current;
    for (const previous of old) previous.stop();
    if (videoElement.current) {
      // Let go first: the same stream set again would keep the size of the old picture.
      videoElement.current.srcObject = null;
      show();
    }
    setCameraId(track.getSettings?.().deviceId ?? '');
    // A camera that does not say which way it faces is the one that was asked for.
    setFacing(track.getSettings?.().facingMode ? facingOf(track) : (hint ?? facing));
    return true;
  }

  /** Another camera by its facing (front and back) or by its device. */
  async function openCamera(choice: { facing?: 'user' | 'environment'; deviceId?: string }) {
    const fresh = await navigator.mediaDevices.getUserMedia({
      video: {
        ...VIDEO_CONSTRAINTS,
        ...(choice.deviceId
          ? { deviceId: { exact: choice.deviceId } }
          : { facingMode: { ideal: choice.facing ?? 'user' } }),
      },
      audio: false,
    });
    const track = fresh.getVideoTracks()[0];
    if (!track) {
      for (const item of fresh.getTracks()) item.stop();
      throw new Error('The camera gave no video track');
    }
    return track;
  }

  /** A camera the phone can only open one at a time: the old one is let go of when it is busy. */
  async function changeCamera(choice: { facing?: 'user' | 'environment'; deviceId?: string }) {
    const stream = streamRef.current;
    if (!stream || busy || !stream.getVideoTracks()[0]) return;
    setBusy(true);
    const before = facing;
    const mine = epoch.current;
    try {
      const result = await switchTrack({
        open: () => openCamera(choice),
        release: () => {
          for (const old of stream.getVideoTracks()) old.stop();
        },
        restore: () => openCamera({ facing: before }),
      });
      if (!result.track) return;
      await installVideo(result.track, mine, result.restored ? before : choice.facing);
    } catch (error) {
      reportBrowserError(error);
    } finally {
      if (!unmounted.current) setBusy(false);
    }
  }

  const flip = () => changeCamera({ facing: facing === 'user' ? 'environment' : 'user' });
  const selectCamera = (deviceId: string) => changeCamera({ deviceId });

  /** Puts a new microphone track in the stream and the room, in place of the old one. */
  async function installAudio(track: MediaStreamTrack, mine: number): Promise<boolean> {
    const stream = streamRef.current;
    if (!stream || unmounted.current || mine !== epoch.current) {
      track.stop();
      return false;
    }
    track.enabled = !micOff.current;
    const old = stream.getAudioTracks();
    for (const previous of old) stream.removeTrack(previous);
    stream.addTrack(track);
    await cast.current?.replaceAudio(track).catch(reportBrowserError);
    track.enabled = !micOff.current;
    for (const previous of old) previous.stop();
    setMicrophoneId(track.getSettings?.().deviceId ?? '');
    return true;
  }

  async function selectMicrophone(deviceId: string) {
    const stream = streamRef.current;
    if (!stream || busy) return;
    setBusy(true);
    const mine = epoch.current;
    try {
      const fresh = await navigator.mediaDevices.getUserMedia({
        audio: { ...AUDIO, deviceId: { exact: deviceId } },
        video: false,
      });
      const track = fresh.getAudioTracks()[0];
      if (!track) {
        for (const item of fresh.getTracks()) item.stop();
        return;
      }
      await installAudio(track, mine);
    } catch (error) {
      reportBrowserError(error);
    } finally {
      if (!unmounted.current) setBusy(false);
    }
  }

  /** The microphone again: the system took it away (a call, the lock screen, a device unplugged). */
  async function retryMicrophone() {
    if (!streamRef.current || busy) return;
    setBusy(true);
    const mine = epoch.current;
    try {
      const track = await reacquireTrack('audio', microphoneId || undefined);
      if (!track) {
        if (mine === epoch.current && !unmounted.current) setMicStopped(true);
        return;
      }
      if ((await installAudio(track, mine)) && !unmounted.current) setMicStopped(false);
    } finally {
      if (!unmounted.current) setBusy(false);
    }
  }

  /** The camera again: it was denied, or taken away by an interruption. */
  async function retryCamera(options: { automatic?: boolean } = {}) {
    const stream = streamRef.current;
    if (!stream || busy) return;
    setBusy(true);
    const mine = epoch.current;
    try {
      const track = await reacquireTrack('video', cameraId || undefined);
      // Stopped meanwhile (a hang-up, the page going): what was opened is let go of, never kept.
      if (!track || unmounted.current || mine !== epoch.current || streamRef.current !== stream) {
        track?.stop();
        if (track === null && mine === epoch.current && !unmounted.current) {
          setNotice(hasVideo ? 'interrupted' : 'noCamera');
        }
        return;
      }
      // Only a tap turns the camera on: what the page does by itself restores what the person had.
      if (!options.automatic) {
        camOff.current = false;
        setCamOn(true);
      }
      if (hasVideo) {
        await installVideo(track, mine);
      } else {
        // The call began with no camera: it was never published, so the room is joined again.
        stream.addTrack(track);
        setHasVideo(true);
        setFacing(facingOf(track));
        show();
        void refreshDevices();
        addedRef.current();
      }
      setNotice(null);
    } finally {
      if (!unmounted.current) setBusy(false);
    }
  }

  // An interruption takes the camera away (`ended`), and the page is seen again: open it again.
  useEffect(() => {
    if (status !== 'ready') return;
    const watched = new Map<MediaStreamTrack, () => void>();
    const lost = (track: MediaStreamTrack) => () => {
      if (unmounted.current || streamRef.current === null) return;
      // A track this page replaced is not a loss.
      if (!streamRef.current.getTracks().includes(track)) return;
      const video = track.kind === 'video';
      if (video) setNotice('interrupted');
      else setMicStopped(true);
      if (document.visibilityState === 'visible') {
        void (video ? retryCamera({ automatic: true }) : retryMicrophone());
      }
    };
    const scan = () => {
      for (const track of streamRef.current?.getTracks() ?? []) {
        if (watched.has(track)) continue;
        const onEnded = lost(track);
        track.addEventListener('ended', onEnded);
        watched.set(track, () => track.removeEventListener('ended', onEnded));
      }
    };
    scan();
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return;
      scan();
      const video = streamRef.current?.getVideoTracks()[0];
      if (hasVideo && video && video.readyState === 'ended') void retryCamera({ automatic: true });
      const audio = streamRef.current?.getAudioTracks()[0];
      if (audio && audio.readyState === 'ended') void retryMicrophone();
      show();
    };
    document.addEventListener('visibilitychange', onVisible);
    const timer = setInterval(scan, 3_000);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      clearInterval(timer);
      for (const remove of watched.values()) remove();
    };
    // `retryCamera` is recreated each render and reads the latest state it needs through refs.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [status, hasVideo, cameraId, busy]);

  return {
    status,
    notice,
    micStopped,
    micOn,
    camOn,
    hasVideo,
    facing,
    busy,
    cameras,
    microphones,
    cameraId,
    microphoneId,
    /** A phone with more than one camera can turn to the other one. */
    canFlip: cameras.length > 1 && isCoarsePointer(),
    source,
    bindVideo,
    open,
    stop,
    toggleMic,
    toggleCam,
    flip,
    selectCamera,
    selectMicrophone,
    retryCamera: () => retryCamera(),
    retryMicrophone,
  };
}

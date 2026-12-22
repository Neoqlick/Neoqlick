'use client';

import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState, useTransition } from 'react';
import { Button } from '@/components/ui/Button';
import { useRealtimeBusy } from '@/components/notifications/busy';
import type { LiveTicketResult, StartLiveResult } from '@/app/[locale]/swipe/live/actions';
import { reportBrowserError } from '@/components/layout/ErrorReporter';
import { Icon } from '@/components/ui/Icon';
import { VerifiedBadge } from '@/components/ui/VerifiedBadge';
import type { LiveCard, LiveTicket } from '@/lib/api/swipe-social';
import { switchTrack } from '@/lib/media-switch';
import {
  capVideoBitrate,
  isRecoverableLiveClose,
  LIVE_CAMERA,
  LIVE_CAMERA_SWAPPED,
  LIVE_DISCONNECT_GRACE_MS,
  LIVE_PEER_CONNECT_TIMEOUT_MS,
  LIVE_PEER_FRESH_MS,
  LIVE_PEER_REBUILD_MAX,
  LIVE_REACTION_EMOJI,
  LIVE_RECONNECT_BASE_MS,
  LIVE_RECONNECT_MAX,
  LIVE_TITLE_MAX,
  liveRtcConfig,
  shouldKeepLivePeer,
  swipeLiveWsUrl,
  type LiveReactionKind,
} from '@/lib/swipe-live';
import { needsSwap, UPRIGHT_SETTLE_MS } from '@/lib/live-layer';
import { useOwnHost } from '@/i18n/webapp-context';
import { useScreenWakeLock } from '@/lib/wake-lock';
import { createRestartBackoff, isServiceRestart } from '@/lib/ws-restart';
import {
  LiveComments,
  LiveCompose,
  LiveInfo,
  LiveLayer,
  LiveNotice,
  LiveReactionsRise,
  LiveSheet,
  LiveStatus,
  LiveTop,
  LiveVideo,
  type CommentItem,
  type FloatingReaction,
} from './LiveRoomParts';
import styles from './Live.module.css';
import room from './LiveRoom.module.css';

type LiveStudioProps = {
  locale: string;
  nickname: string;
  /** The person's photo-blur switch: their own photo is blurred as everywhere else. */
  blur: boolean;
  existingStream?: LiveCard | null;
  startAction: (locale: string, input: { title: string }) => Promise<StartLiveResult>;
  endAction: (locale: string, streamId: string) => Promise<{ ok: boolean }>;
  ticketAction?: (streamId: string) => Promise<LiveTicketResult>;
};

type ViewerItem = { viewerId: string; nickname: string; verified: boolean };

/** Live broadcast studio (camera preview + 1-to-many WebRTC broadcaster). */
export function LiveStudio({
  locale,
  nickname,
  blur,
  existingStream = null,
  startAction,
  endAction,
  ticketAction,
}: LiveStudioProps) {
  const ownHost = useOwnHost();
  const t = useTranslations('Swipe.live');
  const tv = useTranslations('Swipe');

  const [existing, setExisting] = useState<LiveCard | null>(existingStream);
  const [title, setTitle] = useState('');

  const [stream, setStream] = useState<LiveCard | null>(null);
  const [ended, setEnded] = useState(false);
  const [reconnecting, setReconnecting] = useState(false);
  const [cameraReady, setCameraReady] = useState(false);
  // The bell's polling waits while the person is live.
  useRealtimeBusy(stream !== null && !ended);
  const [facingMode, setFacingMode] = useState<'user' | 'environment'>('user');
  const [switchingCam, setSwitchingCam] = useState(false);
  const [micMuted, setMicMuted] = useState(false);
  const [camOff, setCamOff] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [viewers, setViewers] = useState<ViewerItem[]>([]);
  const [comments, setComments] = useState<CommentItem[]>([]);
  const [commentText, setCommentText] = useState('');
  const [reactions, setReactions] = useState<FloatingReaction[]>([]);
  const [ending, setEnding] = useState(false);
  /** The open sheet of the room: who is watching, or the question before ending. */
  const [sheet, setSheet] = useState<'none' | 'viewers' | 'end'>('none');
  const [pending, startTransition] = useTransition();

  const keepRef = useRef<HTMLButtonElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const mediaRef = useRef<MediaStream | null>(null);
  /** This phone reads the sides of the picture the other way round: every camera opens so. */
  const sidesSwappedRef = useRef(false);
  /** Asked once per visit: a camera that stays horizontal is not opened again and again. */
  const uprightAskedRef = useRef(false);
  const settleRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const askUprightRef = useRef<() => void>(() => undefined);
  const wsRef = useRef<WebSocket | null>(null);
  const peersRef = useRef<Map<string, RTCPeerConnection>>(new Map());
  const pendingIceRef = useRef<Map<string, RTCIceCandidateInit[]>>(new Map());
  const rtcConfigRef = useRef<RTCConfiguration>({});
  const peerTimersRef = useRef<
    Map<
      string,
      {
        connect?: ReturnType<typeof setTimeout>;
        grace?: ReturnType<typeof setTimeout>;
        fresh?: ReturnType<typeof setTimeout>;
      }
    >
  >(new Map());
  const peerFreshRef = useRef<Set<string>>(new Set());
  const peerRebuildsRef = useRef<Map<string, number>>(new Map());
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const reconnectAttemptsRef = useRef(0);
  /** After a deploy (1012): its own schedule, not counted against `LIVE_RECONNECT_MAX`. */
  const restartRef = useRef(createRestartBackoff());
  const streamIdRef = useRef<string | null>(null);
  const camOffRef = useRef(false);
  const unmountedRef = useRef(false);
  const tRef = useRef(t);
  useEffect(() => {
    tRef.current = t;
  }, [t]);

  useScreenWakeLock(Boolean(stream && !ended));

  function clearPeerTimers(viewerId: string) {
    const timers = peerTimersRef.current.get(viewerId);
    if (timers?.connect) clearTimeout(timers.connect);
    if (timers?.grace) clearTimeout(timers.grace);
    if (timers?.fresh) clearTimeout(timers.fresh);
    peerFreshRef.current.delete(viewerId);
    peerTimersRef.current.delete(viewerId);
  }

  /** Closes a viewer's peer without letting its handlers act on the way out. */
  function dropPeer(viewerId: string) {
    clearPeerTimers(viewerId);
    pendingIceRef.current.delete(viewerId);
    const pc = peersRef.current.get(viewerId);
    peersRef.current.delete(viewerId);
    if (!pc) return;
    pc.onconnectionstatechange = null;
    pc.onicecandidate = null;
    pc.close();
  }

  function stopMediaAndRoom() {
    streamIdRef.current = null;
    if (reconnectTimerRef.current) {
      clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
    for (const viewerId of peersRef.current.keys()) dropPeer(viewerId);
    peerRebuildsRef.current.clear();
    pendingIceRef.current.clear();
    const ws = wsRef.current;
    wsRef.current = null;
    ws?.close();
    if (mediaRef.current) {
      for (const track of mediaRef.current.getTracks()) track.stop();
      mediaRef.current = null;
    }
  }

  // Release camera, peers and signaling socket only on real unmount (never on RSC/i18n re-renders).
  useEffect(() => {
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
      clearTimeout(settleRef.current);
      stopMediaAndRoom();
    };
  }, []);

  // Acquire camera + mic preview once no existing stream blocks setup.
  useEffect(() => {
    if (existing || mediaRef.current) return;
    const abort = new AbortController();
    async function initCamera() {
      if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
        setError(tRef.current('errors.noCamera'));
        return;
      }
      try {
        const local = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: 'user', ...LIVE_CAMERA },
          audio: true,
        });
        if (abort.signal.aborted || unmountedRef.current) {
          for (const track of local.getTracks()) track.stop();
          return;
        }
        mediaRef.current = local;
        if (videoRef.current) videoRef.current.srcObject = local;
        setCameraReady(true);
      } catch {
        if (!abort.signal.aborted && !unmountedRef.current) {
          setError(tRef.current('errors.cameraDenied'));
        }
      }
    }
    void initCamera();
    return () => {
      abort.abort();
    };
  }, [existing]);

  // Re-attach video stream element when switching from setup layout to broadcast layout.
  useEffect(() => {
    if (videoRef.current && mediaRef.current) {
      videoRef.current.srcObject = mediaRef.current;
      void videoRef.current.play?.().catch(() => undefined);
    }
  }, [stream]);

  /**
   * The server says this viewer is there (ready, viewer-joined, or the replay of it after the host
   * socket came back): keep a healthy or fresh peer, build one when there is none or it is stuck.
   */
  function ensurePeerForViewer(viewerId: string) {
    const existingPeer = peersRef.current.get(viewerId);
    if (existingPeer) {
      if (peerFreshRef.current.has(viewerId) || shouldKeepLivePeer(existingPeer)) return;
    }
    void createPeerForViewer(viewerId);
  }

  /** A peer that never connected or failed for good: build a new one a few times, then leave it. */
  function rebuildPeer(viewerId: string) {
    const used = peerRebuildsRef.current.get(viewerId) ?? 0;
    if (used >= LIVE_PEER_REBUILD_MAX) {
      dropPeer(viewerId);
      return;
    }
    peerRebuildsRef.current.set(viewerId, used + 1);
    void createPeerForViewer(viewerId);
  }

  function sendSignal(viewerId: string, data: Record<string, unknown>) {
    if (wsRef.current?.readyState !== WebSocket.OPEN) return;
    wsRef.current.send(JSON.stringify({ type: 'signal', to: viewerId, data }));
  }

  async function createPeerForViewer(viewerId: string) {
    dropPeer(viewerId);

    const pc = new RTCPeerConnection(rtcConfigRef.current);
    peersRef.current.set(viewerId, pc);
    const isCurrent = () => peersRef.current.get(viewerId) === pc;

    const local = mediaRef.current;
    if (local) {
      for (const track of local.getTracks()) pc.addTrack(track, local);
    }

    const timers: {
      connect?: ReturnType<typeof setTimeout>;
      grace?: ReturnType<typeof setTimeout>;
      fresh?: ReturnType<typeof setTimeout>;
    } = {};
    peerTimersRef.current.set(viewerId, timers);
    // The server repeats a viewer right after ready (the replay): a peer this young is left alone.
    peerFreshRef.current.add(viewerId);
    timers.fresh = setTimeout(() => {
      timers.fresh = undefined;
      peerFreshRef.current.delete(viewerId);
    }, LIVE_PEER_FRESH_MS);
    timers.connect = setTimeout(() => {
      timers.connect = undefined;
      if (isCurrent() && pc.connectionState !== 'connected') rebuildPeer(viewerId);
    }, LIVE_PEER_CONNECT_TIMEOUT_MS);

    const ice = { restarted: false };
    async function restartIceOnce() {
      if (ice.restarted || !isCurrent()) return;
      ice.restarted = true;
      if (pc.signalingState !== 'stable') {
        rebuildPeer(viewerId);
        return;
      }
      try {
        if (typeof pc.restartIce === 'function') pc.restartIce();
        const offer = await pc.createOffer({ iceRestart: true });
        await pc.setLocalDescription(offer);
        if (!isCurrent() || !pc.localDescription) return;
        sendSignal(viewerId, { sdp: { type: 'offer', sdp: pc.localDescription.sdp } });
        // The restart gets the same time to connect as the first offer, then the peer is rebuilt.
        if (timers.connect) clearTimeout(timers.connect);
        timers.connect = setTimeout(() => {
          timers.connect = undefined;
          if (isCurrent() && pc.connectionState !== 'connected') rebuildPeer(viewerId);
        }, LIVE_PEER_CONNECT_TIMEOUT_MS);
      } catch (error) {
        if (!isCurrent()) return;
        reportBrowserError(error);
        rebuildPeer(viewerId);
      }
    }

    pc.onconnectionstatechange = () => {
      if (!isCurrent()) return;
      const state = pc.connectionState;
      if (state === 'connected') {
        if (timers.connect) clearTimeout(timers.connect);
        if (timers.grace) clearTimeout(timers.grace);
        timers.connect = undefined;
        timers.grace = undefined;
        ice.restarted = false;
        peerRebuildsRef.current.delete(viewerId);
      } else if (state === 'disconnected') {
        // Many drops heal by themselves: one ICE restart only if it does not.
        if (timers.grace) return;
        timers.grace = setTimeout(() => {
          timers.grace = undefined;
          if (isCurrent() && pc.connectionState === 'disconnected') void restartIceOnce();
        }, LIVE_DISCONNECT_GRACE_MS);
      } else if (state === 'failed') {
        if (timers.grace) clearTimeout(timers.grace);
        timers.grace = undefined;
        if (ice.restarted) rebuildPeer(viewerId);
        else void restartIceOnce();
      }
    };

    pc.onicecandidate = (event) => {
      if (event.candidate) sendSignal(viewerId, { candidate: event.candidate.toJSON() });
    };

    try {
      const offer = await pc.createOffer();
      if (!isCurrent()) return;
      await pc.setLocalDescription(offer);
      if (!isCurrent()) return;
      void capVideoBitrate(pc);
      if (pc.localDescription) {
        sendSignal(viewerId, { sdp: { type: 'offer', sdp: pc.localDescription.sdp } });
      }
    } catch (error) {
      // A peer that was replaced or dropped meanwhile is not an error; this one still is ours.
      if (isCurrent()) {
        reportBrowserError(error);
        dropPeer(viewerId);
      } else {
        pc.close();
      }
    }
  }

  function connectHostSocket(liveTicket: LiveTicket) {
    rtcConfigRef.current = liveRtcConfig(liveTicket);
    const ws = new WebSocket(swipeLiveWsUrl(null, ownHost));
    wsRef.current = ws;

    ws.onopen = () => {
      ws.send(JSON.stringify({ type: 'auth', ticket: liveTicket.ticket }));
    };

    ws.onmessage = async (event) => {
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(String(event.data)) as Record<string, unknown>;
      } catch {
        return;
      }

      if (msg.type === 'ready') {
        reconnectAttemptsRef.current = 0;
        restartRef.current.reset();
        setReconnecting(false);
        if (Array.isArray(msg.viewers)) {
          const list = msg.viewers as ViewerItem[];
          setViewers(list);
          // The list is the truth after (re)connecting: drop who left, keep who is connected.
          const present = new Set(list.map((viewer) => viewer.viewerId));
          for (const viewerId of peersRef.current.keys()) {
            if (!present.has(viewerId)) dropPeer(viewerId);
          }
          for (const viewerId of present) ensurePeerForViewer(viewerId);
        }
      } else if (msg.type === 'viewer-joined' && typeof msg.viewerId === 'string') {
        ensurePeerForViewer(msg.viewerId);
      } else if (msg.type === 'viewer-left' && typeof msg.viewerId === 'string') {
        dropPeer(msg.viewerId);
        peerRebuildsRef.current.delete(msg.viewerId);
      } else if (msg.type === 'viewers' && Array.isArray(msg.list)) {
        setViewers(msg.list as ViewerItem[]);
      } else if (msg.type === 'signal' && typeof msg.from === 'string' && msg.data) {
        const pc = peersRef.current.get(msg.from);
        if (!pc) return;
        const data = msg.data as {
          sdp?: { type: 'answer'; sdp: string };
          candidate?: RTCIceCandidateInit;
        };
        const from = msg.from;
        try {
          if (data.sdp) {
            // Only an answer to the offer in flight means something; a repeat is stale.
            if (pc.signalingState !== 'have-local-offer') return;
            await pc.setRemoteDescription(new RTCSessionDescription(data.sdp));
            if (peersRef.current.get(from) !== pc) return;
            const queued = pendingIceRef.current.get(from) ?? [];
            pendingIceRef.current.delete(from);
            for (const candidate of queued) {
              // One bad candidate must not drop the others.
              try {
                await pc.addIceCandidate(new RTCIceCandidate(candidate));
              } catch (error) {
                reportBrowserError(error);
              }
            }
          } else if (data.candidate) {
            if (!pc.remoteDescription) {
              const list = pendingIceRef.current.get(from) ?? [];
              list.push(data.candidate);
              pendingIceRef.current.set(from, list);
            } else {
              await pc.addIceCandidate(new RTCIceCandidate(data.candidate));
            }
          }
        } catch (error) {
          // A peer replaced or dropped while this ran is a race, not a failure.
          if (peersRef.current.get(from) === pc) reportBrowserError(error);
        }
      } else if (msg.type === 'comment') {
        setComments((prev) => [
          ...prev.slice(-49),
          {
            id: String(msg.id ?? Date.now()),
            from: msg.from as CommentItem['from'],
            text: String(msg.text ?? ''),
          },
        ]);
      } else if (msg.type === 'react') {
        const kind = msg.kind as LiveReactionKind;
        const emoji = LIVE_REACTION_EMOJI[kind] ?? '❤️';
        const id = String(msg.id ?? `${Date.now()}-${Math.random()}`);
        setReactions((prev) => [...prev.slice(-14), { id, emoji }]);
        setTimeout(() => {
          setReactions((prev) => prev.filter((item) => item.id !== id));
        }, 1900);
      } else if (msg.type === 'ended') {
        stopMediaAndRoom();
        setEnded(true);
      } else if (msg.type === 'error' && msg.code === 'CONTACT_BLOCKED') {
        setError(tRef.current('errors.contactBlocked'));
      }
    };

    ws.onerror = () => {
      if (wsRef.current === ws) setError(tRef.current('errors.generic'));
    };

    ws.onclose = (event) => {
      if (wsRef.current !== ws) return;
      wsRef.current = null;
      if (isServiceRestart(event.code)) restartRef.current.begin();
      if (isRecoverableLiveClose(event.code) && scheduleHostReconnect()) return;
      setReconnecting(false);
      stopMediaAndRoom();
      setEnded(true);
    };
  }

  /**
   * Brings the host's socket back: after a deploy (1012) on the restart schedule (3 to 8 s, then
   * jittered 2 to 30 s, for 3 minutes), otherwise `LIVE_RECONNECT_MAX` short tries. False when
   * there is nothing to come back to or no tries are left.
   */
  function scheduleHostReconnect(): boolean {
    const activeId = streamIdRef.current;
    if (!activeId || !ticketAction) return false;
    let delay: number;
    if (restartRef.current.active) {
      const wait = restartRef.current.next();
      if (wait === null) return false;
      delay = wait;
    } else {
      if (reconnectAttemptsRef.current >= LIVE_RECONNECT_MAX) return false;
      const attempt = reconnectAttemptsRef.current + 1;
      reconnectAttemptsRef.current = attempt;
      delay = LIVE_RECONNECT_BASE_MS * attempt;
    }
    setReconnecting(true);
    const giveUp = () => {
      if (unmountedRef.current || !streamIdRef.current) return;
      setReconnecting(false);
      stopMediaAndRoom();
      setEnded(true);
    };
    reconnectTimerRef.current = setTimeout(() => {
      reconnectTimerRef.current = null;
      void ticketAction(activeId)
        .then((res) => {
          if (unmountedRef.current || !streamIdRef.current) return;
          if (res.ok) {
            setError(null);
            connectHostSocket(res.ticket);
          } else if (
            // Only a network error or a 5xx is worth another try; the Live is over (gone), the
            // host was removed or the account may not go live: that answer is final.
            !(res.reason === 'error' && restartRef.current.active && scheduleHostReconnect())
          ) {
            giveUp();
          }
        })
        .catch(() => {
          if (unmountedRef.current || !streamIdRef.current) return;
          // The API is still down (a deploy): the next try is already on the schedule.
          if (!(restartRef.current.active && scheduleHostReconnect())) giveUp();
        });
    }, delay);
    return true;
  }

  function handleStart(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    startTransition(async () => {
      const result = await startAction(locale, { title });
      if (!result.ok) {
        setError(result.message);
        return;
      }
      streamIdRef.current = result.stream.id;
      reconnectAttemptsRef.current = 0;
      restartRef.current.reset();
      setStream(result.stream);
      connectHostSocket(result.ticket);
    });
  }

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

  async function flipCamera() {
    const current = mediaRef.current;
    if (
      !current ||
      switchingCam ||
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices?.getUserMedia
    ) {
      return;
    }
    const previousFacing = facingMode;
    const nextFacing = facingMode === 'user' ? 'environment' : 'user';
    const before = current.getVideoTracks()[0];
    // A camera that was lost, not turned off by the person: the new one starts on.
    const lost = !before || before.readyState === 'ended';
    const shownDevice = before?.getSettings?.().deviceId;
    setSwitchingCam(true);
    setError(null);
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
        setError(tRef.current('errors.flipFailed'));
        return;
      }
      if (lost) setCameraOff(false);
      const installed = await installVideoTrack(current, result.track);
      if (!installed) return;
      if (result.restored) setError(tRef.current('errors.flipFailed'));
      // A computer with one webcam answers with the same one: it is still the front camera.
      else if (!shownDevice || result.track.getSettings?.().deviceId !== shownDevice) {
        setFacingMode(nextFacing);
      }
    } catch (error) {
      reportBrowserError(error);
      setError(tRef.current('errors.flipFailed'));
    } finally {
      if (!unmountedRef.current) setSwitchingCam(false);
    }
  }

  /** Puts a new camera track in every peer and in the preview; false when the room went away. */
  async function installVideoTrack(
    current: MediaStream,
    newTrack: MediaStreamTrack,
  ): Promise<boolean> {
    if (unmountedRef.current || mediaRef.current !== current) {
      newTrack.stop();
      return false;
    }
    newTrack.enabled = !camOffRef.current;

    // In the stream first: a viewer who comes in meanwhile is given the new one.
    const replaced = current.getVideoTracks();
    for (const old of replaced) current.removeTrack(old);
    current.addTrack(newTrack);

    for (const pc of peersRef.current.values()) {
      for (const sender of pc.getSenders()) {
        if (sender.track?.kind === 'video') {
          await sender.replaceTrack(newTrack).catch(reportBrowserError);
        }
      }
      void capVideoBitrate(pc);
    }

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
    if (!video || uprightAskedRef.current || switchingCam || unmountedRef.current) return;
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
    setSwitchingCam(true);
    // One phone, one camera: the first is let go before it is asked again.
    for (const old of current.getVideoTracks()) old.stop();
    try {
      // Refused with the sides swapped: as it was, which fills the screen all the same.
      const track = await openCamera(facingMode).catch(() => {
        sidesSwappedRef.current = false;
        return openCamera(facingMode);
      });
      if (unmountedRef.current || mediaRef.current !== current) {
        track.stop();
        return;
      }
      await installVideoTrack(current, track);
    } catch (error) {
      reportBrowserError(error);
      setCameraOff(true);
      setError(tRef.current('errors.cameraDenied'));
    } finally {
      if (!unmountedRef.current) setSwitchingCam(false);
    }
  }

  // The wait ends in a later render than it began in: it reads that one's state.
  useEffect(() => {
    askUprightRef.current = askUpright;
  });

  function setCameraOff(off: boolean) {
    camOffRef.current = off;
    setCamOff(off);
    for (const track of mediaRef.current?.getVideoTracks() ?? []) track.enabled = !off;
  }

  /** Turning the camera on after it was lost (a failed flip): open it again. */
  async function reopenCamera() {
    const current = mediaRef.current;
    if (!current || switchingCam || !navigator.mediaDevices?.getUserMedia) return;
    setSwitchingCam(true);
    setError(null);
    try {
      const track = await openCamera(facingMode);
      if (unmountedRef.current || mediaRef.current !== current) {
        track.stop();
        return;
      }
      setCameraOff(false);
      if (!(await installVideoTrack(current, track))) return;
    } catch (error) {
      reportBrowserError(error);
      setCameraOff(true);
      setError(tRef.current('errors.cameraDenied'));
    } finally {
      if (!unmountedRef.current) setSwitchingCam(false);
    }
  }

  function toggleMic() {
    const next = !micMuted;
    setMicMuted(next);
    for (const track of mediaRef.current?.getAudioTracks() ?? []) track.enabled = !next;
  }

  function toggleCam() {
    const next = !camOff;
    const tracks = mediaRef.current?.getVideoTracks() ?? [];
    const dead = tracks.every((track) => track.readyState === 'ended');
    if (!next && dead) {
      void reopenCamera();
      return;
    }
    setCameraOff(next);
  }

  function handleSendComment(event: React.FormEvent) {
    event.preventDefault();
    const clean = commentText.trim();
    if (!clean || wsRef.current?.readyState !== WebSocket.OPEN) return;
    wsRef.current.send(JSON.stringify({ type: 'comment', text: clean }));
    setCommentText('');
  }

  function handleKick(viewerId: string, block: boolean) {
    if (wsRef.current?.readyState !== WebSocket.OPEN) return;
    wsRef.current.send(JSON.stringify({ type: 'kick', viewerId, block }));
    dropPeer(viewerId);
    peerRebuildsRef.current.delete(viewerId);
  }

  async function handleEnd() {
    if (!stream || ending) return;
    setEnding(true);
    streamIdRef.current = null;
    try {
      if (wsRef.current?.readyState === WebSocket.OPEN) {
        wsRef.current.send(JSON.stringify({ type: 'end' }));
      }
      await endAction(locale, stream.id);
    } finally {
      stopMediaAndRoom();
      setEnded(true);
      setEnding(false);
    }
  }

  async function handleEndExisting() {
    if (!existing || ending) return;
    setEnding(true);
    setError(null);
    try {
      const result = await endAction(locale, existing.id);
      if (result.ok) setExisting(null);
      else setError(tRef.current('errors.generic'));
    } finally {
      setEnding(false);
    }
  }

  if (existing && !stream && !ended) {
    return (
      <LiveNotice title={t('errors.alreadyLive')}>
        <p>{existing.title}</p>
        {error ? (
          <p className={styles.error} role="alert">
            {error}
          </p>
        ) : null}
        <div className={styles.choices}>
          <Button variant="danger" size="sm" disabled={ending} onClick={handleEndExisting}>
            {ending ? t('studio.ending') : t('studio.end')}
          </Button>
          <Button href="/swipe/live" prefetch={false} variant="secondary" size="sm">
            {t('backToDirectory')}
          </Button>
        </div>
      </LiveNotice>
    );
  }

  if (ended) {
    return (
      <LiveNotice title={t('studio.endedTitle')} replacesLayer>
        <p>{t('studio.endedBody')}</p>
        <Button href="/swipe/live" prefetch={false}>
          {t('backToDirectory')}
        </Button>
      </LiveNotice>
    );
  }

  // The preview and the broadcast are the same video element in the same layer: going live changes
  // what is drawn over it, and nothing else.
  if (!stream) {
    // Off here is only a camera that was lost: nobody goes live in the dark without knowing.
    const missing = !cameraReady || camOff || !title.trim();
    return (
      <LiveLayer
        labelledBy="live-setup-title"
        step="setup"
        frame={
          <>
            <LiveVideo
              videoRef={videoRef}
              muted
              own
              mirrored={facingMode === 'user'}
              onSize={keepUpright}
            />
            {!cameraReady && !error ? <LiveStatus>{t('studio.cameraWait')}</LiveStatus> : null}
          </>
        }
      >
        <div className={room.top}>
          <h1 id="live-setup-title" className={room.setupTitle}>
            {t('studio.title')}
          </h1>
          {camOff ? (
            <Button
              variant="secondary"
              iconOnly
              onDark
              disabled={switchingCam}
              onClick={() => void reopenCamera()}
              aria-label={t('studio.camOn')}
              title={t('studio.camOn')}
            >
              <Icon name="videoOff" size="lg" />
            </Button>
          ) : null}
          {cameraReady ? (
            <Button
              variant="secondary"
              iconOnly
              onDark
              disabled={switchingCam}
              onClick={() => void flipCamera()}
              aria-label={t('studio.flipCam')}
              title={t('studio.flipCam')}
            >
              <Icon name="flip" size="lg" />
            </Button>
          ) : null}
          <Button
            href="/swipe/live"
            prefetch={false}
            variant="secondary"
            iconOnly
            onDark
            aria-label={t('backToDirectory')}
          >
            <Icon name="close" size="lg" />
          </Button>
        </div>
        <LiveInfo lead={t('studio.lead')} error={error} />

        <form className={room.setup} onSubmit={handleStart}>
          <div className={room.field}>
            <label className={room.label} htmlFor="live-title">
              {t('studio.titleLabel')}
            </label>
            <input
              id="live-title"
              className={room.input}
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              maxLength={LIVE_TITLE_MAX}
              placeholder={t('studio.titlePlaceholder')}
              aria-describedby="live-title-hint"
              required
            />
            <p id="live-title-hint" className={room.hint}>
              {t('studio.titleHint')} ({title.length}/{LIVE_TITLE_MAX})
            </p>
          </div>

          {missing ? (
            <p id="live-start-hint" className={room.hint}>
              {t('studio.startHint')}
            </p>
          ) : null}
          {/* Pressing start is the declaration: the two are pinned together, always in sight. */}
          <div className={room.start}>
            <p id="live-declaration" className={room.hint}>
              {t('studio.declaration')}
            </p>
            <Button
              type="submit"
              variant="publish"
              disabled={pending || missing || switchingCam}
              aria-busy={pending}
              aria-describedby={missing ? 'live-declaration live-start-hint' : 'live-declaration'}
            >
              {pending ? t('studio.starting') : t('studio.start')}
            </Button>
          </div>
        </form>
      </LiveLayer>
    );
  }

  const closeSheet = () => setSheet('none');
  return (
    <LiveLayer
      labelledBy="live-room-title"
      step="room"
      frame={
        <>
          <LiveVideo
            videoRef={videoRef}
            muted
            own
            mirrored={facingMode === 'user'}
            onSize={keepUpright}
          />
          {reconnecting ? <LiveStatus>{t('studio.reconnecting')}</LiveStatus> : null}
          <LiveReactionsRise reactions={reactions} />
        </>
      }
      sheet={
        sheet === 'end' ? (
          <LiveSheet title={t('studio.endQuestion')} onClose={closeSheet} focusRef={keepRef}>
            <p className={room.sheetText}>{t('studio.endBody')}</p>
            <div className={room.sheetActions}>
              <Button variant="danger" disabled={ending} aria-busy={ending} onClick={handleEnd}>
                {ending ? t('studio.ending') : t('studio.end')}
              </Button>
              <Button ref={keepRef} variant="secondary" disabled={ending} onClick={closeSheet}>
                {t('studio.endCancel')}
              </Button>
            </div>
          </LiveSheet>
        ) : sheet === 'viewers' ? (
          <LiveSheet
            title={t('studio.viewersHeading', { count: viewers.length })}
            onClose={closeSheet}
          >
            {viewers.length === 0 ? (
              <p className={room.sheetText}>{t('studio.viewersEmpty')}</p>
            ) : (
              <ul className={room.viewerList}>
                {viewers.map((viewer) => (
                  <li key={viewer.viewerId} className={room.viewerRow}>
                    <span className={room.viewerName}>
                      {viewer.nickname}
                      {viewer.verified ? <VerifiedBadge label={tv('verified')} /> : null}
                    </span>
                    <div className={room.sheetActions}>
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => handleKick(viewer.viewerId, false)}
                      >
                        {t('studio.kick')}
                      </Button>
                      <Button
                        variant="danger"
                        size="sm"
                        onClick={() => handleKick(viewer.viewerId, true)}
                      >
                        {t('studio.kickBlock')}
                      </Button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </LiveSheet>
        ) : null
      }
    >
      <LiveTop
        locale={locale}
        host={{ ...stream.host, nickname: nickname || stream.host.nickname }}
        blur={blur}
        viewerCount={viewers.length}
        close={
          <Button
            variant="secondary"
            iconOnly
            onDark
            onClick={() => setSheet('end')}
            aria-haspopup="dialog"
            aria-label={t('viewer.leave')}
          >
            <Icon name="close" size="lg" />
          </Button>
        }
      />
      <LiveInfo title={{ id: 'live-room-title', text: stream.title }} error={error} />
      <div className={room.controls}>
        <Button
          variant="secondary"
          iconOnly
          onDark
          onClick={toggleMic}
          aria-pressed={micMuted}
          aria-label={t('studio.muteMic')}
          title={micMuted ? t('studio.unmuteMic') : t('studio.muteMic')}
        >
          <Icon name={micMuted ? 'micOff' : 'mic'} size="lg" />
        </Button>
        <Button
          variant="secondary"
          iconOnly
          onDark
          onClick={toggleCam}
          aria-pressed={camOff}
          aria-label={t('studio.camOff')}
          title={camOff ? t('studio.camOn') : t('studio.camOff')}
        >
          <Icon name={camOff ? 'videoOff' : 'video'} size="lg" />
        </Button>
        <Button
          variant="secondary"
          iconOnly
          onDark
          disabled={switchingCam}
          onClick={() => void flipCamera()}
          aria-label={t('studio.flipCam')}
          title={t('studio.flipCam')}
        >
          <Icon name="flip" size="lg" />
        </Button>
        <Button
          variant="secondary"
          iconOnly
          onDark
          onClick={() => setSheet('viewers')}
          aria-haspopup="dialog"
          aria-label={t('studio.viewersHeading', { count: viewers.length })}
          title={t('studio.viewersHeading', { count: viewers.length })}
        >
          <Icon name="users" size="lg" />
        </Button>
        <Button
          variant="danger"
          iconOnly
          onClick={() => setSheet('end')}
          aria-haspopup="dialog"
          aria-label={t('studio.end')}
          title={t('studio.end')}
        >
          <Icon name="stop" size="lg" />
        </Button>
      </div>
      <LiveComments comments={comments} />
      <LiveCompose text={commentText} onText={setCommentText} onSubmit={handleSendComment} />
    </LiveLayer>
  );
}

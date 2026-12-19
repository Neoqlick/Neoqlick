'use client';

import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState, useTransition } from 'react';
import { useRealtimeBusy } from '@/components/notifications/busy';
import { Link } from '@/i18n/navigation';
import type { LiveTicketResult, StartLiveResult } from '@/app/[locale]/swipe/live/actions';
import { reportBrowserError } from '@/components/layout/ErrorReporter';
import { VerifiedBadge } from '@/components/ui/VerifiedBadge';
import type { LiveCard, LiveTicket } from '@/lib/api/swipe-social';
import { switchTrack } from '@/lib/media-switch';
import {
  capVideoBitrate,
  isRecoverableLiveClose,
  LIVE_CAMERA,
  LIVE_COMMENT_MAX,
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
import { useScreenWakeLock } from '@/lib/wake-lock';
import { createRestartBackoff, isServiceRestart } from '@/lib/ws-restart';
import styles from './Live.module.css';
import { Page } from '@/components/ui/Page';

type LiveStudioProps = {
  locale: string;
  nickname: string;
  existingStream?: LiveCard | null;
  startAction: (
    locale: string,
    input: { title: string; audience: string; consent: boolean; ackScreenshots: boolean },
  ) => Promise<StartLiveResult>;
  endAction: (locale: string, streamId: string) => Promise<{ ok: boolean }>;
  ticketAction?: (streamId: string) => Promise<LiveTicketResult>;
};

type CommentItem = {
  id: string;
  from: { nickname: string; verified: boolean; isHost: boolean };
  text: string;
};

type ViewerItem = { viewerId: string; nickname: string; verified: boolean };
type FloatingReaction = { id: string; emoji: string };

/** Live broadcast studio (camera preview + 1-to-many WebRTC broadcaster). */
export function LiveStudio({
  locale,
  nickname,
  existingStream = null,
  startAction,
  endAction,
  ticketAction,
}: LiveStudioProps) {
  const t = useTranslations('Swipe.live');
  const tv = useTranslations('Swipe');

  const [existing, setExisting] = useState<LiveCard | null>(existingStream);
  const [title, setTitle] = useState('');
  const [audience, setAudience] = useState<'DECK' | 'MATCHES'>('DECK');
  const [consent, setConsent] = useState(false);
  const [ackScreenshots, setAckScreenshots] = useState(false);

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
  const [pending, startTransition] = useTransition();

  const videoRef = useRef<HTMLVideoElement>(null);
  const mediaRef = useRef<MediaStream | null>(null);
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
    const ws = new WebSocket(swipeLiveWsUrl());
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
      const result = await startAction(locale, { title, audience, consent, ackScreenshots });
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
    setSwitchingCam(true);
    setError(null);
    const openCamera = async (facing: 'user' | 'environment') => {
      const fresh = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: facing }, ...LIVE_CAMERA },
        audio: false,
      });
      const track = fresh.getVideoTracks()[0];
      if (!track) {
        for (const item of fresh.getTracks()) item.stop();
        throw new Error('The camera gave no video track');
      }
      return track;
    };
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
      const installed = await installVideoTrack(current, result.track);
      if (!installed) return;
      if (result.restored) setError(tRef.current('errors.flipFailed'));
      else setFacingMode(nextFacing);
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
    newTrack.enabled = !camOffRef.current;

    for (const pc of peersRef.current.values()) {
      for (const sender of pc.getSenders()) {
        if (sender.track?.kind === 'video') {
          await sender.replaceTrack(newTrack).catch(reportBrowserError);
        }
      }
      void capVideoBitrate(pc);
    }

    if (unmountedRef.current || mediaRef.current !== current) {
      newTrack.stop();
      return false;
    }

    for (const old of current.getVideoTracks()) {
      current.removeTrack(old);
      old.stop();
    }
    current.addTrack(newTrack);

    if (videoRef.current) {
      videoRef.current.srcObject = current;
    }
    return true;
  }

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
      const fresh = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: facingMode }, ...LIVE_CAMERA },
        audio: false,
      });
      const track = fresh.getVideoTracks()[0];
      if (!track) {
        for (const item of fresh.getTracks()) item.stop();
        throw new Error('The camera gave no video track');
      }
      if (unmountedRef.current || mediaRef.current !== current) {
        track.stop();
        return;
      }
      setCameraOff(false);
      if (!(await installVideoTrack(current, track))) return;
    } catch (error) {
      reportBrowserError(error);
      setCameraOff(true);
      setError(tRef.current('errors.flipFailed'));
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
      <Page width="wide" className={styles.page}>
        <section className={styles.notice}>
          <h1 className={styles.title}>{t('errors.alreadyLive')}</h1>
          <p>{existing.title}</p>
          {error ? (
            <p className={styles.error} role="alert">
              {error}
            </p>
          ) : null}
          <div className={styles.choices}>
            <button
              type="button"
              className={styles.danger}
              disabled={ending}
              onClick={handleEndExisting}
            >
              {ending ? t('studio.ending') : t('studio.end')}
            </button>
            <Link href="/swipe/live" prefetch={false} className={styles.ghost}>
              {t('backToDirectory')}
            </Link>
          </div>
        </section>
      </Page>
    );
  }

  if (ended) {
    return (
      <Page width="wide" className={styles.page}>
        <section className={styles.notice}>
          <h1 className={styles.title}>{t('studio.endedTitle')}</h1>
          <p>{t('studio.endedBody')}</p>
          <Link href="/swipe/live" prefetch={false} className={styles.primary}>
            {t('backToDirectory')}
          </Link>
        </section>
      </Page>
    );
  }

  if (!stream) {
    return (
      <Page width="wide" className={styles.page}>
        <header className={styles.header}>
          <div className={styles.headerText}>
            <h1 className={styles.title}>{t('studio.title')}</h1>
            <p className={styles.lead}>{t('studio.lead')}</p>
          </div>
          <Link href="/swipe/live" prefetch={false} className={styles.ghost}>
            {t('backToDirectory')}
          </Link>
        </header>

        {error ? (
          <p className={styles.error} role="alert">
            {error}
          </p>
        ) : null}

        <div className={styles.setupGrid}>
          <div className={`${styles.stage} ${styles.setupStage}`}>
            <video ref={videoRef} className={styles.video} autoPlay playsInline muted />
            {!cameraReady ? (
              <div className={styles.stageCenter}>
                <p>{t('studio.cameraWait')}</p>
              </div>
            ) : (
              <div className={styles.stageBottom}>
                <button
                  type="button"
                  className={styles.stageControl}
                  disabled={switchingCam}
                  onClick={() => void flipCamera()}
                >
                  {t('studio.flipCam')}
                </button>
              </div>
            )}
          </div>

          <form className={styles.form} onSubmit={handleStart}>
            <div className={styles.field}>
              <label className={styles.label} htmlFor="live-title">
                {t('studio.titleLabel')}
              </label>
              <input
                id="live-title"
                className={styles.input}
                value={title}
                onChange={(event) => setTitle(event.target.value)}
                maxLength={LIVE_TITLE_MAX}
                placeholder={t('studio.titlePlaceholder')}
                required
              />
              <p className={styles.hint}>
                {t('studio.titleHint')} ({title.length}/{LIVE_TITLE_MAX})
              </p>
            </div>

            <fieldset className={styles.field}>
              <legend className={styles.label}>{t('studio.audience')}</legend>
              <div className={styles.choices}>
                <label className={styles.choice}>
                  <input
                    type="radio"
                    name="audience"
                    value="DECK"
                    checked={audience === 'DECK'}
                    onChange={() => setAudience('DECK')}
                  />
                  <span>{t('studio.audienceDeck')}</span>
                </label>
                <label className={styles.choice}>
                  <input
                    type="radio"
                    name="audience"
                    value="MATCHES"
                    checked={audience === 'MATCHES'}
                    onChange={() => setAudience('MATCHES')}
                  />
                  <span>{t('studio.audienceMatches')}</span>
                </label>
              </div>
            </fieldset>

            <label className={styles.tick}>
              <input
                type="checkbox"
                checked={consent}
                onChange={(event) => setConsent(event.target.checked)}
              />
              <span>{t('studio.consent')}</span>
            </label>

            <label className={styles.tick}>
              <input
                type="checkbox"
                checked={ackScreenshots}
                onChange={(event) => setAckScreenshots(event.target.checked)}
              />
              <span>{t('studio.ackScreenshots')}</span>
            </label>

            <div>
              <button
                type="submit"
                className={styles.primary}
                disabled={pending || !cameraReady || !title.trim() || !consent || !ackScreenshots}
              >
                {pending ? t('studio.starting') : t('studio.start')}
              </button>
            </div>
          </form>
        </div>
      </Page>
    );
  }

  return (
    <Page width="wide" className={`${styles.page} ${styles.roomPage}`} data-tabbar-hidden>
      {error ? (
        <p className={styles.error} role="alert">
          {error}
        </p>
      ) : null}

      <div className={styles.roomLayout}>
        <div className={styles.stage}>
          <video ref={videoRef} className={styles.video} autoPlay playsInline muted />
          <div className={styles.stageTop}>
            <span className={styles.hostChip}>
              <span className={styles.liveBadge}>
                <span className={styles.liveDot} aria-hidden="true" />
                {t('liveBadge')}
              </span>
              <span>{nickname || stream.host.nickname}</span>
            </span>
            <span className={styles.viewerPill}>
              {t('viewersCount', { count: viewers.length })}
            </span>
          </div>

          <div className={styles.floatingBar} aria-hidden="true">
            {reactions.map((item) => (
              <span key={item.id} className={styles.floatingEmoji}>
                {item.emoji}
              </span>
            ))}
          </div>

          {reconnecting ? (
            <div className={styles.stageCenter}>
              <p>{t('studio.reconnecting')}</p>
            </div>
          ) : null}

          <div className={styles.stageBottom}>
            <div className={styles.stageControlsGroup}>
              <button type="button" className={styles.stageControl} onClick={toggleMic}>
                {micMuted ? t('studio.unmuteMic') : t('studio.muteMic')}
              </button>
              <button type="button" className={styles.stageControl} onClick={toggleCam}>
                {camOff ? t('studio.camOn') : t('studio.camOff')}
              </button>
              <button
                type="button"
                className={styles.stageControl}
                disabled={switchingCam}
                onClick={() => void flipCamera()}
              >
                {t('studio.flipCam')}
              </button>
            </div>
            <button type="button" className={styles.danger} disabled={ending} onClick={handleEnd}>
              {ending ? t('studio.ending') : t('studio.end')}
            </button>
          </div>
        </div>

        <aside className={styles.sidePanel}>
          <div className={styles.panelHead}>
            <h1 className={styles.streamTitle}>{stream.title}</h1>
            <p className={styles.hint}>{t('noRecordingHint')}</p>
          </div>

          <ul className={styles.comments} aria-live="polite">
            {comments.length === 0 ? <li className={styles.hint}>{t('commentsEmpty')}</li> : null}
            {comments.map((item) => (
              <li key={item.id} className={styles.commentItem}>
                <strong className={item.from.isHost ? styles.commentHost : undefined}>
                  {item.from.nickname}
                </strong>
                {item.from.verified ? <VerifiedBadge label={tv('verified')} /> : null}: {item.text}
              </li>
            ))}
          </ul>

          <div className={styles.panelFoot}>
            <form className={styles.compose} onSubmit={handleSendComment}>
              <input
                value={commentText}
                onChange={(event) => setCommentText(event.target.value)}
                maxLength={LIVE_COMMENT_MAX}
                placeholder={t('commentPlaceholder')}
                aria-label={t('commentPlaceholder')}
              />
              <button type="submit" className={styles.primary} disabled={!commentText.trim()}>
                {t('send')}
              </button>
            </form>

            {viewers.length > 0 ? (
              <div className={styles.viewerSection}>
                <h2 className={styles.label}>
                  {t('studio.viewersHeading', { count: viewers.length })}
                </h2>
                <ul className={styles.viewerList}>
                  {viewers.map((viewer) => (
                    <li key={viewer.viewerId} className={styles.viewerRow}>
                      <span className={styles.viewerName}>
                        {viewer.nickname}
                        {viewer.verified ? <VerifiedBadge label={tv('verified')} /> : null}
                      </span>
                      <div className={styles.viewerActions}>
                        <button
                          type="button"
                          className={styles.ghost}
                          onClick={() => handleKick(viewer.viewerId, false)}
                        >
                          {t('studio.kick')}
                        </button>
                        <button
                          type="button"
                          className={styles.danger}
                          onClick={() => handleKick(viewer.viewerId, true)}
                        >
                          {t('studio.kickBlock')}
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </div>
        </aside>
      </div>
    </Page>
  );
}

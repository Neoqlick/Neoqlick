'use client';

import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState, useTransition } from 'react';
import { Link } from '@/i18n/navigation';
import type { LiveTicketResult, StartLiveResult } from '@/app/[locale]/swipe/live/actions';
import { VerifiedBadge } from '@/components/ui/VerifiedBadge';
import type { LiveCard, LiveIceServer } from '@/lib/api/swipe-social';
import {
  capVideoBitrate,
  isRecoverableLiveClose,
  LIVE_COMMENT_MAX,
  LIVE_REACTION_EMOJI,
  LIVE_RECONNECT_BASE_MS,
  LIVE_RECONNECT_MAX,
  LIVE_TITLE_MAX,
  swipeLiveWsUrl,
  type LiveReactionKind,
} from '@/lib/swipe-live';
import { useScreenWakeLock } from '@/lib/wake-lock';
import styles from './Live.module.css';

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

/** Instagram-style Live Broadcast Studio (camera preview + 1-to-many WebRTC broadcaster). */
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
  const iceRef = useRef<LiveIceServer[]>([]);
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const reconnectAttemptsRef = useRef(0);
  const streamIdRef = useRef<string | null>(null);
  const camOffRef = useRef(false);
  const unmountedRef = useRef(false);
  const tRef = useRef(t);
  useEffect(() => {
    tRef.current = t;
  }, [t]);

  useScreenWakeLock(Boolean(stream && !ended));

  function stopMediaAndRoom() {
    streamIdRef.current = null;
    if (reconnectTimerRef.current) {
      clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
    for (const pc of peersRef.current.values()) pc.close();
    peersRef.current.clear();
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
          video: { facingMode: 'user', width: { ideal: 720 }, height: { ideal: 1280 } },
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

  async function createPeerForViewer(viewerId: string) {
    const existingPeer = peersRef.current.get(viewerId);
    if (existingPeer) existingPeer.close();

    const pc = new RTCPeerConnection({ iceServers: iceRef.current });
    peersRef.current.set(viewerId, pc);

    const local = mediaRef.current;
    if (local) {
      for (const track of local.getTracks()) pc.addTrack(track, local);
    }

    const iceState = { restarted: false };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'connected') {
        iceState.restarted = false;
        return;
      }
      if (
        (pc.connectionState === 'failed' || pc.connectionState === 'disconnected') &&
        !iceState.restarted
      ) {
        iceState.restarted = true;
        if (typeof pc.restartIce === 'function') {
          pc.restartIce();
          void (async () => {
            try {
              const offer = await pc.createOffer({ iceRestart: true });
              await pc.setLocalDescription(offer);
              if (wsRef.current?.readyState === WebSocket.OPEN && pc.localDescription) {
                wsRef.current.send(
                  JSON.stringify({
                    type: 'signal',
                    to: viewerId,
                    data: { sdp: { type: 'offer', sdp: pc.localDescription.sdp } },
                  }),
                );
              }
            } catch {
              // Viewer likely left; leave cleanup to viewer-left or close.
            }
          })();
        }
      }
    };

    pc.onicecandidate = (event) => {
      if (event.candidate && wsRef.current?.readyState === WebSocket.OPEN) {
        wsRef.current.send(
          JSON.stringify({
            type: 'signal',
            to: viewerId,
            data: { candidate: event.candidate.toJSON() },
          }),
        );
      }
    };

    try {
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      void capVideoBitrate(pc);
      if (wsRef.current?.readyState === WebSocket.OPEN && pc.localDescription) {
        wsRef.current.send(
          JSON.stringify({
            type: 'signal',
            to: viewerId,
            data: { sdp: { type: 'offer', sdp: pc.localDescription.sdp } },
          }),
        );
      }
    } catch {
      pc.close();
      peersRef.current.delete(viewerId);
    }
  }

  function connectHostSocket(ticket: string, iceServers: LiveIceServer[]) {
    iceRef.current = iceServers;
    const ws = new WebSocket(swipeLiveWsUrl());
    wsRef.current = ws;

    ws.onopen = () => {
      ws.send(JSON.stringify({ type: 'auth', ticket }));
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
        setReconnecting(false);
        if (Array.isArray(msg.viewers)) setViewers(msg.viewers as ViewerItem[]);
      } else if (msg.type === 'viewer-joined' && typeof msg.viewerId === 'string') {
        pendingIceRef.current.delete(msg.viewerId);
        void createPeerForViewer(msg.viewerId);
      } else if (msg.type === 'viewer-left' && typeof msg.viewerId === 'string') {
        peersRef.current.get(msg.viewerId)?.close();
        peersRef.current.delete(msg.viewerId);
        pendingIceRef.current.delete(msg.viewerId);
      } else if (msg.type === 'viewers' && Array.isArray(msg.list)) {
        setViewers(msg.list as ViewerItem[]);
      } else if (msg.type === 'signal' && typeof msg.from === 'string' && msg.data) {
        const pc = peersRef.current.get(msg.from);
        if (!pc) return;
        const data = msg.data as {
          sdp?: { type: 'answer'; sdp: string };
          candidate?: RTCIceCandidateInit;
        };
        try {
          if (data.sdp) {
            await pc.setRemoteDescription(new RTCSessionDescription(data.sdp));
            const queued = pendingIceRef.current.get(msg.from) ?? [];
            pendingIceRef.current.delete(msg.from);
            for (const candidate of queued) {
              await pc.addIceCandidate(new RTCIceCandidate(candidate));
            }
          } else if (data.candidate) {
            if (!pc.remoteDescription) {
              const list = pendingIceRef.current.get(msg.from) ?? [];
              list.push(data.candidate);
              pendingIceRef.current.set(msg.from, list);
            } else {
              await pc.addIceCandidate(new RTCIceCandidate(data.candidate));
            }
          }
        } catch {
          // Ignore stale ICE / SDP races on disconnecting viewers.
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
        setError(t('errors.contactBlocked'));
      }
    };

    ws.onerror = () => {
      if (wsRef.current === ws) setError(t('errors.generic'));
    };

    ws.onclose = (event) => {
      if (wsRef.current !== ws) return;
      wsRef.current = null;
      const activeId = streamIdRef.current;
      if (
        activeId &&
        ticketAction &&
        isRecoverableLiveClose(event.code) &&
        reconnectAttemptsRef.current < LIVE_RECONNECT_MAX
      ) {
        const attempt = reconnectAttemptsRef.current + 1;
        reconnectAttemptsRef.current = attempt;
        setReconnecting(true);
        reconnectTimerRef.current = setTimeout(() => {
          reconnectTimerRef.current = null;
          void ticketAction(activeId)
            .then((res) => {
              if (unmountedRef.current || !streamIdRef.current) return;
              if (res.ok) {
                setError(null);
                connectHostSocket(res.ticket.ticket, res.ticket.iceServers);
              } else {
                setReconnecting(false);
                stopMediaAndRoom();
                setEnded(true);
              }
            })
            .catch(() => {
              if (unmountedRef.current || !streamIdRef.current) return;
              setReconnecting(false);
              stopMediaAndRoom();
              setEnded(true);
            });
        }, LIVE_RECONNECT_BASE_MS * attempt);
        return;
      }
      setReconnecting(false);
      stopMediaAndRoom();
      setEnded(true);
    };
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
      setStream(result.stream);
      connectHostSocket(result.ticket.ticket, result.ticket.iceServers);
    });
  }

  async function flipCamera() {
    if (switchingCam || typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      return;
    }
    const nextFacing = facingMode === 'user' ? 'environment' : 'user';
    setSwitchingCam(true);
    try {
      const nextStream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: nextFacing },
          width: { ideal: 720 },
          height: { ideal: 1280 },
        },
        audio: false,
      });
      const current = mediaRef.current;
      if (unmountedRef.current || !current) {
        for (const track of nextStream.getTracks()) track.stop();
        return;
      }
      const newTrack = nextStream.getVideoTracks()[0];
      if (!newTrack) {
        for (const track of nextStream.getTracks()) track.stop();
        return;
      }
      newTrack.enabled = !camOffRef.current;

      for (const pc of peersRef.current.values()) {
        for (const sender of pc.getSenders()) {
          if (sender.track?.kind === 'video') {
            await sender.replaceTrack(newTrack).catch(() => undefined);
          }
        }
        void capVideoBitrate(pc);
      }

      if (unmountedRef.current || mediaRef.current !== current) {
        newTrack.stop();
        return;
      }

      for (const old of current.getVideoTracks()) {
        current.removeTrack(old);
        old.stop();
      }
      current.addTrack(newTrack);

      if (videoRef.current) {
        videoRef.current.srcObject = current;
      }
      setFacingMode(nextFacing);
    } catch {
      // Device has only one camera or permission failed: keep current camera running.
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
    camOffRef.current = next;
    setCamOff(next);
    for (const track of mediaRef.current?.getVideoTracks() ?? []) track.enabled = !next;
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
    peersRef.current.get(viewerId)?.close();
    peersRef.current.delete(viewerId);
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
      else setError(t('errors.generic'));
    } finally {
      setEnding(false);
    }
  }

  if (existing && !stream && !ended) {
    return (
      <div className={styles.page}>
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
      </div>
    );
  }

  if (ended) {
    return (
      <div className={styles.page}>
        <section className={styles.notice}>
          <h1 className={styles.title}>{t('studio.endedTitle')}</h1>
          <p>{t('studio.endedBody')}</p>
          <Link href="/swipe/live" prefetch={false} className={styles.primary}>
            {t('backToDirectory')}
          </Link>
        </section>
      </div>
    );
  }

  if (!stream) {
    return (
      <div className={styles.page}>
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
      </div>
    );
  }

  return (
    <div className={`${styles.page} ${styles.roomPage}`} data-tabbar-hidden>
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
    </div>
  );
}

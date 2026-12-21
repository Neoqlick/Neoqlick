'use client';

import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { useRealtimeBusy } from '@/components/notifications/busy';
import type { LiveTicketResult } from '@/app/[locale]/swipe/live/actions';
import { reportBrowserError } from '@/components/layout/ErrorReporter';
import { ChoiceRow } from '@/components/ui/ChoiceRow';
import { VerifiedBadge } from '@/components/ui/VerifiedBadge';
import type { LiveCard } from '@/lib/api/swipe-social';
import {
  isRecoverableLiveClose,
  LIVE_COMMENT_MAX,
  LIVE_REACTION_EMOJI,
  LIVE_REACTIONS,
  LIVE_RECONNECT_BASE_MS,
  LIVE_RECONNECT_MAX,
  LIVE_REPORT_WINDOW_MS,
  LIVE_VIEWER_CONNECT_TIMEOUT_MS,
  liveRtcConfig,
  swipeLiveWsUrl,
  type LiveReactionKind,
} from '@/lib/swipe-live';
import { useOwnHost } from '@/i18n/webapp-context';
import { swipeProfileHref } from '@/lib/swipe-profile';
import { useScreenWakeLock } from '@/lib/wake-lock';
import { createRestartBackoff, isServiceRestart } from '@/lib/ws-restart';
import { ReportForm } from './ReportForm';
import styles from './Live.module.css';
import { Page } from '@/components/ui/Page';

type LiveViewerProps = {
  locale: string;
  stream: LiveCard;
  ticketAction: (streamId: string) => Promise<LiveTicketResult>;
  reportAction: (
    locale: string,
    input: { liveId: string; reason: string; details?: string; block?: boolean },
  ) => Promise<{ ok: boolean; gone?: boolean }>;
};

type CommentItem = {
  id: string;
  from: { nickname: string; verified: boolean; isHost: boolean };
  text: string;
};

type FloatingReaction = { id: string; emoji: string };

type ViewerStatus =
  | 'connecting'
  | 'waiting'
  | 'reconnecting'
  | 'live'
  | 'ended'
  | 'kicked'
  | 'full'
  | 'busy'
  | 'unavailable';

const LIVE_REPORT_REASONS = [
  'MINOR',
  'NON_CONSENSUAL',
  'ILLEGAL',
  'HARASSMENT',
  'SPAM',
  'OTHER',
] as const;

/** Live viewer room: live WebRTC playback, comments, floating reactions & report. */
export function LiveViewer({ locale, stream, ticketAction, reportAction }: LiveViewerProps) {
  const ownHost = useOwnHost();
  const t = useTranslations('Swipe.live');
  const tv = useTranslations('Swipe');

  const [status, setStatus] = useState<ViewerStatus>('connecting');
  const [viewerCount, setViewerCount] = useState(stream.viewerCount);
  const [muted, setMuted] = useState(true);
  const [comments, setComments] = useState<CommentItem[]>([]);
  const [commentText, setCommentText] = useState('');
  const [reactions, setReactions] = useState<FloatingReaction[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [reporting, setReporting] = useState(false);
  const [reportBlock, setReportBlock] = useState(false);
  // The bell's polling waits while a Live is on screen.
  useRealtimeBusy();
  const [reported, setReported] = useState(false);
  const [attended, setAttended] = useState(false);
  const [endedAt, setEndedAt] = useState<number | null>(null);
  const [reportExpired, setReportExpired] = useState(false);
  const [retryKey, setRetryKey] = useState(0);

  const videoRef = useRef<HTMLVideoElement>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const reconnectAttemptsRef = useRef(0);
  /** After a deploy (1012): its own schedule, not counted against `LIVE_RECONNECT_MAX`. */
  const restartRef = useRef(createRestartBackoff());
  const tRef = useRef(t);
  useEffect(() => {
    tRef.current = t;
  }, [t]);
  const ticketActionRef = useRef(ticketAction);
  useEffect(() => {
    ticketActionRef.current = ticketAction;
  }, [ticketAction]);

  useScreenWakeLock(
    status === 'live' ||
      status === 'connecting' ||
      status === 'waiting' ||
      status === 'reconnecting',
  );

  // The report stays available for a while after the Live ended or the viewer was removed.
  useEffect(() => {
    if (endedAt === null) return;
    const timer = setTimeout(
      () => setReportExpired(true),
      Math.max(0, endedAt + LIVE_REPORT_WINDOW_MS - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [endedAt]);

  useEffect(() => {
    const abort = new AbortController();
    reconnectAttemptsRef.current = 0;
    restartRef.current.reset();

    function finish(next: 'ended' | 'kicked' | 'full' | 'busy' | 'unavailable') {
      if (next === 'ended' || next === 'kicked') setEndedAt(Date.now());
      setStatus(next);
    }

    /** The wait before the next try, or null when the tries are used up (the Live ends). */
    function nextRetryDelay(): number | null {
      if (restartRef.current.active) return restartRef.current.next();
      const attempt = reconnectAttemptsRef.current + 1;
      if (attempt > LIVE_RECONNECT_MAX) return null;
      reconnectAttemptsRef.current = attempt;
      return LIVE_RECONNECT_BASE_MS * attempt;
    }

    function queueRetry() {
      if (abort.signal.aborted) return;
      const delay = nextRetryDelay();
      if (delay === null) {
        finish('ended');
        return;
      }
      setStatus('reconnecting');
      reconnectTimerRef.current = setTimeout(() => {
        reconnectTimerRef.current = null;
        if (!abort.signal.aborted) void join();
      }, delay);
    }

    async function join() {
      let ticketRes: Awaited<ReturnType<typeof ticketAction>>;
      try {
        ticketRes = await ticketActionRef.current(stream.id);
      } catch {
        queueRetry();
        return;
      }
      if (abort.signal.aborted) return;
      if (!ticketRes.ok) {
        if (ticketRes.reason === 'kicked') finish('kicked');
        else if (ticketRes.reason === 'busy') finish('busy');
        else if (ticketRes.reason === 'unavailable') finish('unavailable');
        else if (ticketRes.reason === 'error') queueRetry();
        else finish('ended');
        return;
      }

      const rtcConfig = liveRtcConfig(ticketRes.ticket);
      const pendingIce: RTCIceCandidateInit[] = [];
      const closed = new AbortController();
      const ws = new WebSocket(swipeLiveWsUrl(null, ownHost));
      wsRef.current = ws;

      function closeSocket() {
        if (wsRef.current === ws) wsRef.current = null;
        if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
          ws.close();
        }
      }

      // Armed when an answer goes out or the connection drops; cleared once it is connected.
      const connectWatch: { timer: ReturnType<typeof setTimeout> | null } = { timer: null };
      function stopConnectWatch() {
        if (connectWatch.timer) clearTimeout(connectWatch.timer);
        connectWatch.timer = null;
      }
      function startConnectWatch(target: RTCPeerConnection) {
        stopConnectWatch();
        connectWatch.timer = setTimeout(() => {
          connectWatch.timer = null;
          if (pcRef.current !== target || closed.signal.aborted) return;
          if (target.connectionState !== 'connected') scheduleReconnect();
        }, LIVE_VIEWER_CONNECT_TIMEOUT_MS);
      }

      function dropPc(target: RTCPeerConnection) {
        if (pcRef.current === target || pcRef.current === null) stopConnectWatch();
        target.ontrack = null;
        target.onicecandidate = null;
        target.onconnectionstatechange = null;
        target.close();
      }

      function releasePc() {
        const current = pcRef.current;
        pcRef.current = null;
        if (current) dropPc(current);
      }

      function closeRoom(next: 'ended' | 'kicked' | 'full') {
        closed.abort();
        stopConnectWatch();
        if (reconnectTimerRef.current) {
          clearTimeout(reconnectTimerRef.current);
          reconnectTimerRef.current = null;
        }
        releasePc();
        closeSocket();
        finish(next);
      }

      function scheduleReconnect() {
        if (abort.signal.aborted || closed.signal.aborted) return;
        const delay = nextRetryDelay();
        if (delay === null) {
          closeRoom('ended');
          return;
        }
        closed.abort();
        stopConnectWatch();
        releasePc();
        closeSocket();
        setStatus('reconnecting');
        reconnectTimerRef.current = setTimeout(() => {
          reconnectTimerRef.current = null;
          if (!abort.signal.aborted) void join();
        }, delay);
      }

      /** A fresh peer connection; every handler ignores events of one that was replaced. */
      function buildPc(): RTCPeerConnection {
        const next = new RTCPeerConnection(rtcConfig);
        pcRef.current = next;
        const fallbackStream = typeof MediaStream !== 'undefined' ? new MediaStream() : null;

        // Media only: the screen says "live" when the connection says so (below), not on a track.
        next.ontrack = (event) => {
          if (pcRef.current !== next) return;
          let remoteStream = event.streams[0] ?? null;
          if (!remoteStream && fallbackStream) {
            if (event.track && !fallbackStream.getTracks().includes(event.track)) {
              fallbackStream.addTrack(event.track);
            }
            remoteStream = fallbackStream;
          }
          if (remoteStream && videoRef.current) {
            if (videoRef.current.srcObject !== remoteStream) {
              videoRef.current.srcObject = remoteStream;
            }
            void videoRef.current.play?.().catch(() => undefined);
          }
        };

        next.onconnectionstatechange = () => {
          if (pcRef.current !== next || closed.signal.aborted) return;
          if (next.connectionState === 'connected') {
            stopConnectWatch();
            reconnectAttemptsRef.current = 0;
            restartRef.current.reset();
            setError(null);
            setStatus('live');
          } else if (next.connectionState === 'disconnected') {
            setStatus((prev) => (prev === 'live' ? 'reconnecting' : prev));
            // The host restarts ICE after a few seconds; if nothing heals, reconnect from here.
            if (!connectWatch.timer) startConnectWatch(next);
          } else if (next.connectionState === 'failed') {
            scheduleReconnect();
          }
        };

        next.onicecandidate = (event) => {
          if (pcRef.current !== next) return;
          if (event.candidate && ws.readyState === WebSocket.OPEN) {
            ws.send(
              JSON.stringify({
                type: 'signal',
                data: { candidate: event.candidate.toJSON() },
              }),
            );
          }
        };
        return next;
      }

      buildPc();

      /** The host rebuilt its peer (a new DTLS session): the old pc cannot take its offer. */
      async function applyOffer(sdp: { type: 'offer'; sdp: string }) {
        let target = pcRef.current;
        if (!target) return;
        try {
          await target.setRemoteDescription(new RTCSessionDescription(sdp));
        } catch {
          if (closed.signal.aborted) return;
          dropPc(target);
          target = buildPc();
          setStatus((prev) => (prev === 'live' ? 'connecting' : prev));
          try {
            await target.setRemoteDescription(new RTCSessionDescription(sdp));
          } catch (second) {
            reportBrowserError(second);
            scheduleReconnect();
            return;
          }
        }
        while (pendingIce.length > 0) {
          const queued = pendingIce.shift();
          if (!queued) continue;
          // One bad candidate must not stop the answer: the others may still connect.
          try {
            await target.addIceCandidate(new RTCIceCandidate(queued));
          } catch (error) {
            reportBrowserError(error);
          }
        }
        const answer = await target.createAnswer();
        await target.setLocalDescription(answer);
        if (
          pcRef.current === target &&
          ws.readyState === WebSocket.OPEN &&
          target.localDescription
        ) {
          ws.send(
            JSON.stringify({
              type: 'signal',
              data: { sdp: { type: 'answer', sdp: target.localDescription.sdp } },
            }),
          );
          if (target.connectionState !== 'connected') startConnectWatch(target);
        }
      }

      async function handleSignal(data: {
        sdp?: { type: 'offer'; sdp: string };
        candidate?: RTCIceCandidateInit;
      }) {
        if (closed.signal.aborted) return;
        if (data.sdp) {
          // The host is there: stop saying we wait for it.
          setStatus((prev) => (prev === 'waiting' ? 'connecting' : prev));
          await applyOffer(data.sdp);
        } else if (data.candidate) {
          const target = pcRef.current;
          if (!target) return;
          if (!target.remoteDescription) pendingIce.push(data.candidate);
          else await target.addIceCandidate(new RTCIceCandidate(data.candidate));
        }
      }

      // Signals are handled one at a time: a candidate never meets a pc that an offer is replacing.
      const signals = { tail: Promise.resolve() };

      ws.onopen = () => {
        ws.send(JSON.stringify({ type: 'auth', ticket: ticketRes.ticket.ticket }));
      };

      ws.onmessage = (event) => {
        let msg: Record<string, unknown>;
        try {
          msg = JSON.parse(String(event.data)) as Record<string, unknown>;
        } catch {
          return;
        }

        if (msg.type === 'ready' && typeof msg.viewerCount === 'number') {
          setViewerCount(msg.viewerCount);
          setAttended(true);
          if (msg.hostOnline === false) {
            setStatus((prev) => (prev === 'live' ? prev : 'waiting'));
          } else {
            setStatus((prev) =>
              prev === 'reconnecting' || prev === 'waiting' ? 'connecting' : prev,
            );
          }
        } else if (msg.type === 'viewers' && typeof msg.count === 'number') {
          setViewerCount(msg.count);
        } else if (msg.type === 'signal' && msg.data) {
          const data = msg.data as {
            sdp?: { type: 'offer'; sdp: string };
            candidate?: RTCIceCandidateInit;
          };
          signals.tail = signals.tail
            .then(() => handleSignal(data))
            .catch((error: unknown) => {
              if (!closed.signal.aborted) reportBrowserError(error);
            });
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
        } else if (msg.type === 'kicked') {
          closeRoom('kicked');
        } else if (msg.type === 'ended') {
          closeRoom('ended');
        } else if (msg.type === 'error') {
          if (msg.code === 'ROOM_FULL') closeRoom('full');
          else if (msg.code === 'KICKED') closeRoom('kicked');
          else if (msg.code === 'CONTACT_BLOCKED') setError(tRef.current('errors.contactBlocked'));
          else if (msg.code === 'RATE_LIMIT') setError(tRef.current('errors.rateLimit'));
        }
      };

      ws.onerror = () => {
        if (!abort.signal.aborted && !closed.signal.aborted)
          setError(tRef.current('errors.generic'));
      };

      ws.onclose = (event) => {
        if (abort.signal.aborted || closed.signal.aborted) return;
        if (isServiceRestart(event.code)) restartRef.current.begin();
        if (isRecoverableLiveClose(event.code)) {
          scheduleReconnect();
        } else {
          closeRoom('ended');
        }
      };
    }

    void join();
    return () => {
      abort.abort();
      if (reconnectTimerRef.current) {
        clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
      }
      pcRef.current?.close();
      pcRef.current = null;
      wsRef.current?.close();
      wsRef.current = null;
    };
  }, [stream.id, retryKey, ownHost]);

  function handleSendComment(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    const clean = commentText.trim();
    if (!clean || wsRef.current?.readyState !== WebSocket.OPEN) return;
    wsRef.current.send(JSON.stringify({ type: 'comment', text: clean }));
    setCommentText('');
  }

  function handleReact(kind: LiveReactionKind) {
    if (wsRef.current?.readyState !== WebSocket.OPEN) return;
    wsRef.current.send(JSON.stringify({ type: 'react', kind }));
  }

  function toggleAudio() {
    const next = !muted;
    setMuted(next);
    if (videoRef.current) {
      videoRef.current.muted = next;
      if (!next) void videoRef.current.play().catch(() => undefined);
    }
  }

  async function handleReport(reason: string, details: string) {
    setError(null);
    const result = await reportAction(locale, {
      liveId: stream.id,
      reason,
      details,
      block: reportBlock,
    });
    if (result.ok) {
      setReporting(false);
      setReportBlock(false);
      setReported(true);
    } else {
      // The API's answer, not a made-up success: a Live it no longer accepts reports for says so.
      setError(result.gone ? t('viewer.reportGone') : t('errors.generic'));
    }
  }

  // The report form, in the room and on the screens after it (ended, removed): 30 minutes.
  const reportBox = !stream.mine ? (
    <div className={styles.reportBox}>
      {reported ? (
        <p className={styles.hint}>{t('viewer.reported')}</p>
      ) : !reporting ? (
        <div>
          <Button variant="secondary" size="sm" onClick={() => setReporting(true)}>
            {t('viewer.report')}
          </Button>
        </div>
      ) : (
        <>
          <ChoiceRow
            name="alsoBlock"
            id="live-also-block"
            checked={reportBlock}
            onChange={(event) => setReportBlock(event.target.checked)}
            label={t('viewer.alsoBlock')}
          />
          <ReportForm
            reasons={LIVE_REPORT_REASONS}
            onSend={handleReport}
            onCancel={() => {
              setReporting(false);
              setReportBlock(false);
            }}
          />
        </>
      )}
    </div>
  ) : null;

  if (
    status === 'ended' ||
    status === 'kicked' ||
    status === 'full' ||
    status === 'busy' ||
    status === 'unavailable'
  ) {
    const key =
      status === 'kicked'
        ? 'viewer.kicked'
        : status === 'full'
          ? 'viewer.full'
          : status === 'busy'
            ? 'viewer.busy'
            : status === 'unavailable'
              ? 'viewer.unavailable'
              : 'viewer.ended';
    // Only someone who was in the room can report it (the API answers 404 to anyone else).
    const canReport = (status === 'kicked' || (status === 'ended' && attended)) && !reportExpired;
    return (
      <Page width="wide" className={styles.page}>
        <section className={styles.notice}>
          <h1 className={styles.title}>{t(key)}</h1>
          {error ? (
            <p className={styles.error} role="alert">
              {error}
            </p>
          ) : null}
          {status === 'busy' ? (
            <Button
              onClick={() => {
                setError(null);
                setStatus('connecting');
                setRetryKey((value) => value + 1);
              }}
            >
              {t('viewer.retry')}
            </Button>
          ) : null}
          <Button href="/swipe/live" prefetch={false} variant="secondary">
            {t('backToDirectory')}
          </Button>
          {canReport ? reportBox : null}
        </section>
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
          {/* oxlint-disable-next-line jsx-a11y/media-has-caption -- live real-time WebRTC broadcast */}
          <video ref={videoRef} className={styles.video} autoPlay playsInline muted={muted} />

          <div className={styles.stageTop}>
            <span className={styles.hostChip}>
              <span className={styles.liveBadge}>
                <span className={styles.liveDot} aria-hidden="true" />
                {t('liveBadge')}
              </span>
              <a href={swipeProfileHref(locale, stream.host.nickname, ownHost)}>
                {stream.host.nickname}
              </a>
              {stream.host.verified ? <VerifiedBadge label={tv('verified')} /> : null}
            </span>
            <span className={styles.viewerPill}>{t('viewersCount', { count: viewerCount })}</span>
          </div>

          {status === 'connecting' || status === 'waiting' || status === 'reconnecting' ? (
            <div className={styles.stageCenter}>
              <p>
                {status === 'reconnecting'
                  ? t('viewer.reconnecting')
                  : status === 'waiting'
                    ? t('viewer.waitingHost')
                    : t('viewer.connecting')}
              </p>
            </div>
          ) : null}

          <div className={styles.floatingBar} aria-hidden="true">
            {reactions.map((item) => (
              <span key={item.id} className={styles.floatingEmoji}>
                {item.emoji}
              </span>
            ))}
          </div>

          <div className={styles.stageBottom}>
            <Button variant="secondary" size="sm" onDark onClick={toggleAudio}>
              {muted ? t('viewer.unmute') : t('viewer.mute')}
            </Button>
            <Button href="/swipe/live" prefetch={false} variant="secondary" size="sm" onDark>
              {t('viewer.leave')}
            </Button>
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
            <div className={styles.reactionsRow} aria-label={t('viewer.reactionsLabel')}>
              {LIVE_REACTIONS.map((kind) => (
                <button
                  key={kind}
                  type="button"
                  className={styles.reactButton}
                  onClick={() => handleReact(kind)}
                  aria-label={t(`reactions.${kind}`)}
                >
                  {LIVE_REACTION_EMOJI[kind]}
                </button>
              ))}
            </div>

            <form className={styles.compose} onSubmit={handleSendComment}>
              <input
                value={commentText}
                onChange={(event) => setCommentText(event.target.value)}
                maxLength={LIVE_COMMENT_MAX}
                placeholder={t('commentPlaceholder')}
                aria-label={t('commentPlaceholder')}
              />
              <Button type="submit" disabled={!commentText.trim()}>
                {t('send')}
              </Button>
            </form>

            {reportBox}
          </div>
        </aside>
      </div>
    </Page>
  );
}

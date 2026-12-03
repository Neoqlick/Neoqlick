'use client';

import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';
import { Link } from '@/i18n/navigation';
import type { LiveTicketResult } from '@/app/[locale]/swipe/live/actions';
import { VerifiedBadge } from '@/components/ui/VerifiedBadge';
import type { LiveCard } from '@/lib/api/swipe-social';
import {
  isRecoverableLiveClose,
  LIVE_COMMENT_MAX,
  LIVE_REACTION_EMOJI,
  LIVE_REACTIONS,
  LIVE_RECONNECT_BASE_MS,
  LIVE_RECONNECT_MAX,
  swipeLiveWsUrl,
  type LiveReactionKind,
} from '@/lib/swipe-live';
import { swipeProfileHref } from '@/lib/swipe-profile';
import { useScreenWakeLock } from '@/lib/wake-lock';
import { ReportForm } from './ReportForm';
import styles from './Live.module.css';

type LiveViewerProps = {
  locale: string;
  stream: LiveCard;
  ticketAction: (streamId: string) => Promise<LiveTicketResult>;
  reportAction: (
    locale: string,
    input: { liveId: string; reason: string; details?: string; block?: boolean },
  ) => Promise<{ ok: boolean }>;
};

type CommentItem = {
  id: string;
  from: { nickname: string; verified: boolean; isHost: boolean };
  text: string;
};

type FloatingReaction = { id: string; emoji: string };

const LIVE_REPORT_REASONS = [
  'MINOR',
  'NON_CONSENSUAL',
  'ILLEGAL',
  'HARASSMENT',
  'SPAM',
  'OTHER',
] as const;

/** Instagram-style Live viewer room: live WebRTC playback, comments, floating reactions & report. */
export function LiveViewer({ locale, stream, ticketAction, reportAction }: LiveViewerProps) {
  const t = useTranslations('Swipe.live');
  const tv = useTranslations('Swipe');

  const [status, setStatus] = useState<
    'connecting' | 'reconnecting' | 'live' | 'ended' | 'kicked' | 'full'
  >('connecting');
  const [viewerCount, setViewerCount] = useState(stream.viewerCount);
  const [muted, setMuted] = useState(true);
  const [comments, setComments] = useState<CommentItem[]>([]);
  const [commentText, setCommentText] = useState('');
  const [reactions, setReactions] = useState<FloatingReaction[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [reporting, setReporting] = useState(false);
  const [reportBlock, setReportBlock] = useState(false);
  const [reported, setReported] = useState(false);

  const videoRef = useRef<HTMLVideoElement>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const reconnectAttemptsRef = useRef(0);
  const tRef = useRef(t);
  useEffect(() => {
    tRef.current = t;
  }, [t]);
  const ticketActionRef = useRef(ticketAction);
  useEffect(() => {
    ticketActionRef.current = ticketAction;
  }, [ticketAction]);

  useScreenWakeLock(status === 'live' || status === 'connecting' || status === 'reconnecting');

  useEffect(() => {
    const abort = new AbortController();
    reconnectAttemptsRef.current = 0;

    function queueRetry() {
      if (abort.signal.aborted) return;
      const attempt = reconnectAttemptsRef.current + 1;
      if (attempt > LIVE_RECONNECT_MAX) {
        setStatus('ended');
        return;
      }
      reconnectAttemptsRef.current = attempt;
      setStatus('reconnecting');
      reconnectTimerRef.current = setTimeout(() => {
        reconnectTimerRef.current = null;
        if (!abort.signal.aborted) void join();
      }, LIVE_RECONNECT_BASE_MS * attempt);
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
        if (ticketRes.reason === 'kicked') setStatus('kicked');
        else setStatus('ended');
        return;
      }

      const pc = new RTCPeerConnection({ iceServers: ticketRes.ticket.iceServers });
      pcRef.current = pc;
      const pendingIce: RTCIceCandidateInit[] = [];
      const fallbackStream = typeof MediaStream !== 'undefined' ? new MediaStream() : null;
      const closed = new AbortController();

      function closeRoom(next: 'ended' | 'kicked' | 'full') {
        closed.abort();
        if (reconnectTimerRef.current) {
          clearTimeout(reconnectTimerRef.current);
          reconnectTimerRef.current = null;
        }
        pcRef.current?.close();
        pcRef.current = null;
        if (wsRef.current === ws) wsRef.current = null;
        if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
          ws.close();
        }
        setStatus(next);
      }

      function scheduleReconnect() {
        if (abort.signal.aborted || closed.signal.aborted) return;
        const attempt = reconnectAttemptsRef.current + 1;
        if (attempt > LIVE_RECONNECT_MAX) {
          closeRoom('ended');
          return;
        }
        reconnectAttemptsRef.current = attempt;
        closed.abort();
        pcRef.current?.close();
        pcRef.current = null;
        if (wsRef.current === ws) wsRef.current = null;
        if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
          ws.close();
        }
        setStatus('reconnecting');
        reconnectTimerRef.current = setTimeout(() => {
          reconnectTimerRef.current = null;
          if (!abort.signal.aborted) void join();
        }, LIVE_RECONNECT_BASE_MS * attempt);
      }

      pc.ontrack = (event) => {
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
          reconnectAttemptsRef.current = 0;
          setError(null);
          setStatus('live');
        }
      };

      pc.onconnectionstatechange = () => {
        if (pc.connectionState === 'failed' && !closed.signal.aborted) {
          scheduleReconnect();
        }
      };

      const ws = new WebSocket(swipeLiveWsUrl());
      wsRef.current = ws;

      pc.onicecandidate = (event) => {
        if (event.candidate && ws.readyState === WebSocket.OPEN) {
          ws.send(
            JSON.stringify({
              type: 'signal',
              data: { candidate: event.candidate.toJSON() },
            }),
          );
        }
      };

      ws.onopen = () => {
        ws.send(JSON.stringify({ type: 'auth', ticket: ticketRes.ticket.ticket }));
      };

      ws.onmessage = async (event) => {
        let msg: Record<string, unknown>;
        try {
          msg = JSON.parse(String(event.data)) as Record<string, unknown>;
        } catch {
          return;
        }

        if (msg.type === 'ready' && typeof msg.viewerCount === 'number') {
          setViewerCount(msg.viewerCount);
        } else if (msg.type === 'viewers' && typeof msg.count === 'number') {
          setViewerCount(msg.count);
        } else if (msg.type === 'signal' && msg.data) {
          const data = msg.data as {
            sdp?: { type: 'offer'; sdp: string };
            candidate?: RTCIceCandidateInit;
          };
          try {
            if (data.sdp) {
              await pc.setRemoteDescription(new RTCSessionDescription(data.sdp));
              while (pendingIce.length > 0) {
                const queued = pendingIce.shift();
                if (queued) await pc.addIceCandidate(new RTCIceCandidate(queued));
              }
              const answer = await pc.createAnswer();
              await pc.setLocalDescription(answer);
              if (ws.readyState === WebSocket.OPEN && pc.localDescription) {
                ws.send(
                  JSON.stringify({
                    type: 'signal',
                    data: { sdp: { type: 'answer', sdp: pc.localDescription.sdp } },
                  }),
                );
              }
            } else if (data.candidate) {
              if (!pc.remoteDescription) {
                pendingIce.push(data.candidate);
              } else {
                await pc.addIceCandidate(new RTCIceCandidate(data.candidate));
              }
            }
          } catch {
            // Ignore transient negotiation race.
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
  }, [stream.id]);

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
      setError(t('errors.generic'));
    }
  }

  if (status === 'ended' || status === 'kicked' || status === 'full') {
    const key =
      status === 'kicked' ? 'viewer.kicked' : status === 'full' ? 'viewer.full' : 'viewer.ended';
    return (
      <div className={styles.page}>
        <section className={styles.notice}>
          <h1 className={styles.title}>{t(key)}</h1>
          <Link href="/swipe/live" prefetch={false} className={styles.primary}>
            {t('backToDirectory')}
          </Link>
        </section>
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
          {/* oxlint-disable-next-line jsx-a11y/media-has-caption -- live real-time WebRTC broadcast */}
          <video ref={videoRef} className={styles.video} autoPlay playsInline muted={muted} />

          <div className={styles.stageTop}>
            <span className={styles.hostChip}>
              <span className={styles.liveBadge}>
                <span className={styles.liveDot} aria-hidden="true" />
                {t('liveBadge')}
              </span>
              <a href={swipeProfileHref(locale, stream.host.nickname)}>{stream.host.nickname}</a>
              {stream.host.verified ? <VerifiedBadge label={tv('verified')} /> : null}
            </span>
            <span className={styles.viewerPill}>{t('viewersCount', { count: viewerCount })}</span>
          </div>

          {status === 'connecting' || status === 'reconnecting' ? (
            <div className={styles.stageCenter}>
              <p>{status === 'reconnecting' ? t('viewer.reconnecting') : t('viewer.connecting')}</p>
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
            <button type="button" className={styles.stageControl} onClick={toggleAudio}>
              {muted ? t('viewer.unmute') : t('viewer.mute')}
            </button>
            <Link href="/swipe/live" prefetch={false} className={styles.stageControl}>
              {t('viewer.leave')}
            </Link>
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
                  aria-label={kind}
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
              <button type="submit" className={styles.primary} disabled={!commentText.trim()}>
                {t('send')}
              </button>
            </form>

            {!stream.mine ? (
              <div className={styles.reportBox}>
                {reported ? (
                  <p className={styles.hint}>{t('viewer.reported')}</p>
                ) : !reporting ? (
                  <div>
                    <button
                      type="button"
                      className={styles.ghost}
                      onClick={() => setReporting(true)}
                    >
                      {t('viewer.report')}
                    </button>
                  </div>
                ) : (
                  <>
                    <label className={styles.blockToggle}>
                      <input
                        type="checkbox"
                        checked={reportBlock}
                        onChange={(event) => setReportBlock(event.target.checked)}
                      />
                      <span>{t('viewer.alsoBlock')}</span>
                    </label>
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
            ) : null}
          </div>
        </aside>
      </div>
    </div>
  );
}

'use client';

import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { useRealtimeBusy } from '@/components/notifications/busy';
import type { LiveTicketResult } from '@/app/[locale]/swipe/live/actions';
import { reportBrowserError } from '@/components/layout/ErrorReporter';
import { ChoiceRow } from '@/components/ui/ChoiceRow';
import { Icon } from '@/components/ui/Icon';
import type { LiveCard } from '@/lib/api/swipe-social';
import { connectLive, type LiveConnection, type LiveEnd } from '@/lib/live-connection';
import { watchLive, type LiveMediaState } from '@/lib/live-media';
import {
  LIVE_REACTION_EMOJI,
  LIVE_REACTIONS,
  LIVE_REPORT_WINDOW_MS,
  swipeLiveWsUrl,
  type LiveReactionKind,
} from '@/lib/swipe-live';
import { useOwnHost } from '@/i18n/webapp-context';
import { swipeProfileHref } from '@/lib/swipe-profile';
import { useScreenWakeLock } from '@/lib/wake-lock';
import { ReportForm } from './ReportForm';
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

type LiveViewerProps = {
  locale: string;
  stream: LiveCard;
  /** The viewer's photo-blur switch: the host's photo is blurred as in the list. */
  blur: boolean;
  ticketAction: (streamId: string) => Promise<LiveTicketResult>;
  reportAction: (
    locale: string,
    input: { liveId: string; reason: string; details?: string; block?: boolean },
  ) => Promise<{ ok: boolean; gone?: boolean }>;
};

const LIVE_REPORT_REASONS = [
  'MINOR',
  'NON_CONSENSUAL',
  'ILLEGAL',
  'HARASSMENT',
  'SPAM',
  'OTHER',
] as const;

/** A viewer's room: the Live's video, its comments and reactions, and the report. */
export function LiveViewer({ locale, stream, blur, ticketAction, reportAction }: LiveViewerProps) {
  const ownHost = useOwnHost();
  const t = useTranslations('Swipe.live');

  const [media, setMedia] = useState<LiveMediaState | 'connecting'>('connecting');
  const [chatUp, setChatUp] = useState(true);
  const [over, setOver] = useState<LiveEnd | null>(null);
  const status = chatUp ? media : 'reconnecting';
  const [viewerCount, setViewerCount] = useState(stream.viewerCount);
  const [muted, setMuted] = useState(true);
  const [comments, setComments] = useState<CommentItem[]>([]);
  const [commentText, setCommentText] = useState('');
  const [reactions, setReactions] = useState<FloatingReaction[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [reporting, setReporting] = useState(false);
  /** The report's sheet in the room: it stays to say that the report was sent. */
  const [sheetOpen, setSheetOpen] = useState(false);
  const [reportError, setReportError] = useState<string | null>(null);
  const [reportBlock, setReportBlock] = useState(false);
  // The bell's polling and the app host's bar wait while a Live is on screen, not on its last notice.
  useRealtimeBusy(over === null);
  const [reported, setReported] = useState(false);
  const [attended, setAttended] = useState(false);
  const [endedAt, setEndedAt] = useState<number | null>(null);
  const [reportExpired, setReportExpired] = useState(false);
  const [retryKey, setRetryKey] = useState(0);

  const videoRef = useRef<HTMLVideoElement>(null);
  const liveRef = useRef<LiveConnection | null>(null);
  const tRef = useRef(t);
  useEffect(() => {
    tRef.current = t;
  }, [t]);
  const ticketActionRef = useRef(ticketAction);
  useEffect(() => {
    ticketActionRef.current = ticketAction;
  }, [ticketAction]);

  useScreenWakeLock(over === null);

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
    function handleMessage(msg: Record<string, unknown>) {
      if (msg.type === 'ready' && typeof msg.viewerCount === 'number') {
        setViewerCount(msg.viewerCount);
        setAttended(true);
      } else if (msg.type === 'viewers' && typeof msg.count === 'number') {
        setViewerCount(msg.count);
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
      } else if (msg.type === 'error') {
        if (msg.code === 'CONTACT_BLOCKED') setError(tRef.current('errors.contactBlocked'));
        else if (msg.code === 'RATE_LIMIT') setError(tRef.current('errors.rateLimit'));
      }
    }

    const live = connectLive({
      role: 'viewer',
      askTicket: () => ticketActionRef.current(stream.id),
      socketUrl: swipeLiveWsUrl(null, ownHost),
      openMedia: (access, events) =>
        watchLive(access, () => videoRef.current, events, reportBrowserError),
      onMessage: handleMessage,
      onChat: setChatUp,
      onMedia: setMedia,
      onEnd: (why) => {
        if (why === 'ended' || why === 'kicked') setEndedAt(Date.now());
        setOver(why);
      },
    });
    liveRef.current = live;
    return () => {
      liveRef.current = null;
      live.close();
    };
  }, [stream.id, retryKey, ownHost]);

  function handleSendComment(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    const clean = commentText.trim();
    if (clean && liveRef.current?.send({ type: 'comment', text: clean })) setCommentText('');
  }

  function handleReact(kind: LiveReactionKind) {
    liveRef.current?.send({ type: 'react', kind });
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
    setReportError(null);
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
      setReportError(result.gone ? t('viewer.reportGone') : t('errors.generic'));
    }
  }

  function closeReport() {
    setSheetOpen(false);
    setReporting(false);
    setReportBlock(false);
    setReportError(null);
  }

  const reportForm = (
    <>
      <ChoiceRow
        name="alsoBlock"
        id="live-also-block"
        checked={reportBlock}
        onChange={(event) => setReportBlock(event.target.checked)}
        label={t('viewer.alsoBlock')}
      />
      <ReportForm reasons={LIVE_REPORT_REASONS} onSend={handleReport} onCancel={closeReport} />
    </>
  );

  if (over) {
    // Only someone who was in the room can report it (the API answers 404 to anyone else).
    const canReport = (over === 'kicked' || (over === 'ended' && attended)) && !reportExpired;
    const problem = reportError ?? error;
    return (
      <LiveNotice title={t(`viewer.${over}`)} replacesLayer>
        {problem ? (
          <p className={styles.error} role="alert">
            {problem}
          </p>
        ) : null}
        {over === 'busy' ? (
          <Button
            onClick={() => {
              setError(null);
              setOver(null);
              setMedia('connecting');
              setChatUp(true);
              setRetryKey((value) => value + 1);
            }}
          >
            {t('viewer.retry')}
          </Button>
        ) : null}
        <Button href="/swipe/live" prefetch={false} variant="secondary">
          {t('backToDirectory')}
        </Button>
        {canReport && !stream.mine ? (
          <div className={styles.reportBox}>
            {reported ? (
              <p className={styles.hint}>{t('viewer.reported')}</p>
            ) : reporting ? (
              reportForm
            ) : (
              <div>
                <Button variant="secondary" size="sm" onClick={() => setReporting(true)}>
                  {t('viewer.report')}
                </Button>
              </div>
            )}
          </div>
        ) : null}
      </LiveNotice>
    );
  }

  return (
    <LiveLayer
      labelledBy="live-room-title"
      step="room"
      frame={
        <>
          <LiveVideo videoRef={videoRef} muted={muted} />
          {status !== 'live' ? (
            <LiveStatus>
              {status === 'reconnecting'
                ? t('viewer.reconnecting')
                : status === 'waiting'
                  ? t('viewer.waitingHost')
                  : t('viewer.connecting')}
            </LiveStatus>
          ) : null}
          <LiveReactionsRise reactions={reactions} />
        </>
      }
      sheet={
        sheetOpen ? (
          <LiveSheet title={t('viewer.report')} onClose={closeReport}>
            {reportError ? (
              <p className={room.error} role="alert">
                {reportError}
              </p>
            ) : null}
            {reported ? (
              <output className={room.sheetText}>{t('viewer.reported')}</output>
            ) : (
              reportForm
            )}
          </LiveSheet>
        ) : null
      }
    >
      <LiveTop
        locale={locale}
        host={stream.host}
        profileHref={swipeProfileHref(locale, stream.host.nickname, ownHost)}
        blur={blur}
        viewerCount={viewerCount}
        close={
          <Button
            href="/swipe/live"
            prefetch={false}
            variant="secondary"
            iconOnly
            onDark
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
          onClick={toggleAudio}
          aria-pressed={muted}
          aria-label={t('viewer.mute')}
          title={muted ? t('viewer.unmute') : t('viewer.mute')}
        >
          <Icon name={muted ? 'soundOff' : 'sound'} size="lg" />
        </Button>
        {stream.mine ? null : (
          <Button
            variant="secondary"
            iconOnly
            onDark
            onClick={() => {
              setReporting(true);
              setSheetOpen(true);
            }}
            aria-haspopup="dialog"
            aria-label={t('viewer.report')}
            title={t('viewer.report')}
          >
            <Icon name="flag" size="lg" />
          </Button>
        )}
      </div>
      <LiveComments comments={comments} />
      <LiveCompose text={commentText} onText={setCommentText} onSubmit={handleSendComment}>
        <fieldset className={room.reactionsRow} aria-label={t('viewer.reactionsLabel')}>
          {LIVE_REACTIONS.map((kind) => (
            <button
              key={kind}
              type="button"
              className={room.reactButton}
              onClick={() => handleReact(kind)}
              aria-label={t(`reactions.${kind}`)}
            >
              {LIVE_REACTION_EMOJI[kind]}
            </button>
          ))}
        </fieldset>
      </LiveCompose>
    </LiveLayer>
  );
}

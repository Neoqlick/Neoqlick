'use client';

import { useTranslations } from 'next-intl';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { useRealtimeBusy } from '@/components/notifications/busy';
import type { LiveTicketResult } from '@/app/[locale]/swipe/live/actions';
import { reportBrowserError } from '@/components/layout/ErrorReporter';
import { ChoiceRow } from '@/components/ui/ChoiceRow';
import { Icon } from '@/components/ui/Icon';
import type { LiveCard } from '@/lib/api/swipe-social';
import { connectLive, type LiveConnection, type LiveEnd } from '@/lib/live-connection';
import {
  soundRefused,
  watchLive,
  type LiveMediaState,
  type LiveSource,
  type LiveWatch,
} from '@/lib/live-media';
import {
  canAsk,
  guestErrorKey,
  LIVE_GO_WAIT_MS,
  LIVE_OFF_AIR_MS,
  LIVE_GUEST_ERROR_MS,
  wantsCamera,
} from '@/lib/live-stage';
import { LIVE_REPORT_WINDOW_MS, swipeLiveWsUrl } from '@/lib/swipe-live';
import { useOwnHost } from '@/i18n/webapp-context';
import { swipeProfileHref } from '@/lib/swipe-profile';
import { useScreenWakeLock } from '@/lib/wake-lock';
import { LiveShareSheet } from './LiveShareSheet';
import { parseViewerRows, type ViewerRow } from '@/lib/live-room';
import { LiveModeratorList, LiveQuestionSheet, questionRefusalKey } from './LiveQuestionParts';
import { useLiveQuestion } from './useLiveQuestion';
import { ReportForm } from './ReportForm';
import {
  LiveComments,
  LiveCompose,
  LiveInfo,
  LiveLayer,
  LiveNotice,
  LiveSheet,
  LiveStatus,
  LiveTop,
  ROOM_NAME_ID,
} from './LiveRoomParts';
import { LiveGuestSheet, LiveInvitationLine, LiveNotNowLine, LiveTiles } from './LiveStageParts';
import { useLiveCamera } from './useLiveCamera';
import { useLiveRoom } from './useLiveRoom';
import { useLiveStage } from './useLiveStage';
import { useLiveTiles } from './useLiveTiles';
import styles from './Live.module.css';
import room from './LiveRoom.module.css';

type LiveViewerProps = {
  locale: string;
  stream: LiveCard;
  /** The viewer's photo-blur switch: the host's photo is blurred as in the list. */
  blur: boolean;
  /** `stage`: this page is on camera and recovering: the ticket keeps its turn. */
  ticketAction: (streamId: string, stage?: boolean) => Promise<LiveTicketResult>;
  reportAction: (
    locale: string,
    input: {
      liveId: string;
      /** A comment of the room (a moderator's report of it). */
      commentId?: string;
      reason: string;
      details?: string;
      block?: boolean;
    },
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
  const [commentText, setCommentText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [reporting, setReporting] = useState(false);
  /** The report's sheet in the room: it stays to say that the report was sent. */
  const [sheetOpen, setSheetOpen] = useState(false);
  /**
   * "More" (Share and Report), the share sheet it opens, the question sheet and, for a moderator,
   * the viewers: one sheet at a time, with the report's.
   */
  const [panel, setPanel] = useState<'more' | 'share' | 'ask' | 'viewers' | null>(null);
  /** Who is watching, as a moderator may see them (the API leaves out whom they have a block with). */
  const [watchers, setWatchers] = useState<ViewerRow[]>([]);
  /** The comment a moderator is reporting; none for a report of the Live. */
  const [reportCommentId, setReportCommentId] = useState<string | null>(null);
  const [commentReported, setCommentReported] = useState(false);
  /** The comments this person reported: they do not see them again. */
  const [hiddenComments, setHiddenComments] = useState<ReadonlySet<string>>(new Set());
  const askField = useRef<HTMLInputElement>(null);
  const [reportError, setReportError] = useState<string | null>(null);
  const [reportBlock, setReportBlock] = useState(false);
  // The bell's polling and the app host's bar wait while a Live is on screen, not on its last notice.
  useRealtimeBusy(over === null);
  const [reported, setReported] = useState(false);
  const [attended, setAttended] = useState(false);
  const [endedAt, setEndedAt] = useState<number | null>(null);
  const [reportExpired, setReportExpired] = useState(false);
  const [retryKey, setRetryKey] = useState(0);

  const liveRef = useRef<LiveConnection | null>(null);
  const watchRef = useRef<LiveWatch | null>(null);
  /** Tells the question that another action went out, so an error is told apart from its own. */
  const sentOtherRef = useRef<() => void>(() => undefined);
  /**
   * Everything the room's hooks send goes through here: the answer to any of it can be an error,
   * and an error is the question's only when nothing else was sent after the question. A heart is
   * never answered with one.
   */
  const sender = useRef<LiveConnection | null>({
    send: (message) => {
      const sent = liveRef.current?.send(message) ?? false;
      if (sent && !['question', 'hearts', 'react'].includes(String(message.type))) {
        sentOtherRef.current();
      }
      return sent;
    },
    close: () => undefined,
  });
  const chat = useLiveRoom(sender, chatUp);
  const { handle: handleRoom, note } = chat;
  const asking = useLiveQuestion({
    ask: chat.ask,
    // Not refused in time: said once, in the person's own comments, and the sheet goes.
    onSent: useCallback(() => {
      note('questionSent');
      setPanel((now) => (now === 'ask' ? null : now));
    }, [note]),
  });
  const { handleError: handleQuestionError, cancel: cancelQuestion } = asking;
  useEffect(() => {
    sentOtherRef.current = asking.otherSent;
  }, [asking.otherSent]);
  const guestStage = useLiveStage(sender);
  const { stage, stageRef, wantRef, leave } = guestStage;
  const { handle: handleStage } = guestStage;
  const tiles = useLiveTiles(() => watchRef.current?.sync());
  const { onPeople, onGuests } = tiles;
  /** The place the server gave this page while it is on camera (the room says it). */
  const [selfSlot, setSelfSlot] = useState<number | null>(null);
  /** "Go live" was pressed and the server has not answered. */
  const [going, setGoing] = useState(false);
  const goingRef = useRef(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  /** An offer that comes while the report is open waits: the camera stays shut until it closes. */
  /** On camera: the controls of a guest, and a tile of this page's own. */
  const guest = stage.you === 'guest';
  /** A moderator with the tools: not while on camera, where only the guest's buttons are. */
  const tools = chat.moderator && !guest;
  /** The viewers sheet goes with the tools; every other sheet stays as it was. */
  const panelNow = panel === 'viewers' && !tools ? null : panel;
  // It goes for good, so that a person named again does not find it open.
  if (panel === 'viewers' && !tools) setPanel(null);
  const askOpenRef = useRef(false);
  useEffect(() => {
    askOpenRef.current = panelNow === 'ask';
  });
  const offerShown = stage.you === 'offered' && !sheetOpen && panelNow === null;
  const panelTitle =
    panelNow === 'share'
      ? t('share.title')
      : panelNow === 'ask'
        ? t('ask.title')
        : panelNow === 'viewers'
          ? t('studio.viewersHeading', { count: watchers.length })
          : t('share.more');
  const camera = useLiveCamera({
    enabled: over === null && (stage.you === 'guest' || offerShown),
    cast: () => watchRef.current,
    onError: setCameraError,
  });
  const cameraRef = useRef(camera);
  useEffect(() => {
    cameraRef.current = camera;
  });
  /** What a guest sends: the page's own camera and microphone, never before "Go live". */
  const [source] = useState<LiveSource>(() => ({
    tracks: () => cameraRef.current.mediaRef.current?.getTracks() ?? [],
    isOff: (kind) =>
      kind === 'video' ? cameraRef.current.camOffRef.current : cameraRef.current.micOffRef.current,
  }));
  /** A short word about a request that was refused, in the place where the room's errors show. */
  const errorTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(errorTimer.current), []);
  const showGuestError = useCallback((text: string) => {
    clearTimeout(errorTimer.current);
    setError(text);
    // Only its own text goes: a later error of another thing stays.
    errorTimer.current = setTimeout(
      () => setError((now) => (now === text ? null : now)),
      LIVE_GUEST_ERROR_MS,
    );
  }, []);
  /** The way back to watching, for what is not a button (the API took this page off the air). */
  const backRef = useRef<() => void>(() => undefined);
  /** When this page's turn on camera ended with the person still a viewer of this Live. */
  const offAirRef = useRef<number | null>(null);
  /** The person ended their turn from here and the server has not said so yet. */
  const turnEndedRef = useRef(false);
  const tRef = useRef(t);
  useEffect(() => {
    tRef.current = t;
  }, [t]);
  const ticketActionRef = useRef(ticketAction);
  useEffect(() => {
    ticketActionRef.current = ticketAction;
  }, [ticketAction]);

  /** The camera and the picture of this page go now, whatever the way out. */
  const leaveStage = useCallback(() => {
    // Whether anything of this page was open or on the air: otherwise there is nothing to take off.
    const was = goingRef.current || cameraRef.current.mediaRef.current !== null;
    goingRef.current = false;
    setGoing(false);
    setCameraError(null);
    cameraRef.current.stop();
    // The camera is gone first, so the room finds nothing to send and takes it off the air.
    if (was) watchRef.current?.sync();
  }, []);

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
      // A new room: what was asked of the one before is not answered by this one.
      if (msg.type === 'ready') cancelQuestion();
      handleRoom(msg);
      const next = handleStage(msg);
      if (msg.type === 'ready' || msg.type === 'guests') onGuests(next.on);
      if (next.v3 && (msg.type === 'ready' || msg.type === 'guest-you')) {
        // Every way back to watching ends here: the answer of the server, or a page that reconnected.
        if (!wantsCamera(next.you)) leaveStage();
        // Not "gone": there another tab or another Live of the same person has the media now.
        // The server has ended it, whatever the cause: no later ticket is the one that does.
        if (msg.type === 'guest-you' && msg.state === 'viewer') turnEndedRef.current = false;
        if (next.why === 'left' || next.why === 'off' || next.why === 'refused') {
          offAirRef.current = Date.now();
        } else if (next.you === 'guest') {
          goingRef.current = false;
          setGoing(false);
          // The turn is on: the room sends what the page has.
          watchRef.current?.sync();
        }
      }
      if (msg.type === 'error' && !wantRef.current) {
        const key = guestErrorKey(msg.code);
        if (key) showGuestError(tRef.current(key));
      }
      if (msg.type === 'ready' && typeof msg.viewerCount === 'number') {
        setViewerCount(msg.viewerCount);
        setAttended(true);
      } else if (msg.type === 'viewers' && typeof msg.count === 'number') {
        setViewerCount(msg.count);
      } else if (msg.type === 'error') {
        // A refusal of the question that is waiting is that question's: its sheet says it and the
        // draft stays. One after the line "Question sent" is said where the room's errors go.
        const mine = handleQuestionError(msg.code);
        if (mine.question) {
          // Also when its sheet was closed meanwhile: the refusal is said where the room's errors go.
          if (mine.late || !askOpenRef.current) {
            setError(tRef.current(questionRefusalKey(String(msg.code))));
          }
        } else if (msg.code === 'CONTACT_BLOCKED') {
          setError(tRef.current('errors.contactBlocked'));
        } else if (msg.code === 'RATE_LIMIT') {
          setError(tRef.current('errors.rateLimit'));
        } else if (msg.code === 'FORBIDDEN') {
          showGuestError(tRef.current('moderator.refused'));
        } else if (msg.code === 'VIEWER_GONE') {
          showGuestError(tRef.current('moderator.gone'));
        } else if (msg.code === 'COMMENT_GONE') {
          showGuestError(tRef.current('moderator.commentGone'));
        } else if (msg.code === 'UNAVAILABLE') {
          showGuestError(tRef.current('guest.refused'));
        }
      }
      // A moderator's list of who is watching (the host's page keeps its own in the studio).
      if (msg.type === 'ready') {
        setWatchers(parseViewerRows(msg.viewers));
      } else if (msg.type === 'viewers' && Array.isArray(msg.list)) {
        setWatchers(parseViewerRows(msg.list));
      } else if (msg.type === 'viewer-left' && typeof msg.viewerId === 'string') {
        setWatchers((now) => now.filter((row) => row.viewerId !== msg.viewerId));
      } else if (msg.type === 'moderator' && typeof msg.viewerId === 'string') {
        setWatchers((now) =>
          now.map((row) =>
            row.viewerId === msg.viewerId ? { ...row, moderator: msg.on === true } : row,
          ),
        );
      }
    }

    const live = connectLive({
      role: 'viewer',
      // A page on camera says so with every ticket, also when only its chat recovers: any other
      // ticket ends its turn.
      askTicket: async () => {
        const plain = !wantRef.current;
        const answer = await ticketActionRef.current(stream.id, wantRef.current);
        // The first plain ticket that works after a turn is what ends it for the API: the time
        // off the air starts there, however long the chat was down before.
        if (answer.ok && plain && turnEndedRef.current) {
          turnEndedRef.current = false;
          offAirRef.current = Date.now();
        }
        return answer;
      },
      socketUrl: swipeLiveWsUrl(null, ownHost),
      openMedia: (access, events) => {
        const watch = watchLive(
          access,
          {
            video: tiles.video,
            source: () =>
              wantRef.current &&
              stageRef.current.you === 'guest' &&
              cameraRef.current.mediaRef.current
                ? source
                : null,
          },
          {
            ...events,
            onPeople,
            onSelf: setSelfSlot,
            onSoundBlocked: () => setMuted(true),
            onLost: (why) => {
              // Taken off the air by the API (the turn ended and the media stayed): this page is a
              // viewer again, and the next ticket is a plain one.
              if (why === 'removed') backRef.current();
              events.onLost(why);
            },
          },
          reportBrowserError,
        );
        watchRef.current = watch;
        return watch;
      },
      rejoins: () => {
        const at = offAirRef.current;
        // Once per turn: two pages of a person never throw each other out in turns.
        offAirRef.current = null;
        return at !== null && Date.now() - at < LIVE_OFF_AIR_MS;
      },
      onMessage: handleMessage,
      onChat: (up) => {
        // A question that waits for a refusal cannot get one from a chat that is gone.
        if (!up) cancelQuestion();
        setChatUp(up);
      },
      onMedia: setMedia,
      onEnd: (why) => {
        if (why === 'ended' || why === 'kicked') setEndedAt(Date.now());
        leaveStage();
        setOver(why);
      },
    });
    liveRef.current = live;
    return () => {
      liveRef.current = null;
      watchRef.current = null;
      live.close();
    };
  }, [
    stream.id,
    retryKey,
    ownHost,
    handleRoom,
    handleStage,
    onGuests,
    onPeople,
    stageRef,
    wantRef,
    showGuestError,
    source,
    tiles.video,
    leaveStage,
    handleQuestionError,
    cancelQuestion,
  ]);

  function handleSendComment(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    const clean = commentText.trim();
    if (clean && sender.current?.send({ type: 'comment', text: clean })) {
      setCommentText('');
    }
  }

  /** The one sound button: every picture on screen is heard or none. */
  function setSound(on: boolean) {
    setMuted(!on);
    for (const element of tiles.all()) {
      element.muted = !on;
      if (on) {
        // A browser that will not play with sound plays muted, and the sound button says so.
        void element.play().catch((reason: unknown) => {
          // Only a refusal: a play that was interrupted by a new source is not one.
          if (!soundRefused(reason)) return;
          element.muted = true;
          setMuted(true);
          void element.play().catch(() => undefined);
        });
      }
    }
  }

  function toggleAudio() {
    setSound(muted);
  }

  /** "Go live": the preview is ready, and pressing it is the guest's consent. */
  function handleGo() {
    // A gesture: the sound of the others starts now.
    setSound(true);
    turnEndedRef.current = false;
    goingRef.current = true;
    setGoing(true);
    if (!guestStage.go()) {
      goingRef.current = false;
      setGoing(false);
    }
  }

  /**
   * "Back to watching" and "Cancel": this page is a viewer at once and its camera goes, whatever the
   * chat does; the server is told as soon as it can be.
   */
  function handleBack() {
    // Also before the answer to "Go live": the turn may be open without this page knowing.
    if (stageRef.current.you === 'guest' || wantRef.current) turnEndedRef.current = true;
    guestStage.leave();
    leaveStage();
  }
  useEffect(() => {
    backRef.current = () => {
      const you = stageRef.current.you;
      if (wantRef.current || you === 'guest' || you === 'offered') {
        guestStage.leave();
        leaveStage();
      }
    };
  });

  // A "Go live" the server never answers is not waited for for ever.
  useEffect(() => {
    if (!going) return undefined;
    const timer = setTimeout(() => {
      turnEndedRef.current = true;
      leave();
      leaveStage();
      showGuestError(tRef.current('guest.refused'));
    }, LIVE_GO_WAIT_MS);
    return () => clearTimeout(timer);
  }, [going, leave, leaveStage, showGuestError]);

  async function handleReport(reason: string, details: string) {
    setReportError(null);
    const commentId = reportCommentId;
    const result = await reportAction(locale, {
      liveId: stream.id,
      ...(commentId ? { commentId } : {}),
      reason,
      details,
      block: reportBlock,
    });
    if (result.ok) {
      setReporting(false);
      setReportBlock(false);
      if (commentId) {
        // The comment is gone from this person's screen, and the sheet says the report was sent.
        setCommentReported(true);
        setHiddenComments((now) => new Set(now).add(commentId));
      } else {
        setReported(true);
      }
    } else {
      // The API's answer, not a made-up success: a Live (or a comment) it no longer accepts
      // reports for says so, in words of its own.
      setReportError(
        result.gone
          ? t(commentId ? 'viewer.reportCommentGone' : 'viewer.reportGone')
          : t('errors.generic'),
      );
    }
  }

  /** A moderator's "Report" under a comment: the report sheet, for that comment. */
  function reportComment(commentId: string) {
    setReportCommentId(commentId);
    setCommentReported(false);
    setReportError(null);
    setReporting(true);
    setSheetOpen(true);
  }

  function closeReport() {
    setSheetOpen(false);
    setReportCommentId(null);
    setReporting(false);
    setReportBlock(false);
    setReportError(null);
  }

  /** Only while the host's page takes questions and comments are on: one switch for both. */
  const questionButton =
    chat.v4 && chat.asking && chat.commentsOn ? (
      <Button
        variant="secondary"
        iconOnly
        onDark
        onClick={() => setPanel('ask')}
        aria-haspopup="dialog"
        aria-label={t('ask.title')}
        title={t('ask.title')}
      >
        <Icon name="help" size="lg" />
      </Button>
    ) : null;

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

  const people = tiles.tiles(
    { nickname: stream.host.nickname, verified: stream.host.verified },
    guest ? selfSlot : null,
    !camera.camOff,
  );
  return (
    <LiveLayer
      labelledBy={stream.title ? 'live-room-title' : ROOM_NAME_ID}
      step="room"
      hearts={chat.hearts}
      crowded={people.length > 1}
      frame={
        <>
          <LiveTiles
            tiles={people}
            muted={muted}
            remoteRef={tiles.refFor}
            ownRef={camera.bindVideo}
            mirrored={camera.facingMode === 'user'}
            onOwnSize={camera.keepUpright}
            hostStatus={
              status === 'waiting' ? <LiveStatus>{t('viewer.waitingHost')}</LiveStatus> : undefined
            }
          />
          {status === 'reconnecting' || status === 'connecting' ? (
            <LiveStatus>
              {status === 'reconnecting' ? t('viewer.reconnecting') : t('viewer.connecting')}
            </LiveStatus>
          ) : null}
        </>
      }
      onPictureTap={chat.tapHeart}
      sheet={
        offerShown ? (
          <LiveGuestSheet
            ready={camera.ready}
            error={cameraError}
            going={going}
            videoRef={camera.bindVideo}
            mirrored={camera.facingMode === 'user'}
            onSize={camera.keepUpright}
            onGo={handleGo}
            onCancel={handleBack}
            looks={
              camera.looksAvailable ? { look: camera.look, onPick: camera.setLook } : undefined
            }
          />
        ) : panelNow !== null ? (
          <LiveSheet
            title={panelTitle}
            onClose={() => setPanel(null)}
            focusRef={panelNow === 'ask' ? askField : undefined}
            action={
              panelNow === 'viewers' ? (
                // The host's switch, in the sheet so the buttons over the picture stay few.
                <Button variant="secondary" size="sm" onClick={chat.toggleComments}>
                  {chat.commentsOn ? t('studio.commentsOff') : t('studio.commentsOn')}
                </Button>
              ) : undefined
            }
          >
            {panelNow === 'share' ? (
              <LiveShareSheet locale={locale} liveId={stream.id} blur={blur} />
            ) : panelNow === 'ask' ? (
              <LiveQuestionSheet
                draft={asking.draft}
                onDraft={(text) => {
                  asking.setDraft(text);
                  if (asking.refused) asking.clearRefusal();
                }}
                onSend={asking.send}
                sending={asking.sending}
                error={asking.refused ? t(questionRefusalKey(asking.refused)) : null}
                fieldRef={askField}
              />
            ) : panelNow === 'viewers' ? (
              <LiveModeratorList people={watchers} onRemove={chat.removeViewer} />
            ) : (
              <div className={room.sheetActions}>
                <Button variant="secondary" onClick={() => setPanel('share')}>
                  {t('share.share')}
                </Button>
                <Button
                  variant="secondary"
                  onClick={() => {
                    setPanel(null);
                    setReporting(true);
                    setSheetOpen(true);
                  }}
                >
                  {t('share.report')}
                </Button>
              </div>
            )}
          </LiveSheet>
        ) : sheetOpen ? (
          <LiveSheet
            title={reportCommentId ? t('moderator.reportComment') : t('viewer.report')}
            onClose={closeReport}
          >
            {reportError ? (
              <p className={room.error} role="alert">
                {reportError}
              </p>
            ) : null}
            {(reportCommentId ? commentReported : reported) ? (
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
      <LiveInfo
        title={{ id: 'live-room-title', text: stream.title }}
        pinned={chat.pinned}
        question={chat.v4 ? chat.shown : null}
        error={error ?? (guest ? cameraError : null)}
      />
      <div className={room.controls} data-live-controls>
        {guest ? (
          <>
            <Button
              variant="secondary"
              iconOnly
              onDark
              onClick={camera.toggleMic}
              aria-pressed={camera.micMuted}
              aria-label={t('studio.muteMic')}
              title={camera.micMuted ? t('studio.unmuteMic') : t('studio.muteMic')}
            >
              <Icon name={camera.micMuted ? 'micOff' : 'mic'} size="lg" />
            </Button>
            <Button
              variant="secondary"
              iconOnly
              onDark
              onClick={camera.toggleCam}
              aria-pressed={camera.camOff}
              aria-label={t('studio.camOff')}
              title={camera.camOff ? t('studio.camOn') : t('studio.camOff')}
            >
              <Icon name={camera.camOff ? 'videoOff' : 'video'} size="lg" />
            </Button>
            <Button
              variant="secondary"
              iconOnly
              onDark
              disabled={camera.switching}
              onClick={() => void camera.flip()}
              aria-label={t('studio.flipCam')}
              title={t('studio.flipCam')}
            >
              <Icon name="flip" size="lg" />
            </Button>
          </>
        ) : null}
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
        {guest ? null : canAsk(stage) ? (
          <Button
            variant="secondary"
            iconOnly
            onDark
            onClick={() => (stage.you === 'asking' ? guestStage.unask() : guestStage.ask())}
            aria-pressed={stage.you === 'asking'}
            aria-label={t('guest.ask')}
            title={stage.you === 'asking' ? t('guest.asked') : t('guest.ask')}
          >
            <Icon name="userPlus" size="lg" />
          </Button>
        ) : null}
        {guest || stream.mine ? null : questionButton}
        {tools ? (
          <Button
            variant="secondary"
            iconOnly
            onDark
            onClick={() => setPanel('viewers')}
            aria-haspopup="dialog"
            aria-label={t('studio.viewersHeading', { count: watchers.length })}
            title={t('studio.viewersHeading', { count: watchers.length })}
          >
            <Icon name="users" size="lg" />
          </Button>
        ) : null}
        {stream.mine ? null : stream.share && !guest ? (
          // The API can share this Live in a chat: the report goes behind "More" with Share, so the
          // row has the buttons it had. A guest on camera cannot share and keeps the report button.
          <Button
            variant="secondary"
            iconOnly
            onDark
            onClick={() => setPanel('more')}
            aria-haspopup="dialog"
            aria-label={t('share.more')}
            title={t('share.more')}
          >
            <Icon name="more" size="lg" />
          </Button>
        ) : (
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
        {guest ? (
          <Button
            variant="danger"
            iconOnly
            onClick={handleBack}
            aria-label={t('guest.back')}
            title={t('guest.back')}
          >
            <Icon name="stop" size="lg" />
          </Button>
        ) : null}
      </div>
      <LiveComments
        lines={chat.lines}
        hidden={hiddenComments}
        moderation={
          tools
            ? {
                onReport: reportComment,
                onRemove: (commentId) => chat.removeCommentAuthor(commentId),
              }
            : undefined
        }
      />
      <LiveCompose
        text={commentText}
        onText={setCommentText}
        onSubmit={handleSendComment}
        commentsOn={chat.commentsOn}
        above={
          stage.v3 && stage.you === 'invited' ? (
            <LiveInvitationLine
              host={stream.host.nickname}
              onJoin={guestStage.ask}
              onNotNow={guestStage.unask}
            />
          ) : guestStage.notNow ? (
            <LiveNotNowLine />
          ) : undefined
        }
        heart={
          <Button
            variant="secondary"
            iconOnly
            onDark
            className={room.heartButton}
            onClick={chat.tapHeart}
            data-pulse={chat.pulsing || undefined}
            aria-label={t('viewer.heart')}
          >
            <Icon name="heartFilled" size="lg" />
          </Button>
        }
      />
    </LiveLayer>
  );
}

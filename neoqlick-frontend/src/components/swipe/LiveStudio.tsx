'use client';

import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState, useSyncExternalStore, useTransition } from 'react';
import { guestErrorKey, LIVE_GUEST_ERROR_MS } from '@/lib/live-stage';
import { Button } from '@/components/ui/Button';
import { useRealtimeBusy } from '@/components/notifications/busy';
import type {
  GoLiveResult,
  LiveTicketResult,
  StartLiveResult,
} from '@/app/[locale]/swipe/live/actions';
import { reportBrowserError } from '@/components/layout/ErrorReporter';
import { Icon } from '@/components/ui/Icon';
import { VerifiedBadge } from '@/components/ui/VerifiedBadge';
import type { LiveCard, LiveSummary, LiveTicket } from '@/lib/api/swipe-social';
import { connectLive, type LiveConnection } from '@/lib/live-connection';
import {
  broadcastLive,
  soundRefused,
  type LiveBroadcast,
  type LiveMediaState,
} from '@/lib/live-media';
import {
  LIVE_RECORDING_WAIT_MS,
  readRecordChoice,
  recordSent,
  recordSentence,
  subscribeRecordChoice,
  writeRecordChoice,
} from '@/lib/live-recording';
import { LIVE_TITLE_MAX, swipeLiveWsUrl } from '@/lib/swipe-live';
import { useOwnHost } from '@/i18n/webapp-context';
import { useScreenWakeLock } from '@/lib/wake-lock';
import {
  LiveComments,
  LiveCompose,
  LiveInfo,
  LiveLayer,
  LiveNotice,
  LivePracticeFoot,
  LiveSheet,
  LiveStatus,
  LiveTop,
  ROOM_NAME_ID,
} from './LiveRoomParts';
import { parseViewerRows, type ViewerRow } from '@/lib/live-room';
import { LiveQuestionList } from './LiveQuestionParts';
import { LiveEndedPage } from './LiveEndedPage';
import { LiveScheduleSheet, type ScheduleApi } from './LiveScheduleSheet';
import { LiveShareSheet } from './LiveShareSheet';
import { LiveRequestLine, LiveTiles } from './LiveStageParts';
import { useLiveCamera } from './useLiveCamera';
import { useLiveRoom } from './useLiveRoom';
import { useLiveStage } from './useLiveStage';
import { usePracticeSignals } from './usePracticeSignals';
import { useLiveTiles } from './useLiveTiles';
import styles from './Live.module.css';
import room from './LiveRoom.module.css';

type LiveStudioProps = {
  locale: string;
  nickname: string;
  /** The person's photo-blur switch: their own photo is blurred as everywhere else. */
  blur: boolean;
  existingStream?: LiveCard | null;
  /** The API takes a practice: without it neither "More" nor "Practice" is drawn. */
  canPractice?: boolean;
  /** The API can record a Live now (`can.record`): without it the page says it will not be. */
  canRecord?: boolean;
  /** The API takes scheduled Lives (and the page gives their routes): "Schedule a Live". */
  scheduleApi?: ScheduleApi;
  startAction: (
    locale: string,
    input: { title?: string; fallbackTitle?: string; practice?: boolean; record?: boolean },
  ) => Promise<StartLiveResult>;
  endAction: (locale: string, streamId: string) => Promise<{ ok: boolean }>;
  ticketAction?: (streamId: string) => Promise<LiveTicketResult>;
  /** "Go live" in a practice. */
  goAction?: (locale: string, streamId: string, record?: boolean) => Promise<GoLiveResult>;
  /** The summary of the Live that just ended: absent, or an answer that is not one, is no summary. */
  summaryAction?: (streamId: string) => Promise<{ ok: true; summary: LiveSummary } | { ok: false }>;
  /** The card of the host's own room, for a "Go live" that got no answer. */
  cardAction?: (
    streamId: string,
  ) => Promise<{ ok: true; stream: LiveCard } | { ok: false; gone: boolean }>;
};

/** How long the page waits before it asks for the summary again. */
const SUMMARY_RETRY_MS = 1500;

/**
 * Where a room is between the practice and the Live. `practice`: the room is the host's alone, and
 * the page says so. `going`: "Go live" was pressed and has no answer yet. `unsure`: the answer was
 * lost and the card could not be read; the page says nothing it does not know. `live`: on air, and
 * final: nothing that was read before brings the practice back.
 */
type Phase = 'practice' | 'going' | 'unsure' | 'live';

/** The studio of a Live: the camera's preview, then the broadcast and its chat. */
export function LiveStudio({
  locale,
  nickname,
  blur,
  existingStream = null,
  canPractice = false,
  canRecord = false,
  scheduleApi,
  startAction,
  endAction,
  ticketAction,
  goAction,
  cardAction,
  summaryAction,
}: LiveStudioProps) {
  const ownHost = useOwnHost();
  const t = useTranslations('Swipe.live');
  const tv = useTranslations('Swipe');

  const [existing, setExisting] = useState<LiveCard | null>(existingStream);
  const [title, setTitle] = useState('');

  const [stream, setStream] = useState<LiveCard | null>(null);
  const [ended, setEnded] = useState(false);
  const [phase, setPhaseState] = useState<Phase>('live');
  const phaseRef = useRef<Phase>('live');
  /** Read again where the answer of a request has been waited for: it can have changed. */
  const phaseNow = (): Phase => phaseRef.current;
  const setPhase = (next: Phase) => {
    phaseRef.current = next;
    setPhaseState(next);
  };
  /** What ended was a practice: its words, not the Live's. */
  const [endedPractice, setEndedPractice] = useState(false);
  /** What the host reads once their Live has ended; null until it comes, and for good if it never does. */
  const [summary, setSummary] = useState<LiveSummary | null>(null);
  const endedStreamId = ended && !endedPractice ? (stream?.id ?? null) : null;
  useEffect(() => {
    if (!endedStreamId || !summaryAction) return undefined;
    let over = false;
    const retries: ReturnType<typeof setTimeout>[] = [];
    // The API may not have finished ending when the page asks: one more try is enough. A failure,
    // a rejected action (no network) and a 404 all leave the ordinary ended page.
    const ask = async (more: boolean) => {
      const answer = await summaryAction(endedStreamId).catch(() => ({ ok: false as const }));
      if (over) return;
      if (answer.ok) setSummary(answer.summary);
      else if (more) retries.push(setTimeout(() => void ask(false), SUMMARY_RETRY_MS));
    };
    void ask(true);
    return () => {
      over = true;
      for (const retry of retries) clearTimeout(retry);
    };
  }, [endedStreamId, summaryAction]);
  const [setupSheet, setSetupSheet] = useState<'none' | 'more' | 'schedule'>('none');
  // "Schedule a Live" opens from inside "More", which it replaces: when it closes, the focus goes
  // to the button that opened "More", not to the room.
  const moreRef = useRef<HTMLButtonElement>(null);
  const wasScheduling = useRef(false);
  useEffect(() => {
    if (setupSheet === 'none' && wasScheduling.current) moreRef.current?.focus();
    wasScheduling.current = setupSheet === 'schedule';
  }, [setupSheet]);
  const practising = stream !== null && phase !== 'live';
  const [chatUp, setChatUp] = useState(true);
  const [media, setMedia] = useState<LiveMediaState | 'connecting'>('connecting');
  // The bell's polling waits while the person is live.
  useRealtimeBusy(stream !== null && !ended);
  const [error, setError] = useState<string | null>(null);
  /** The last thing asked about a comment was an invitation, not a pin: what "gone" is about. */
  const invitingRef = useRef(false);
  /** Waiting for a tap to bring the sound back: what stops waiting. */
  const hearing = useRef<(() => void) | null>(null);
  useEffect(() => () => hearing.current?.(), []);
  const errorTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(errorTimer.current), []);
  const [viewers, setViewers] = useState<ViewerRow[]>([]);
  /** Ahead of the names in a big Live, where those come once a second. */
  const [viewerCount, setViewerCount] = useState(0);
  const [commentText, setCommentText] = useState('');
  const [ending, setEnding] = useState(false);
  /** The open sheet of the room: who is watching, or the question before ending. */
  const [sheet, setSheet] = useState<'none' | 'viewers' | 'share' | 'end'>('none');
  const [pending, startTransition] = useTransition();
  /** The person whose options are open under their row: one at a time. */
  const [optionsOf, setOptionsOf] = useState<string | null>(null);

  const keepRef = useRef<HTMLButtonElement>(null);
  const liveRef = useRef<LiveConnection | null>(null);
  const chat = useLiveRoom(liveRef, chatUp);
  const { handle: handleRoom } = chat;
  // The host's choice, remembered in this browser only; the page that has not read it says "recorded".
  const recordChosen = useSyncExternalStore(subscribeRecordChoice, readRecordChoice, () => true);
  /** Which of the three sentences the page is showing: what is sent is what it says. */
  const sentence = recordSentence(recordChosen, canRecord);
  const declaration = t(
    sentence === 'recorded'
      ? 'studio.declaration'
      : sentence === 'notChosen'
        ? 'studio.declarationOff'
        : 'studio.declarationCannot',
  );
  /** The page asked for the recording when it started: only then is "not recorded" news. */
  const [askedRecord, setAskedRecord] = useState(false);
  /** The recorder had no word for this long. */
  const [recorderLate, setRecorderLate] = useState(false);
  const onAir = stream !== null && phase === 'live' && !ended;
  const waitingRecorder = onAir && askedRecord && stream.record === true && !chat.recording;
  useEffect(() => {
    if (!waitingRecorder) return undefined;
    const timer = setTimeout(() => setRecorderLate(true), LIVE_RECORDING_WAIT_MS);
    return () => {
      clearTimeout(timer);
      setRecorderLate(false);
    };
  }, [waitingRecorder]);
  /** Asked for, and the API said no (disk, too many recordings) or the recorder is not starting. */
  const notRecorded =
    onAir && askedRecord && (stream.record !== true || (recorderLate && !chat.recording));
  const castRef = useRef<LiveBroadcast | null>(null);
  const guestStage = useLiveStage(liveRef);
  const { stage } = guestStage;
  const { handle: handleStage } = guestStage;
  const tiles = useLiveTiles(() => castRef.current?.sync());
  const { onPeople, onGuests } = tiles;
  const camera = useLiveCamera({
    // Nobody goes live while another Live of theirs is open.
    enabled: !existing,
    cast: () => castRef.current,
    onError: setError,
  });
  const signals = usePracticeSignals({
    cast: () => castRef.current,
    enabled: phase === 'practice' && !ended,
    micOff: camera.micMuted,
  });
  const unmountedRef = useRef(false);
  const tRef = useRef(t);
  useEffect(() => {
    tRef.current = t;
  }, [t]);

  useScreenWakeLock(Boolean(stream && !ended));

  function stopMediaAndRoom() {
    const live = liveRef.current;
    liveRef.current = null;
    castRef.current = null;
    live?.close();
    camera.stop();
  }

  // Release the camera, the broadcast and the chat only on real unmount (never on RSC/i18n re-renders).
  useEffect(() => {
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
      const live = liveRef.current;
      liveRef.current = null;
      castRef.current = null;
      live?.close();
    };
  }, []);

  /**
   * The browser refused to play a guest with sound (nobody has touched this page since it loaded):
   * the guests play muted, and the next tap or key brings the sound back.
   */
  function hearAtNextTouch() {
    if (hearing.current) return;
    // Not `pointerdown`: with a finger only its end counts as a gesture for the browser.
    const events = ['click', 'keydown'] as const;
    const stop = () => {
      for (const event of events) document.removeEventListener(event, hear, true);
      hearing.current = null;
    };
    function hear() {
      stop();
      for (const element of tiles.all()) {
        if (element === camera.videoRef.current) continue;
        element.muted = false;
        void element.play().catch((reason: unknown) => {
          if (!soundRefused(reason)) return;
          // Refused again: the picture goes on without sound, and the next tap tries once more.
          element.muted = true;
          void element.play().catch(() => undefined);
          hearAtNextTouch();
        });
      }
    }
    hearing.current = stop;
    for (const event of events) document.addEventListener(event, hear, true);
  }

  // "Go live" took the button that had the focus away with the foot: the room has it, so a
  // keyboard or a screen reader stays where the Live is.
  const wasPractising = useRef(false);
  useEffect(() => {
    const was = wasPractising.current;
    wasPractising.current = practising;
    if (!was || practising) return;
    const layer = document.querySelector<HTMLElement>('[data-live-layer]');
    if (layer && !layer.contains(document.activeElement)) layer.focus({ preventScroll: true });
  }, [practising]);

  /** The room is on air: final for the page. A card, when there is one, is what the API says now. */
  function settleLive(card?: LiveCard) {
    setPhase('live');
    // The error of an answer that was lost is not true any more.
    setError(null);
    if (card) setStream({ ...card, mine: true });
  }

  /** The room is over: a practice or the Live, for the words of the screen that says so. */
  function finish() {
    setEndedPractice(phaseRef.current !== 'live');
    stopMediaAndRoom();
    setEnded(true);
  }

  function handleMessage(msg: Record<string, unknown>) {
    // A Live never goes back to a practice, so `practice: false` is never old and always final. A
    // `ready` with `practice: true` can be older than the answer of "Go live": it changes nothing.
    if (msg.type === 'live') settleLive();
    else if (msg.type === 'ready' && msg.practice === false && phaseRef.current !== 'live') {
      settleLive();
    }
    handleRoom(msg);
    const next = handleStage(msg);
    if (msg.type === 'ready' || msg.type === 'guests') onGuests(next.on);
    if (msg.type === 'ready' && Array.isArray(msg.viewers)) {
      const rows = parseViewerRows(msg.viewers);
      setViewers(rows);
      setViewerCount(rows.length);
    } else if (msg.type === 'viewers') {
      if (typeof msg.count === 'number') setViewerCount(msg.count);
      if (Array.isArray(msg.list)) setViewers(parseViewerRows(msg.list));
    } else if (msg.type === 'moderator' && typeof msg.viewerId === 'string') {
      // One row of the list changed: it is told at once, and the list follows within a second.
      setViewers((now) =>
        now.map((row) =>
          row.viewerId === msg.viewerId ? { ...row, moderator: msg.on === true } : row,
        ),
      );
    } else if (msg.type === 'error' && (msg.code === 'VIEWER_GONE' || msg.code === 'UNAVAILABLE')) {
      // A naming that did not happen: one short word, which goes by itself.
      clearTimeout(errorTimer.current);
      const text = tRef.current(msg.code === 'VIEWER_GONE' ? 'moderator.gone' : 'guest.refused');
      setError(text);
      errorTimer.current = setTimeout(
        () => setError((now) => (now === text ? null : now)),
        LIVE_GUEST_ERROR_MS,
      );
    } else if (msg.type === 'error' && msg.code === 'CONTACT_BLOCKED') {
      setError(tRef.current('errors.contactBlocked'));
    } else if (msg.type === 'error' && msg.code === 'COMMENT_GONE' && !invitingRef.current) {
      setError(tRef.current('errors.commentGone'));
    } else if (msg.type === 'error' && guestErrorKey(msg.code)) {
      // "Accept" or "Invite" that did nothing: one short word, which goes by itself.
      clearTimeout(errorTimer.current);
      const text = tRef.current(guestErrorKey(msg.code)!);
      setError(text);
      errorTimer.current = setTimeout(
        () => setError((now) => (now === text ? null : now)),
        LIVE_GUEST_ERROR_MS,
      );
    }
  }

  function goLive(streamId: string, ticket: LiveTicket) {
    liveRef.current = connectLive({
      role: 'host',
      ticket,
      askTicket: async () => (await ticketAction?.(streamId)) ?? { ok: false, reason: 'gone' },
      socketUrl: swipeLiveWsUrl(null, ownHost),
      openMedia: (access, events) => {
        const cast = broadcastLive(
          access,
          {
            tracks: () => camera.mediaRef.current?.getTracks() ?? [],
            isOff: (kind) =>
              kind === 'video' ? camera.camOffRef.current : camera.micOffRef.current,
          },
          {
            ...events,
            onPeople,
            onSoundBlocked: hearAtNextTouch,
            onQuality: signals.onQuality,
            onSilence: signals.onSilence,
          },
          reportBrowserError,
          { video: tiles.video },
        );
        castRef.current = cast;
        return cast;
      },
      onMessage: handleMessage,
      onChat: setChatUp,
      onMedia: setMedia,
      onEnd: finish,
    });
  }

  function handleStart(event: React.FormEvent) {
    event.preventDefault();
    begin(false);
  }

  function begin(practice: boolean) {
    setError(null);
    setSetupSheet('none');
    startTransition(async () => {
      // The title only when there is one; the nickname is for an API that still asks for it.
      const typed = title.trim();
      const result = await startAction(locale, {
        ...(typed ? { title: typed } : {}),
        ...(practice ? { practice: true } : { fallbackTitle: nickname }),
        ...(practice ? {} : { record: recordSent(sentence) }),
      });
      if (!result.ok) {
        setError(result.message);
        return;
      }
      // Left while it was starting: the camera is off already, and the Live ends by itself.
      if (unmountedRef.current) return;
      // Only what the API says is a practice is drawn as one.
      setPhase(practice && result.stream.practice === true ? 'practice' : 'live');
      setAskedRecord(!practice && recordSent(sentence));
      setStream(result.stream);
      goLive(result.stream.id, result.ticket);
    });
  }

  /** "Go live" in a practice: the sentence goes at once, and the room, the camera and the media stay. */
  async function handleGoLive() {
    if (
      !stream ||
      !goAction ||
      (phaseRef.current !== 'practice' && phaseRef.current !== 'unsure')
    ) {
      return;
    }
    setError(null);
    setPhase('going');
    // With no network the action rejects: it is an answer that was lost, as an error is.
    const record = recordSent(sentence);
    const result = await goAction(locale, stream.id, record).catch(() => ({
      ok: false as const,
      gone: false,
      message: tRef.current('errors.generic'),
    }));
    if (unmountedRef.current || phaseNow() === 'live') return;
    if (result.ok) {
      setAskedRecord(record);
      settleLive(result.stream);
      return;
    }
    // A practice that is gone (its cap, or ended elsewhere) is an ended practice.
    if (result.gone) {
      finish();
      return;
    }
    setError(result.message);
    await confirmRoom();
  }

  /**
   * Without an answer no other `ready` comes, so the page asks for the card: only a card that says
   * `practice: true` brings the sentence back.
   */
  async function confirmRoom() {
    if (!stream) return;
    const lost = { ok: false as const, gone: false };
    const card = (await cardAction?.(stream.id).catch(() => lost)) ?? lost;
    if (unmountedRef.current || phaseNow() === 'live') return;
    if (card.ok) {
      if (card.stream.practice === true) setPhase('practice');
      else settleLive(card.stream);
    } else if (card.gone) finish();
    else setPhase('unsure');
  }

  function handleSendComment(event: React.FormEvent) {
    event.preventDefault();
    const clean = commentText.trim();
    if (!clean) return;
    // The last warning (a comment that can't be pinned, a contact in a comment) is about what came
    // before: a new comment starts clean, and the room says again if this one has the same fault.
    setError(null);
    if (liveRef.current?.send({ type: 'comment', text: clean })) setCommentText('');
  }

  function handleKick(viewerId: string, block: boolean) {
    liveRef.current?.send({ type: 'kick', viewerId, block });
  }

  async function handleEnd() {
    if (!stream || ending) return;
    setEnding(true);
    try {
      liveRef.current?.send({ type: 'end' });
      await endAction(locale, stream.id);
    } finally {
      finish();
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
        {existing.title ? <p>{existing.title}</p> : null}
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
      <LiveEndedPage
        locale={locale}
        summary={summary}
        practice={endedPractice}
        recorded={chat.recordedOnce}
        replacesLayer
      />
    );
  }

  // The preview and the broadcast are the same video element in the same layer: going live changes
  // what is drawn over it, and nothing else.
  if (!stream) {
    // Off here is only a camera that was lost: nobody goes live in the dark without knowing.
    const missing = !camera.ready || camera.camOff;
    /** "More" is there only for what the API takes: with nothing in it, it is not drawn. */
    const hasMore = canPractice || canRecord || Boolean(scheduleApi);
    return (
      <LiveLayer
        labelledBy="live-setup-title"
        step="setup"
        sheet={
          setupSheet === 'schedule' && scheduleApi ? (
            <LiveScheduleSheet
              locale={locale}
              api={scheduleApi}
              onClose={() => setSetupSheet('none')}
            />
          ) : setupSheet === 'more' && hasMore ? (
            <LiveSheet title={t('practice.more')} onClose={() => setSetupSheet('none')}>
              <div className={room.sheetActions}>
                {canRecord ? (
                  <Button variant="secondary" onClick={() => writeRecordChoice(!recordChosen)}>
                    {recordChosen ? t('recording.turnOff') : t('recording.turnOn')}
                  </Button>
                ) : null}
                {canPractice ? (
                  <Button
                    variant="secondary"
                    disabled={pending || missing || camera.switching}
                    onClick={() => begin(true)}
                  >
                    {t('practice.start')}
                  </Button>
                ) : null}
                {scheduleApi ? (
                  <Button variant="secondary" onClick={() => setSetupSheet('schedule')}>
                    {t('schedule.title')}
                  </Button>
                ) : null}
              </div>
            </LiveSheet>
          ) : undefined
        }
        frame={
          <>
            <LiveTiles
              tiles={[{ slot: 0, nickname, verified: false, own: true, picture: !camera.camOff }]}
              muted
              remoteRef={tiles.refFor}
              ownRef={camera.bindVideo}
              mirrored={camera.facingMode === 'user'}
              onOwnSize={camera.keepUpright}
            />
            {!camera.ready && !error ? <LiveStatus>{t('studio.cameraWait')}</LiveStatus> : null}
          </>
        }
      >
        <div className={room.top}>
          <h1 id="live-setup-title" className={room.setupTitle}>
            {t('studio.title')}
          </h1>
          {camera.camOff ? (
            <Button
              variant="secondary"
              iconOnly
              onDark
              disabled={camera.switching}
              onClick={() => void camera.reopen()}
              aria-label={t('studio.camOn')}
              title={t('studio.camOn')}
            >
              <Icon name="videoOff" size="lg" />
            </Button>
          ) : null}
          {camera.ready ? (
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
          ) : null}
          {hasMore ? (
            <Button
              ref={moreRef}
              variant="secondary"
              size="sm"
              onDark
              className={room.more}
              aria-haspopup="dialog"
              onClick={() => setSetupSheet('more')}
            >
              {t('practice.more')}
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
          <input
            id="live-title"
            className={room.input}
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            maxLength={LIVE_TITLE_MAX}
            placeholder={t('studio.titleOptional')}
            aria-label={t('studio.titleOptional')}
            enterKeyHint="go"
          />

          {missing ? (
            <p id="live-start-hint" className={room.hint}>
              {t('studio.startHint')}
            </p>
          ) : null}
          {/* Pressing start is the declaration: the two are pinned together, always in sight. */}
          <div className={room.start}>
            <p id="live-declaration" className={room.hint}>
              {declaration}
            </p>
            <Button
              type="submit"
              variant="publish"
              disabled={pending || missing || camera.switching}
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

  const closeSheet = () => {
    setOptionsOf(null);
    setSheet('none');
  };
  // The options go with their row, and do not come back with a person who returns.
  if (optionsOf !== null && !viewers.some((row) => row.viewerId === optionsOf)) {
    setOptionsOf(null);
  }
  /** Escape closes the options of a row before it closes the sheet, and the focus goes back to "…". */
  const escapeViewers = () => {
    if (optionsOf === null) {
      closeSheet();
      return;
    }
    const from = optionsOf;
    setOptionsOf(null);
    document.getElementById(`live-options-${from}`)?.focus();
  };
  /** The dot is shared: requests to join and open questions, and its name says each that is not zero. */
  const asksOpen = stage.asks.length;
  const questionsOpen = chat.v4 ? chat.questions.items.length + chat.questions.more : 0;
  const dotCount = asksOpen + questionsOpen;
  const viewersName = [
    t('studio.viewersHeading', { count: viewers.length }),
    asksOpen > 0 ? t('questions.dotAsks', { count: asksOpen }) : null,
    questionsOpen > 0 ? t('questions.dotQuestions', { count: questionsOpen }) : null,
  ]
    .filter(Boolean)
    .join(', ');
  const people = tiles.tiles(
    { nickname: nickname || stream.host.nickname, verified: stream.host.verified },
    0,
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
            // The host hears the guests; their own sound is the preview's, which is muted.
            muted={false}
            remoteRef={tiles.refFor}
            ownRef={camera.bindVideo}
            mirrored={camera.facingMode === 'user'}
            onOwnSize={camera.keepUpright}
            onOff={stage.v3 ? guestStage.off : undefined}
          />
          {media === 'connecting' ? (
            <LiveStatus>{t('studio.starting')}</LiveStatus>
          ) : media === 'reconnecting' || !chatUp ? (
            <LiveStatus>{t('studio.reconnecting')}</LiveStatus>
          ) : null}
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
            onEscape={escapeViewers}
            action={
              stream.share ? (
                <Button variant="secondary" size="sm" onClick={() => setSheet('share')}>
                  {t('share.share')}
                </Button>
              ) : undefined
            }
          >
            {chat.v4 ? (
              <LiveQuestionList
                questions={chat.questions}
                shownId={chat.shown?.id ?? null}
                onShow={chat.showQuestion}
                onDone={chat.doneQuestion}
              />
            ) : null}
            {viewers.length === 0 ? (
              <p className={room.sheetText}>{t('studio.viewersEmpty')}</p>
            ) : (
              <ul className={room.viewerList}>
                {viewers.map((viewer) => {
                  const asked = stage.asks.some((ask) => ask.viewerId === viewer.viewerId);
                  const invited = stage.invited.includes(viewer.viewerId);
                  const open = optionsOf === viewer.viewerId;
                  return (
                    <li key={viewer.viewerId} className={room.viewerRow}>
                      <span className={room.viewerName}>
                        {viewer.nickname}
                        {viewer.verified ? <VerifiedBadge label={tv('verified')} /> : null}
                        {viewer.moderator ? (
                          <span className={room.tag}>{t('moderator.label')}</span>
                        ) : null}
                      </span>
                      <div className={room.sheetActions}>
                        {asked ? (
                          <>
                            <Button
                              variant="primary"
                              size="sm"
                              onClick={() => guestStage.accept(viewer.viewerId)}
                            >
                              {t('guest.accept')}
                            </Button>
                            <Button
                              variant="secondary"
                              size="sm"
                              onClick={() => guestStage.decline(viewer.viewerId)}
                            >
                              {t('guest.decline')}
                            </Button>
                          </>
                        ) : stage.v3 && stage.open && viewer.canGuest ? (
                          <Button
                            variant="secondary"
                            size="sm"
                            disabled={invited}
                            onClick={() => guestStage.inviteViewer(viewer.viewerId)}
                          >
                            {t('guest.invite')}
                          </Button>
                        ) : null}
                        <Button
                          id={`live-options-${viewer.viewerId}`}
                          variant="secondary"
                          size="sm"
                          iconOnly
                          aria-expanded={open}
                          aria-controls={`live-options-list-${viewer.viewerId}`}
                          aria-label={t('moderator.optionsFor', { name: viewer.nickname })}
                          title={t('moderator.optionsFor', { name: viewer.nickname })}
                          onClick={() => setOptionsOf(open ? null : viewer.viewerId)}
                        >
                          <Icon name="more" />
                        </Button>
                      </div>
                      {open ? (
                        <div
                          id={`live-options-list-${viewer.viewerId}`}
                          className={`${room.sheetActions} ${room.options}`}
                        >
                          {chat.v4 && viewer.canMod ? (
                            <Button
                              variant="secondary"
                              size="sm"
                              aria-label={t(
                                viewer.moderator ? 'moderator.unmakeNamed' : 'moderator.makeNamed',
                                { name: viewer.nickname },
                              )}
                              onClick={() => {
                                chat.nameModerator(viewer.viewerId, !viewer.moderator);
                                setOptionsOf(null);
                              }}
                            >
                              {t(viewer.moderator ? 'moderator.unmake' : 'moderator.make')}
                            </Button>
                          ) : null}
                          <Button
                            variant="secondary"
                            size="sm"
                            aria-label={t('moderator.removeNamed', { name: viewer.nickname })}
                            onClick={() => {
                              handleKick(viewer.viewerId, false);
                              setOptionsOf(null);
                            }}
                          >
                            {t('studio.kick')}
                          </Button>
                          <Button
                            variant="danger"
                            size="sm"
                            aria-label={t('moderator.removeBlockNamed', { name: viewer.nickname })}
                            onClick={() => {
                              handleKick(viewer.viewerId, true);
                              setOptionsOf(null);
                            }}
                          >
                            {t('studio.kickBlock')}
                          </Button>
                        </div>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            )}
          </LiveSheet>
        ) : sheet === 'share' ? (
          <LiveSheet title={t('share.title')} onClose={closeSheet}>
            <LiveShareSheet locale={locale} liveId={stream.id} blur={blur} />
          </LiveSheet>
        ) : null
      }
    >
      <LiveTop
        locale={locale}
        host={{ ...stream.host, nickname: nickname || stream.host.nickname }}
        blur={blur}
        viewerCount={viewerCount}
        practiceLine={
          practising
            ? phase === 'practice'
              ? signals.problem
                ? t(`practice.${signals.problem}`)
                : t('practice.nobody')
              : ''
            : undefined
        }
        close={
          <Button
            variant="secondary"
            iconOnly
            onDark
            // Nothing is at stake in a practice: it ends at once.
            onClick={() => (practising ? void handleEnd() : setSheet('end'))}
            aria-haspopup={practising ? undefined : 'dialog'}
            aria-label={practising ? t('practice.end') : t('viewer.leave')}
          >
            <Icon name="close" size="lg" />
          </Button>
        }
      />
      <LiveInfo
        title={{ id: 'live-room-title', text: stream.title }}
        recorded={!practising && chat.recording}
        pinned={chat.pinned}
        onUnpin={chat.v2 ? chat.unpin : undefined}
        question={chat.v4 ? chat.shown : null}
        onQuestionDone={chat.v4 ? chat.doneQuestion : undefined}
        lead={notRecorded ? t('recording.notNow') : undefined}
        error={error}
      />
      <div className={room.controls} data-live-controls>
        {/* Said politely when the number of open questions changes; it takes no place on screen. */}
        <output className={room.srOnly}>
          {questionsOpen > 0 ? t('questions.dotQuestions', { count: questionsOpen }) : ''}
        </output>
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
        {practising ? null : (
          <Button
            variant="secondary"
            iconOnly
            onDark
            onClick={() => setSheet('viewers')}
            data-dot={dotCount > 0 || undefined}
            aria-haspopup="dialog"
            aria-label={viewersName}
            title={viewersName}
          >
            <Icon name="users" size="lg" />
          </Button>
        )}
        {chat.v2 && !practising ? (
          <Button
            variant="secondary"
            iconOnly
            onDark
            onClick={chat.toggleComments}
            aria-pressed={!chat.commentsOn}
            aria-label={t('studio.commentsOff')}
            title={chat.commentsOn ? t('studio.commentsOff') : t('studio.commentsOn')}
          >
            <Icon name={chat.commentsOn ? 'chat' : 'chatOff'} size="lg" />
          </Button>
        ) : null}
        {practising ? null : (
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
        )}
      </div>
      {practising ? (
        <LivePracticeFoot declaration={declaration}>
          <Button
            variant="publish"
            disabled={phase === 'going'}
            aria-busy={phase === 'going'}
            aria-describedby="live-practice-declaration"
            onClick={() => void handleGoLive()}
          >
            {phase === 'going' ? t('studio.starting') : t('practice.goLive')}
          </Button>
        </LivePracticeFoot>
      ) : (
        <>
          <LiveComments
            lines={chat.lines}
            hostPin={
              chat.v2
                ? {
                    pinnedId: chat.pinned?.id ?? null,
                    // A new try starts clean: the room says again if that comment still can't be pinned.
                    onPin: (commentId: string) => {
                      setError(null);
                      invitingRef.current = false;
                      chat.pin(commentId);
                    },
                    onUnpin: chat.unpin,
                    onInvite:
                      stage.v3 && stage.open
                        ? (commentId: string) => {
                            invitingRef.current = true;
                            guestStage.inviteComment(commentId);
                          }
                        : undefined,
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
              stage.v3 && stage.asks[0] ? (
                <LiveRequestLine
                  ask={stage.asks[0]}
                  onAccept={() => guestStage.accept(stage.asks[0]!.viewerId)}
                  onDecline={() => guestStage.decline(stage.asks[0]!.viewerId)}
                />
              ) : undefined
            }
          />
        </>
      )}
    </LiveLayer>
  );
}

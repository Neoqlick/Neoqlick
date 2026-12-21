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
import { connectLive, type LiveConnection } from '@/lib/live-connection';
import { broadcastLive, type LiveBroadcast, type LiveMediaState } from '@/lib/live-media';
import {
  LIVE_CAMERA,
  LIVE_REACTION_EMOJI,
  LIVE_TITLE_MAX,
  swipeLiveWsUrl,
  type LiveReactionKind,
} from '@/lib/swipe-live';
import { useOwnHost } from '@/i18n/webapp-context';
import { useScreenWakeLock } from '@/lib/wake-lock';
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
  startAction: (
    locale: string,
    input: { title: string; audience: string; consent: boolean; ackScreenshots: boolean },
  ) => Promise<StartLiveResult>;
  endAction: (locale: string, streamId: string) => Promise<{ ok: boolean }>;
  ticketAction?: (streamId: string) => Promise<LiveTicketResult>;
};

type ViewerItem = { viewerId: string; nickname: string; verified: boolean };

/** The studio of a Live: the camera's preview, then the broadcast and its chat. */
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
  const [audience, setAudience] = useState<'DECK' | 'MATCHES'>('DECK');
  const [consent, setConsent] = useState(false);
  const [ackScreenshots, setAckScreenshots] = useState(false);

  const [stream, setStream] = useState<LiveCard | null>(null);
  const [ended, setEnded] = useState(false);
  const [chatUp, setChatUp] = useState(true);
  const [media, setMedia] = useState<LiveMediaState | 'connecting'>('connecting');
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
  const liveRef = useRef<LiveConnection | null>(null);
  const castRef = useRef<LiveBroadcast | null>(null);
  const camOffRef = useRef(false);
  /** The new camera of a flip, until the preview has it: the camera button acts on it too. */
  const incomingRef = useRef<MediaStreamTrack | null>(null);
  const micOffRef = useRef(false);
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
    // Leaving in the middle of a flip: its new camera is not in the stream yet.
    incomingRef.current?.stop();
    incomingRef.current = null;
    if (mediaRef.current) {
      for (const track of mediaRef.current.getTracks()) track.stop();
      mediaRef.current = null;
    }
  }

  // Release the camera, the broadcast and the chat only on real unmount (never on RSC/i18n re-renders).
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

  function handleMessage(msg: Record<string, unknown>) {
    if (msg.type === 'ready' && Array.isArray(msg.viewers)) {
      setViewers(msg.viewers as ViewerItem[]);
    } else if (msg.type === 'viewers' && Array.isArray(msg.list)) {
      setViewers(msg.list as ViewerItem[]);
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
    } else if (msg.type === 'error' && msg.code === 'CONTACT_BLOCKED') {
      setError(tRef.current('errors.contactBlocked'));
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
            tracks: () => mediaRef.current?.getTracks() ?? [],
            isOff: (kind) => (kind === 'video' ? camOffRef.current : micOffRef.current),
          },
          events,
          reportBrowserError,
        );
        castRef.current = cast;
        return cast;
      },
      onMessage: handleMessage,
      onChat: setChatUp,
      onMedia: setMedia,
      onEnd: () => {
        stopMediaAndRoom();
        setEnded(true);
      },
    });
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
      // Left while it was starting: the camera is off already, and the Live ends by itself.
      if (unmountedRef.current) return;
      setStream(result.stream);
      goLive(result.stream.id, result.ticket);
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

  /** Puts a new camera track in the broadcast and in the preview; false when the room went away. */
  async function installVideoTrack(
    current: MediaStream,
    newTrack: MediaStreamTrack,
  ): Promise<boolean> {
    incomingRef.current = newTrack;
    newTrack.enabled = !camOffRef.current;
    await castRef.current?.replaceVideo(newTrack).catch(reportBrowserError);
    // LiveKit wrote it from its own mute, which is behind while the room is being restarted.
    newTrack.enabled = !camOffRef.current;
    incomingRef.current = null;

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
    if (incomingRef.current) incomingRef.current.enabled = !off;
    void castRef.current?.applyOff().catch(reportBrowserError);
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
    micOffRef.current = next;
    setMicMuted(next);
    for (const track of mediaRef.current?.getAudioTracks() ?? []) track.enabled = !next;
    void castRef.current?.applyOff().catch(reportBrowserError);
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
    if (clean && liveRef.current?.send({ type: 'comment', text: clean })) setCommentText('');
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
    const missing = !cameraReady || !title.trim() || !consent || !ackScreenshots;
    return (
      <LiveLayer
        labelledBy="live-setup-title"
        step="setup"
        frame={
          <>
            <LiveVideo videoRef={videoRef} muted />
            {!cameraReady && !error ? <LiveStatus>{t('studio.cameraWait')}</LiveStatus> : null}
          </>
        }
      >
        <div className={room.top}>
          <h1 id="live-setup-title" className={room.setupTitle}>
            {t('studio.title')}
          </h1>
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

          <fieldset className={room.field}>
            <legend className={room.label}>{t('studio.audience')}</legend>
            <div className={room.choices}>
              <label className={room.choice}>
                <input
                  type="radio"
                  name="audience"
                  value="DECK"
                  checked={audience === 'DECK'}
                  onChange={() => setAudience('DECK')}
                />
                <span>{t('studio.audienceDeck')}</span>
              </label>
              <label className={room.choice}>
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

          <label className={room.tick}>
            <input
              type="checkbox"
              checked={consent}
              onChange={(event) => setConsent(event.target.checked)}
            />
            <span>{t('studio.consent')}</span>
          </label>

          <label className={room.tick}>
            <input
              type="checkbox"
              checked={ackScreenshots}
              onChange={(event) => setAckScreenshots(event.target.checked)}
            />
            <span>{t('studio.ackScreenshots')}</span>
          </label>

          <div className={room.start}>
            <Button
              type="submit"
              variant="publish"
              disabled={pending || missing}
              aria-busy={pending}
              aria-describedby={missing ? 'live-start-hint' : undefined}
            >
              {pending ? t('studio.starting') : t('studio.start')}
            </Button>
            {missing ? (
              <p id="live-start-hint" className={room.hint}>
                {t('studio.startHint')}
              </p>
            ) : null}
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
          <LiveVideo videoRef={videoRef} muted />
          {media === 'connecting' ? (
            <LiveStatus>{t('studio.starting')}</LiveStatus>
          ) : media === 'reconnecting' || !chatUp ? (
            <LiveStatus>{t('studio.reconnecting')}</LiveStatus>
          ) : null}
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

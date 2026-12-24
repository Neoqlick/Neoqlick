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
import { LIVE_CAMERA, LIVE_CAMERA_SWAPPED, LIVE_TITLE_MAX, swipeLiveWsUrl } from '@/lib/swipe-live';
import { needsSwap, UPRIGHT_SETTLE_MS } from '@/lib/live-layer';
import { useOwnHost } from '@/i18n/webapp-context';
import { useScreenWakeLock } from '@/lib/wake-lock';
import {
  LiveComments,
  LiveCompose,
  LiveInfo,
  LiveLayer,
  LiveNotice,
  LiveSheet,
  LiveStatus,
  LiveTop,
  LiveVideo,
  ROOM_NAME_ID,
} from './LiveRoomParts';
import { useLiveRoom } from './useLiveRoom';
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
    input: { title?: string; fallbackTitle?: string },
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
  /** Ahead of the names in a big Live, where those come once a second. */
  const [viewerCount, setViewerCount] = useState(0);
  const [commentText, setCommentText] = useState('');
  const [ending, setEnding] = useState(false);
  /** The open sheet of the room: who is watching, or the question before ending. */
  const [sheet, setSheet] = useState<'none' | 'viewers' | 'end'>('none');
  const [pending, startTransition] = useTransition();

  const keepRef = useRef<HTMLButtonElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const mediaRef = useRef<MediaStream | null>(null);
  const liveRef = useRef<LiveConnection | null>(null);
  const chat = useLiveRoom(liveRef, chatUp);
  const { handle: handleRoom } = chat;
  const castRef = useRef<LiveBroadcast | null>(null);
  /** This phone reads the sides of the picture the other way round: every camera opens so. */
  const sidesSwappedRef = useRef(false);
  /** Asked once per visit: a camera that stays horizontal is not opened again and again. */
  const uprightAskedRef = useRef(false);
  const settleRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const askUprightRef = useRef<() => void>(() => undefined);
  const camOffRef = useRef(false);
  /** The host's own choice. The camera can also be off because it was lost: see `camOffRef`. */
  const hostOffRef = useRef(false);
  /** The camera a flip replaces, until the broadcast lets it go: the camera button acts on it too. */
  const outgoingRef = useRef<MediaStreamTrack[]>([]);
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
    // Leaving in the middle of a flip: the old camera is not in the stream any more.
    for (const track of outgoingRef.current) track.stop();
    outgoingRef.current = [];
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

  function handleMessage(msg: Record<string, unknown>) {
    handleRoom(msg);
    if (msg.type === 'ready' && Array.isArray(msg.viewers)) {
      setViewers(msg.viewers as ViewerItem[]);
      setViewerCount(msg.viewers.length);
    } else if (msg.type === 'viewers') {
      if (typeof msg.count === 'number') setViewerCount(msg.count);
      if (Array.isArray(msg.list)) setViewers(msg.list as ViewerItem[]);
    } else if (msg.type === 'error' && msg.code === 'CONTACT_BLOCKED') {
      setError(tRef.current('errors.contactBlocked'));
    } else if (msg.type === 'error' && msg.code === 'COMMENT_GONE') {
      setError(tRef.current('errors.commentGone'));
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
      // The title only when there is one; the nickname is for an API that still asks for it.
      const typed = title.trim();
      const result = await startAction(locale, {
        ...(typed ? { title: typed } : {}),
        fallbackTitle: nickname,
      });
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
    // A camera that was lost: the new one starts on, unless the person had turned it off.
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
      if (lost) setCameraOff(hostOffRef.current);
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

  /** Puts a new camera track in the broadcast and in the preview; false when the room went away. */
  async function installVideoTrack(
    current: MediaStream,
    newTrack: MediaStreamTrack,
  ): Promise<boolean> {
    if (unmountedRef.current || mediaRef.current !== current) {
      newTrack.stop();
      return false;
    }
    newTrack.enabled = !camOffRef.current;

    // In the stream first: a room opened meanwhile (a lost connection) publishes the new one.
    const replaced = current.getVideoTracks();
    for (const old of replaced) current.removeTrack(old);
    current.addTrack(newTrack);
    outgoingRef.current = replaced;

    await castRef.current?.replaceVideo(newTrack).catch(reportBrowserError);
    // LiveKit wrote it from its own mute, which is behind while the room is being restarted.
    newTrack.enabled = !camOffRef.current;
    outgoingRef.current = [];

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
    const cameras = [...(mediaRef.current?.getVideoTracks() ?? []), ...outgoingRef.current];
    for (const track of cameras) track.enabled = !off;
    void castRef.current?.applyOff().catch(reportBrowserError);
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
      hostOffRef.current = false;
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
    hostOffRef.current = next;
    setCameraOff(next);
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
    const missing = !cameraReady || camOff;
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
      labelledBy={stream.title ? 'live-room-title' : ROOM_NAME_ID}
      step="room"
      hearts={chat.hearts}
      frame={
        <>
          <LiveVideo
            videoRef={videoRef}
            muted
            own
            mirrored={facingMode === 'user'}
            onSize={keepUpright}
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
        viewerCount={viewerCount}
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
      <LiveInfo
        title={{ id: 'live-room-title', text: stream.title }}
        pinned={chat.pinned}
        onUnpin={chat.v2 ? chat.unpin : undefined}
        error={error}
      />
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
        {chat.v2 ? (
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
      <LiveComments
        lines={chat.lines}
        hostPin={
          chat.v2
            ? {
                pinnedId: chat.pinned?.id ?? null,
                // A new try starts clean: the room says again if that comment still can't be pinned.
                onPin: (commentId: string) => {
                  setError(null);
                  chat.pin(commentId);
                },
                onUnpin: chat.unpin,
              }
            : undefined
        }
      />
      <LiveCompose
        text={commentText}
        onText={setCommentText}
        onSubmit={handleSendComment}
        commentsOn={chat.commentsOn}
      />
    </LiveLayer>
  );
}

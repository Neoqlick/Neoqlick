'use client';

import { useTranslations } from 'next-intl';
import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { reportBrowserError } from '@/components/layout/ErrorReporter';
import { useRealtimeBusy } from '@/components/notifications/busy';
import { Button } from '@/components/ui/Button';
import { Icon } from '@/components/ui/Icon';
import { CallMenuView } from '@/components/videochat/CallMenuView';
import room from '@/components/videochat/VideochatRoom.module.css';
import { useOwnHost } from '@/i18n/webapp-context';
import { callIdOf, endKindOf, inCall, reduce, type EndKind } from '@/lib/call-machine';
import { joinCall, type CallMedia, type CallMediaState } from '@/lib/call-media';
import {
  callEventsEndpoint,
  callPageHref,
  chatHref,
  secondsLeft,
  type CallActions,
  type CallApp,
} from '@/lib/calls';
import { useFullScreenLayer } from '@/lib/full-screen-layer';
import { useScreenWakeLock } from '@/lib/wake-lock';
import styles from './Call.module.css';
import { CallBlock, CallReport } from './CallReport';
import { useCallCamera } from './use-call-camera';
import { useCallStream } from './use-call-stream';

type CallPageProps = {
  app: CallApp;
  locale: string;
  /** The match or conversation this page is of. */
  tieId: string;
  /** The other person's name in the app, for the screen before the server says it. */
  name: string;
  /** The button was pressed: this load starts a call (the address has `?new=1`). */
  start: boolean;
  actions: CallActions;
  /** The app's reasons to report a person. */
  reasons: readonly string[];
};

/** Tries to join the room again, as many times as this, each after a longer wait. */
const REJOIN_WAITS = [1_000, 2_000, 4_000];
/** A ring that is over by the clock is checked with the server after this long. */
const RING_GRACE_MS = 2_000;

/**
 * The call page of a match or conversation. The server decides everything: this page only asks
 * (`GET /calls/current` on load, on coming back to the page and when the ring's time is up), listens
 * to the app's event stream, and draws what the state machine says. The camera and microphone open
 * on load for the caller, and on Accept for the person called; the room is joined once the call is
 * active, with a token asked for each time (a rejoin asks again). Leaving is always a full document
 * load, so the policy of the page and its camera never leak into the app around it.
 */
export function CallPage({ app, locale, tieId, name, start, actions, reasons }: CallPageProps) {
  const t = useTranslations('Calls');
  const ownHost = useOwnHost();
  const [state, dispatch] = useReducer(reduce, { phase: 'loading' });
  const [otherName, setOtherName] = useState(name);
  const [now, setNow] = useState(() => Date.now());
  const [mediaState, setMediaState] = useState<CallMediaState>('waiting');
  const [remote, setRemote] = useState({ here: false, picture: false });
  const [soundBlocked, setSoundBlocked] = useState(false);
  const [rejoin, setRejoin] = useState(0);
  const [answering, setAnswering] = useState(false);
  const layer = useRef<HTMLDivElement>(null);
  const remoteVideo = useRef<HTMLVideoElement | null>(null);
  const media = useRef<CallMedia | null>(null);
  const started = useRef(false);
  const accepted = useRef(false);
  const menu = useRef<HTMLDialogElement>(null);
  const reportDialog = useRef<HTMLDialogElement>(null);
  const blockDialog = useRef<HTMLDialogElement>(null);
  const leaving = useRef(false);

  const camera = useCallCamera({
    cast: media,
    onCameraAdded: () => setRejoin((count) => count + 1),
  });
  const { open: openCamera, stop: stopCamera, bindVideo, micOn, camOn, facing } = camera;

  const phase = state.phase;
  const id = callIdOf(state);
  const busyNow = inCall(state) || phase === 'starting';
  useRealtimeBusy(busyNow);
  useScreenWakeLock(phase === 'connecting' || phase === 'live');
  useFullScreenLayer(layer, true);

  /** The page the person goes back to: always a full document load. */
  const leave = useCallback(
    (to: string) => {
      leaving.current = true;
      stopCamera();
      media.current?.close();
      window.location.assign(to);
    },
    [stopCamera],
  );
  const toChat = () => leave(chatHref(app, locale, tieId, ownHost));

  // Opening: what the server says of this person's open call decides what the page is.
  useEffect(() => {
    let alive = true;
    void actions
      .current()
      .then((result) => (result.ok ? result.call : null))
      .catch(() => null)
      .then((current) => {
        if (!alive) return;
        if (current?.name) setOtherName(current.name);
        dispatch({ type: 'open', current, tieId, start });
      });
    return () => {
      alive = false;
    };
  }, [actions, tieId, start]);

  // The caller's start: once, and the address forgets `?new=1`, so a reload resumes, not restarts.
  useEffect(() => {
    if (phase !== 'starting' || started.current) return;
    started.current = true;
    void actions
      .start({ tieId })
      .catch(() => ({ ok: false as const, error: 'failed' as const }))
      .then((result) => {
        if (result.ok) {
          window.history.replaceState(null, '', callPageHref(app, locale, tieId, ownHost));
          dispatch({ type: 'started', id: result.id, ringExpiresAt: result.ringExpiresAt });
        } else {
          dispatch({ type: 'startFailed', error: result.error });
        }
      });
  }, [phase, actions, tieId, app, locale, ownHost]);

  useCallStream(
    callEventsEndpoint(app, locale, ownHost),
    (event) => dispatch({ type: 'event', event, tieId }),
    busyNow,
  );

  /** Asks the server what the call is now and lets the machine settle on it. */
  const reconcile = useCallback(() => {
    void actions
      .current()
      .then((result) => {
        if (result.ok)
          dispatch({ type: 'event', event: { type: 'snapshot', call: result.call }, tieId });
      })
      .catch(() => undefined);
  }, [actions, tieId]);

  // Back on the page after a lock screen or another tab: the stream may have missed the end.
  useEffect(() => {
    if (!busyNow) return undefined;
    const seen = () => {
      if (document.visibilityState === 'visible') reconcile();
    };
    document.addEventListener('visibilitychange', seen);
    return () => document.removeEventListener('visibilitychange', seen);
  }, [busyNow, reconcile]);

  // A ring runs 30 seconds: when the clock says it is over, the server is asked (clocks differ).
  const expires = phase === 'calling' || phase === 'ringing' ? state.ringExpiresAt : null;
  useEffect(() => {
    if (!expires) return undefined;
    const tick = setInterval(() => setNow(Date.now()), 1000);
    const check = setTimeout(
      reconcile,
      Math.max(0, Date.parse(expires) - Date.now()) + RING_GRACE_MS,
    );
    return () => {
      clearInterval(tick);
      clearTimeout(check);
    };
  }, [expires, reconcile]);

  // The camera and microphone: for the caller at once, for the person called after Accept.
  const wantsMedia =
    phase === 'starting' || phase === 'calling' || phase === 'connecting' || phase === 'live';
  useEffect(() => {
    if (wantsMedia && camera.status === 'idle') void openCamera();
    if (!wantsMedia && camera.status !== 'idle') stopCamera();
  }, [wantsMedia, camera.status, openCamera, stopCamera]);

  // The room: joined once the call is active and the microphone is there; a token for each join.
  const joining = (phase === 'connecting' || phase === 'live') && camera.status === 'ready';
  const { source } = camera;
  useEffect(() => {
    if (!joining || !id) return undefined;
    const run: { alive: boolean; attempt: number; timer?: ReturnType<typeof setTimeout> } = {
      alive: true,
      attempt: 0,
    };
    const lost = (why: 'dropped' | 'replaced' | 'removed') => {
      media.current?.close();
      media.current = null;
      if (!run.alive) return;
      if (why === 'replaced') return dispatch({ type: 'lost', why: 'replaced' });
      if (why === 'removed') return dispatch({ type: 'lost', why: 'ended' });
      // Dropped: the seat is kept for a while, so try again with a new token.
      setMediaState('reconnecting');
      const wait = REJOIN_WAITS[run.attempt++];
      if (wait === undefined) return reconcile();
      run.timer = setTimeout(() => void join(), wait);
    };
    async function join() {
      if (!run.alive || !id) return;
      const token = await actions.token({ id }).catch(() => null);
      if (!run.alive) return;
      if (!token || !token.ok) {
        // The call is over, or the media server cannot take it: the machine knows what to say.
        if (token && (token.error === 'ended' || token.error === 'unavailable')) {
          return dispatch({
            type: 'over',
            reason: token.error === 'ended' ? undefined : endKindOf[token.error],
          });
        }
        const wait = REJOIN_WAITS[run.attempt++];
        if (wait === undefined) return dispatch({ type: 'lost', why: 'failed' });
        setMediaState('reconnecting');
        run.timer = setTimeout(() => void join(), wait);
        return;
      }
      media.current = joinCall(
        { url: token.url, token: token.token },
        { video: () => remoteVideo.current },
        source,
        {
          onState: (next) => {
            if (!run.alive) return;
            setMediaState(next);
            if (next === 'live') {
              run.attempt = 0;
              dispatch({ type: 'joined' });
            }
          },
          onLost: lost,
          onRemote: (next) => run.alive && setRemote(next),
          onSoundBlocked: () => run.alive && setSoundBlocked(true),
        },
        reportBrowserError,
      );
    }
    void join();
    return () => {
      run.alive = false;
      clearTimeout(run.timer);
      media.current?.close();
      media.current = null;
    };
  }, [joining, id, rejoin, actions, reconcile, source]);

  // Everything the page opened goes when the page does (a locked phone keeps it: hidden is not gone).
  useEffect(() => {
    const goodbye = () => {
      stopCamera();
      media.current?.close();
    };
    window.addEventListener('pagehide', goodbye);
    return () => window.removeEventListener('pagehide', goodbye);
  }, [stopCamera]);

  // Leaving a call by mistake (a back swipe, a closed tab) asks first.
  useEffect(() => {
    if (phase !== 'connecting' && phase !== 'live' && phase !== 'calling') return undefined;
    const ask = (event: BeforeUnloadEvent) => {
      if (leaving.current) return;
      event.preventDefault();
    };
    window.addEventListener('beforeunload', ask);
    return () => window.removeEventListener('beforeunload', ask);
  }, [phase]);

  async function accept() {
    if (phase !== 'ringing' || accepted.current) return;
    // A second tap while the first is on its way does nothing.
    accepted.current = true;
    setAnswering(true);
    // The camera is asked for inside this tap: a phone wants a gesture for it and for sound.
    const result = await actions
      .accept({ id: state.phase === 'ringing' ? state.id : '' })
      .catch(() => null);
    if (result?.ok) {
      dispatch({ type: 'acceptedByMe' });
      return;
    }
    accepted.current = false;
    setAnswering(false);
    dispatch({ type: 'over', reason: result && !result.ok ? endKindOf[result.error] : 'failed' });
  }

  async function hangUp() {
    if (leaving.current) return;
    const call = id;
    leaving.current = true;
    if (call) {
      const act =
        phase === 'ringing' ? actions.decline : phase === 'calling' ? actions.cancel : actions.end;
      await act({ id: call }).catch(() => null);
    }
    dispatch({ type: 'hungUp' });
    toChat();
  }

  async function sendReport(input: { reason: string; details: string; block: boolean }) {
    if (!id) return false;
    const result = await actions
      .report({
        id,
        reason: input.reason,
        details: input.details || undefined,
        block: input.block || undefined,
      })
      .catch(() => null);
    return Boolean(result?.ok);
  }

  async function block() {
    if (!id) return false;
    const result = await actions.block({ id }).catch(() => null);
    if (result?.ok) toChat();
    return Boolean(result?.ok);
  }

  // ---- What is on the screen ----
  const left = expires ? secondsLeft(expires, now) : 0;
  const hasPicture = remote.here && remote.picture && mediaState !== 'reconnecting';
  const reconnecting = mediaState === 'reconnecting';

  const status = (() => {
    switch (phase) {
      case 'loading':
      case 'starting':
        return t('screen.starting', { name: otherName });
      case 'calling':
        return t('screen.calling', { name: otherName });
      case 'connecting':
        return t('screen.connecting');
      case 'live':
        return reconnecting
          ? t('screen.reconnecting')
          : remote.here
            ? null
            : t('screen.away', { name: otherName });
      default:
        return null;
    }
  })();

  const notice = (() => {
    if (
      camera.status === 'blocked' &&
      (phase === 'calling' || phase === 'connecting' || phase === 'live')
    ) {
      return { kind: 'retryMic' as const, text: t('screen.micBlocked'), label: t('screen.retry') };
    }
    if (soundBlocked && phase === 'live') {
      return { kind: 'hear' as const, text: null, label: t('screen.tapToHear') };
    }
    if (camera.notice && camera.status === 'ready') {
      return {
        kind: 'retryCamera' as const,
        text: t(camera.notice === 'interrupted' ? 'screen.cameraStopped' : 'screen.noCamera'),
        label: t('screen.retryCamera'),
      };
    }
    return null;
  })();

  function answerNotice(kind: 'retryMic' | 'hear' | 'retryCamera') {
    if (kind === 'retryMic') void openCamera();
    else if (kind === 'retryCamera') void camera.retryCamera();
    else {
      setSoundBlocked(false);
      media.current?.sync();
    }
  }

  if (phase === 'ended') {
    return (
      <div ref={layer} className={`${room.room} ${room.immersive}`}>
        <EndedCard
          kind={state.reason}
          name={otherName}
          chat={chatHref(app, locale, tieId, ownHost)}
          again={callPageHref(app, locale, tieId, ownHost, { start: true })}
          other={state.elsewhere ? callPageHref(app, locale, state.elsewhere.tieId, ownHost) : null}
        />
      </div>
    );
  }

  const ringingHere = phase === 'ringing';
  const showTop = phase !== 'loading';
  const canReport = Boolean(id) && (phase === 'connecting' || phase === 'live');
  const micLabel = t(micOn ? 'screen.mute' : 'screen.unmute');
  const camLabel = t(camOn ? 'screen.cameraOff' : 'screen.cameraOn');

  return (
    <div ref={layer} className={`${room.room} ${room.immersive}`} data-phase={phase}>
      <div className={styles.picture}>
        <section className={room.stage} aria-label={t('screen.stage')}>
          <div className={room.remote}>
            {/* oxlint-disable-next-line jsx-a11y/media-has-caption -- a live call: no captions exist */}
            <video
              ref={remoteVideo}
              autoPlay
              playsInline
              className={hasPicture ? room.video : styles.hidden}
            />
            {phase === 'live' && remote.here && !hasPicture && !reconnecting ? (
              <div className={styles.tile} aria-hidden="true">
                <span className={styles.initial}>{(otherName || '?').slice(0, 1)}</span>
              </div>
            ) : null}
            {phase !== 'live' || !remote.here || reconnecting ? (
              <div className={room.overlay}>
                <div className={styles.center}>
                  {ringingHere ? (
                    <>
                      <p className={styles.ringName}>{t('screen.ringing', { name: otherName })}</p>
                      <p className={styles.note}>{t('screen.left', { seconds: left })}</p>
                      <div className={styles.answer}>
                        <Button disabled={answering} onClick={() => void accept()}>
                          {t('screen.accept')}
                        </Button>
                        <Button variant="secondary" onDark onClick={() => void hangUp()}>
                          {t('screen.decline')}
                        </Button>
                      </div>
                    </>
                  ) : (
                    <>
                      <p className={room.status} aria-live="polite">
                        <span className={room.spinner} aria-hidden="true" />
                        {status}
                      </p>
                      {phase !== 'live' ? (
                        <p className={styles.note}>{t('screen.noRecording')}</p>
                      ) : null}
                    </>
                  )}
                </div>
              </div>
            ) : null}
          </div>
          {showTop ? (
            <div className={room.top}>
              <span className={room.tag}>{otherName}</span>
              <div className={room.topEnd}>
                <Button
                  variant="ghost"
                  iconOnly
                  onDark
                  className={room.topButton}
                  onClick={() => menu.current?.showModal()}
                  aria-haspopup="dialog"
                  aria-label={t('menu.title')}
                  title={t('menu.title')}
                  disabled={ringingHere}
                >
                  <Icon name="more" size="lg" />
                </Button>
              </div>
            </div>
          ) : null}
          <div className={room.local} hidden={!camera.hasVideo || ringingHere}>
            <video
              ref={bindVideo}
              autoPlay
              playsInline
              muted
              className={
                facing === 'user' && camOn
                  ? `${room.video} ${room.mirror}`
                  : camOn
                    ? room.video
                    : styles.hidden
              }
            />
            <span className={room.tag}>{t('screen.you')}</span>
          </div>
        </section>
        {notice ? (
          <output className={styles.notice}>
            {notice.text ? <span>{notice.text}</span> : null}
            <Button size="sm" variant="secondary" onDark onClick={() => answerNotice(notice.kind)}>
              {notice.label}
            </Button>
          </output>
        ) : null}
      </div>

      {ringingHere ? null : (
        <div className={room.controls}>
          <Button
            variant="secondary"
            iconOnly
            onDark
            onClick={camera.toggleMic}
            disabled={camera.status !== 'ready'}
            aria-pressed={!micOn}
            aria-label={t('screen.mute')}
            title={micLabel}
          >
            <Icon name={micOn ? 'mic' : 'micOff'} size="lg" />
          </Button>
          <Button
            variant="secondary"
            iconOnly
            onDark
            onClick={camera.toggleCam}
            disabled={camera.status !== 'ready' || camera.busy}
            aria-pressed={!camOn}
            aria-label={t('screen.cameraOff')}
            title={camLabel}
          >
            <Icon name={camOn ? 'video' : 'videoOff'} size="lg" />
          </Button>
          <Button
            variant="danger"
            iconOnly
            className={styles.hangUp}
            onClick={() => void hangUp()}
            aria-label={t('screen.hangUp')}
            title={t('screen.hangUp')}
          >
            <Icon name="hangup" size="lg" />
          </Button>
        </div>
      )}

      <CallMenuView
        dialog={menu}
        ids={{ title: 'call-menu-title', camera: 'call-camera', mic: 'call-mic' }}
        text={{
          title: t('menu.title'),
          close: t('menu.close'),
          report: t('menu.report'),
          block: t('menu.block'),
          switchCamera: t('menu.switchCamera'),
          cameraSelect: t('menu.cameraSelect'),
          micSelect: t('menu.micSelect'),
          cameraOption: (number) => t('menu.cameraOption', { number }),
          micOption: (number) => t('menu.micOption', { number }),
        }}
        canReport={canReport}
        onReport={() => reportDialog.current?.showModal()}
        onBlock={() => blockDialog.current?.showModal()}
        onSwitchCamera={camera.canFlip && camera.hasVideo ? () => void camera.flip() : null}
        busy={camera.busy}
        cameras={{
          items: camera.cameras,
          selected: camera.cameraId,
          onSelect: (deviceId) => void camera.selectCamera(deviceId),
        }}
        microphones={{
          items: camera.microphones,
          selected: camera.microphoneId,
          onSelect: (deviceId) => void camera.selectMicrophone(deviceId),
        }}
      />
      <CallReport
        dialog={reportDialog}
        name={otherName}
        reasons={reasons}
        onSend={sendReport}
        onHangUp={() => void hangUp()}
      />
      <CallBlock dialog={blockDialog} name={otherName} onBlock={block} />
    </div>
  );
}

type EndedCardProps = {
  kind: EndKind;
  name: string;
  chat: string;
  again: string;
  other: string | null;
};

/** What a call that is over says, and the one or two places to go next (whole document loads). */
function EndedCard({ kind, name, chat, again, other }: EndedCardProps) {
  const t = useTranslations('Calls');
  const retry = kind === 'noAnswer' || kind === 'failed' || kind === 'unavailable';
  return (
    <div className={styles.endedWrap}>
      <div className={styles.ended}>
        <h1 className={styles.endedTitle}>{t(`ended.${kind}`, { name })}</h1>
        <div className={styles.endedActions}>
          {other ? (
            <Button href={other} external>
              {t('screen.goToCall')}
            </Button>
          ) : null}
          {retry ? (
            <Button href={again} external>
              {t('screen.tryAgain')}
            </Button>
          ) : null}
          <Button href={chat} external variant="secondary" onDark>
            {t('screen.back')}
          </Button>
        </div>
      </div>
    </div>
  );
}

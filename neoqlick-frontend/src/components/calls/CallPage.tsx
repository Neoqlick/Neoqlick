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
import {
  callIdOf,
  endKindOf,
  inCall,
  reduce,
  type CallState,
  type EndKind,
} from '@/lib/call-machine';
import { joinCall, type CallMedia, type CallMediaState } from '@/lib/call-media';
import {
  callEventsEndpoint,
  callPageHref,
  chatHref,
  isMarked,
  markCall,
  within,
  type CallActions,
  type CallEvent,
  type OpenCall,
  type CallApp,
} from '@/lib/calls';
import { useFullScreenLayer } from '@/lib/full-screen-layer';
import { useScreenWakeLock } from '@/lib/wake-lock';
import styles from './Call.module.css';
import { CallBlock, CallReport } from './CallReport';
import { useCallCamera } from './use-call-camera';
import { useCallStream } from './use-call-stream';
import { useRingLeft } from './use-ring-left';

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
/** A hang-up waits this long for the server to hear it, and no longer: the screen has changed already. */
const END_LIMIT_MS = 3_000;
/** A hang-up waits this long for a start that is still on its way to say which call it made. */
const START_WAIT_MS = 5_000;
/**
 * The server tells every stream of the person that the call ended when it is answered (their other
 * devices stop ringing, and so does this page): for this long after this page's own answer an end of
 * that kind is checked with the server, never believed.
 */
const ACCEPT_SETTLE_MS = 6_000;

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
  const [mediaState, setMediaState] = useState<CallMediaState>('waiting');
  const [remote, setRemote] = useState({ here: false, picture: false });
  const [soundBlocked, setSoundBlocked] = useState(false);
  const [rejoin, setRejoin] = useState(0);
  const [answering, setAnswering] = useState(false);
  /** The person hung up and the server has not been told yet: no links, nothing to press. */
  const [hangingUp, setHangingUp] = useState(false);
  /** A ring that was still ringing for the server when its count ended starts a new count. */
  const [round, setRound] = useState(0);
  const layer = useRef<HTMLDivElement>(null);
  const remoteVideo = useRef<HTMLVideoElement | null>(null);
  const media = useRef<CallMedia | null>(null);
  const started = useRef(false);
  const accepted = useRef(false);
  /** This page's answer is on its way. */
  const accepting = useRef(false);
  /** When this page's answer was last sent or answered (0: never). */
  const acceptedAt = useRef(0);
  /** What the start says when it is answered: the call's id, or null. */
  const startedId = useRef<Promise<string | null>>(Promise.resolve(null));
  const latest = useRef<CallState>({ phase: 'loading' });
  /** What the first read of the open call says (a hang-up before the page is drawn needs it). */
  const opened = useRef<Promise<OpenCall | null>>(Promise.resolve(null));
  /** The call a start made after the person had hung up: already cancelled. */
  const cancelledStart = useRef<string | null>(null);
  /** That cancel on its way: a hang-up waits for it. */
  const cancelSent = useRef<Promise<unknown> | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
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
  const busyNow = inCall(state) || phase === 'starting' || phase === 'elsewhere';
  useEffect(() => {
    latest.current = state;
  });
  useRealtimeBusy(busyNow);
  useScreenWakeLock(phase === 'connecting' || phase === 'live');
  useFullScreenLayer(layer, true);

  /** The page the person goes back to: always a full document load. */
  const letGo = useCallback(() => {
    leaving.current = true;
    stopCamera();
    media.current?.close();
    media.current = null;
  }, [stopCamera]);
  const leave = useCallback(
    (to: string) => {
      letGo();
      window.location.assign(to);
    },
    [letGo],
  );
  const toChat = () => leave(chatHref(app, locale, tieId, ownHost));

  // Opening: what the server says of this person's open call decides what the page is.
  useEffect(() => {
    const run = { live: true };
    const read = actions
      .current()
      .then((result) => (result.ok ? result.call : null))
      .catch(() => null);
    opened.current = read;
    void read.then((current) => {
      if (!run.live) return;
      if (current?.name) setOtherName(current.name);
      dispatch({
        type: 'open',
        current,
        tieId,
        start,
        mine: current ? isMarked(current.id) : false,
      });
    });
    return () => {
      run.live = false;
    };
  }, [actions, tieId, start]);

  /** Cancels a call that a start made after the person had hung up (ending it if it was answered). */
  const cancelLate = useCallback(
    async (call: string) => {
      const result = await actions.cancel({ id: call }).catch(() => null);
      if (result && !result.ok) await actions.end({ id: call }).catch(() => null);
    },
    [actions],
  );

  // The caller's start: once, and the address forgets `?new=1` before it is sent, so a reload in the
  // middle resumes what the server has and never starts a second call.
  useEffect(() => {
    // A person who hung up before the page was drawn starts nothing.
    if (phase !== 'starting' || started.current || leaving.current) return;
    started.current = true;
    window.history.replaceState(null, '', callPageHref(app, locale, tieId, ownHost));
    const sent = (async (): Promise<string | null> => {
      const result = await actions
        .start({ tieId })
        .catch(() => ({ ok: false as const, error: 'failed' as const }));
      if (result.ok) {
        if (leaving.current) {
          // The person hung up while this was on its way: the call it made is cancelled now.
          cancelledStart.current = result.id;
          cancelSent.current = cancelLate(result.id);
          return result.id;
        }
        markCall(result.id);
        dispatch({ type: 'started', id: result.id, ringExpiresAt: result.ringExpiresAt });
        return result.id;
      }
      if (result.error === 'busy' || result.error === 'failed') {
        // Both people calling each other at once, a reload in the middle, a lost answer: the server
        // says which call is open, and the page opens that.
        const open = await actions
          .current()
          .then((read) => (read.ok ? read.call : null))
          .catch(() => null);
        if (open && leaving.current) {
          // Hung up while the answer was lost: a ringing call this person made here is cancelled.
          if (open.tieId === tieId && open.role === 'CALLER' && open.state === 'RINGING') {
            cancelledStart.current = open.id;
            cancelSent.current = cancelLate(open.id);
            return open.id;
          }
        } else if (open) {
          // Only a ringing call this person made is this window's (the answer was lost). One that is
          // ringing for them is theirs to answer, and an active one belongs to another device.
          const mine = open.tieId === tieId && open.role === 'CALLER' && open.state === 'RINGING';
          if (mine) markCall(open.id);
          if (open.name) setOtherName(open.name);
          dispatch({ type: 'resume', current: open, tieId, mine });
          return open.tieId === tieId ? open.id : null;
        }
      }
      dispatch({ type: 'startFailed', error: result.error });
      return null;
    })();
    startedId.current = sent;
  }, [phase, actions, tieId, app, locale, ownHost, cancelLate]);

  /**
   * Asks the server what the call is now and lets the machine settle on it. A read that fails is
   * tried once more after a second.
   */
  const reconcile = useCallback(
    (rearm = false) => {
      function read(again: boolean) {
        void actions
          .current()
          .then((result) => {
            if (!alive.current) return;
            if (!result.ok) throw new Error('unread');
            const call = result.call;
            // Still ringing for the server when the count is over: the count begins again.
            if (rearm && call && call.state === 'RINGING') setRound((count) => count + 1);
            dispatch({
              type: 'event',
              event: { type: 'snapshot', call },
              tieId,
              mine: call ? isMarked(call.id) : true,
            });
          })
          .catch(() => {
            if (again) setTimeout(() => alive.current && read(false), 1_000);
          });
      }
      read(true);
    },
    [actions, tieId],
  );

  /**
   * What the stream says, except what the server sends this page about its own answer. While the
   * answer is on its way nothing of the stream decides (the answer does); a call that "ended" while
   * it rings here, or just after the answer, was answered (here or on another device): the server
   * says which.
   */
  const onEvent = useCallback(
    (event: CallEvent) => {
      const current = latest.current;
      if (current.phase === 'ringing' && accepting.current) return;
      const settling = acceptedAt.current > 0 && Date.now() - acceptedAt.current < ACCEPT_SETTLE_MS;
      if (
        event.type === 'ended' &&
        event.reason === 'ended' &&
        callIdOf(current) === event.id &&
        (current.phase === 'ringing' ||
          (settling && (current.phase === 'connecting' || current.phase === 'live')))
      ) {
        reconcile();
        return;
      }
      // A stream that says "no call" may have missed something: the server is asked.
      if (
        event.type === 'snapshot' &&
        event.call === null &&
        (current.phase === 'calling' || current.phase === 'ringing')
      ) {
        reconcile();
        return;
      }
      const id = event.type === 'snapshot' ? (event.call?.id ?? null) : event.id;
      dispatch({ type: 'event', event, tieId, mine: id ? isMarked(id) : true });
    },
    [tieId, reconcile],
  );

  useCallStream(callEventsEndpoint(app, locale, ownHost), onEvent, busyNow);

  // Back on the page after a lock screen or another tab: the stream may have missed the end.
  useEffect(() => {
    if (!busyNow) return undefined;
    const seen = () => {
      if (document.visibilityState === 'visible') reconcile();
    };
    document.addEventListener('visibilitychange', seen);
    return () => document.removeEventListener('visibilitychange', seen);
  }, [busyNow, reconcile]);

  // A ring runs 30 seconds from the moment it arrived here (never by the device clock), and when it
  // is over the server is asked what became of it.
  const ringing = phase === 'calling' || phase === 'ringing';
  const expires = ringing ? state.ringExpiresAt : null;
  const left = useRingLeft(ringing && id ? `${id}:${round}` : null, expires, false, () =>
    reconcile(true),
  );

  // The camera and microphone: for the caller at once, for the person called after Accept.
  // A window that only shows a call it did not start or answer opens nothing.
  const wantsMedia =
    phase === 'starting' ||
    (phase === 'calling' && state.mine) ||
    phase === 'connecting' ||
    phase === 'live';
  useEffect(() => {
    if (wantsMedia && camera.status === 'idle') void openCamera();
    if (!wantsMedia && camera.status !== 'idle' && camera.status !== 'closed') stopCamera();
  }, [wantsMedia, camera.status, openCamera, stopCamera]);

  // The room: joined once the call is active and the microphone is there; a token for each join.
  const joining = (phase === 'connecting' || phase === 'live') && camera.status === 'ready';
  const { source } = camera;
  useEffect(() => {
    if (!joining || !id) return undefined;
    const run: {
      alive: boolean;
      attempt: number;
      /** A token was given already: this is a rejoin, and a busy media server is waited for. */
      tried: boolean;
      timer?: ReturnType<typeof setTimeout>;
    } = { alive: true, attempt: 0, tried: false };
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
        if (token && (token.error === 'ended' || (token.error === 'unavailable' && !run.tried))) {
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
      run.tried = true;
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

  // A page restored from the browser's back-forward cache has lost its camera and room: it is loaded
  // again, which resumes from what the server says.
  useEffect(() => {
    const restored = (event: PageTransitionEvent) => {
      if (event.persisted) window.location.reload();
    };
    window.addEventListener('pageshow', restored);
    return () => window.removeEventListener('pageshow', restored);
  }, []);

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
    if (state.phase !== 'ringing' || accepted.current) return;
    // A second tap while the first is on its way does nothing.
    accepted.current = true;
    accepting.current = true;
    acceptedAt.current = Date.now();
    setAnswering(true);
    const call = state.id;
    let result = await actions.accept({ id: call }).catch(() => null);
    if (!result) {
      // The answer was lost on the way: the server may have taken the call all the same.
      const open = await actions
        .current()
        .then((read) => (read.ok ? read.call : null))
        .catch(() => null);
      if (open?.id === call && open.state === 'ACTIVE') result = { ok: true };
    }
    accepting.current = false;
    acceptedAt.current = Date.now();
    if (result?.ok) {
      // This window won the call: only now is it marked as this tab's.
      markCall(call);
      dispatch({ type: 'acceptedByMe' });
      // What the stream said meanwhile was not believed: the server is asked once the answer is in.
      reconcile();
      return;
    }
    accepted.current = false;
    acceptedAt.current = 0;
    setAnswering(false);
    if (result && !result.ok && (result.error === 'ended' || result.error === 'notAllowed')) {
      // Answered elsewhere, cancelled or over: the server says which, and the screen says the same.
      reconcile();
      return;
    }
    dispatch({ type: 'over', reason: result && !result.ok ? endKindOf[result.error] : 'failed' });
  }

  /**
   * Hanging up stops the camera, the microphone and the room and changes the screen first, whatever
   * the network does; the server is told after, for three seconds at most. A cancel that is refused
   * because the call was answered in that instant ends the call instead.
   */
  async function hangUp() {
    if (leaving.current) return;
    const was = state.phase;
    letGo();
    setHangingUp(true);
    // A reload of the page must not start a call that was hung up before it began.
    window.history.replaceState(null, '', callPageHref(app, locale, tieId, ownHost));
    dispatch({ type: 'hungUp' });
    let call = id;
    let kind: 'decline' | 'cancel' | 'end' =
      was === 'ringing' ? 'decline' : was === 'calling' || was === 'starting' ? 'cancel' : 'end';
    if (!call && was === 'loading') {
      // Before the first read came back: what it says is what there is to leave.
      const read = await within(opened.current, END_LIMIT_MS);
      if (read && read.tieId === tieId && (read.state === 'RINGING' || isMarked(read.id))) {
        call = read.id;
        kind = read.state === 'ACTIVE' ? 'end' : read.role === 'CALLER' ? 'cancel' : 'decline';
      }
    }
    // A start that has not said its call yet is waited for a little, then cancelled by its id (a
    // start that answers later cancels it itself).
    if (!call && was === 'starting') call = await within(startedId.current, START_WAIT_MS);
    if (call && call === cancelledStart.current) {
      // The start answered after the hang-up and cancelled its own call: that is waited for too.
      await within(cancelSent.current ?? Promise.resolve(), END_LIMIT_MS);
    } else if (call) {
      const send = async () => {
        const result = await actions[kind]({ id: call }).catch(() => null);
        if (kind === 'cancel' && result && !result.ok)
          await actions.end({ id: call }).catch(() => null);
      };
      await within(send(), END_LIMIT_MS);
    }
    toChat();
  }

  function joinHere() {
    if (state.phase !== 'elsewhere') return;
    // The person chose this window: the other device is put out of the room by the new token.
    markCall(state.id);
    dispatch({ type: 'join' });
    // A tap of the person: the camera and the microphone open at it.
    void openCamera(true);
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

  // One notice for each thing that is wrong: the microphone's never hides the camera's.
  const notices: {
    kind: 'retryMic' | 'retryMicrophone' | 'hear' | 'retryCamera';
    text: string | null;
    label: string;
  }[] = [];
  if (
    camera.status === 'blocked' &&
    (phase === 'calling' || phase === 'connecting' || phase === 'live')
  ) {
    notices.push({ kind: 'retryMic', text: t('screen.micBlocked'), label: t('screen.retry') });
  }
  if (camera.micStopped && camera.status === 'ready') {
    notices.push({
      kind: 'retryMicrophone',
      text: t('screen.micStopped'),
      label: t('screen.retry'),
    });
  }
  if (soundBlocked && phase === 'live') {
    notices.push({ kind: 'hear', text: null, label: t('screen.tapToHear') });
  }
  if (
    (camera.notice === 'interrupted' || camera.notice === 'noCamera') &&
    camera.status === 'ready'
  ) {
    notices.push({
      kind: 'retryCamera',
      text: t(camera.notice === 'interrupted' ? 'screen.cameraStopped' : 'screen.noCamera'),
      label: t('screen.retryCamera'),
    });
  }

  function answerNotice(kind: 'retryMic' | 'retryMicrophone' | 'hear' | 'retryCamera') {
    if (kind === 'retryMic') void openCamera(true);
    else if (kind === 'retryMicrophone') void camera.retryMicrophone();
    else if (kind === 'retryCamera') void camera.retryCamera();
    else {
      // Inside the tap: the sound is asked for by the gesture that the browser wants.
      media.current?.unmute();
      setSoundBlocked(false);
    }
  }

  const ringingHere = phase === 'ringing';
  const elsewhereHere = phase === 'elsewhere';
  const showTop = phase !== 'loading';
  const canReport = Boolean(id) && (phase === 'connecting' || phase === 'live');
  const micLabel = t(micOn ? 'screen.mute' : 'screen.unmute');
  const camLabel = t(camOn ? 'screen.cameraOff' : 'screen.cameraOn');

  const screen = (
    <>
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
                  ) : elsewhereHere ? (
                    <>
                      <p className={styles.ringName}>{t('screen.elsewhere')}</p>
                      <div className={styles.answer}>
                        <Button size="sm" onClick={joinHere}>
                          {t('screen.joinHere')}
                        </Button>
                        <Button
                          size="sm"
                          variant="secondary"
                          onDark
                          href={chatHref(app, locale, tieId, ownHost)}
                          external
                        >
                          {t('screen.back')}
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
                  disabled={ringingHere || elsewhereHere}
                >
                  <Icon name="more" size="lg" />
                </Button>
              </div>
            </div>
          ) : null}
          <div className={room.local} hidden={!camera.hasVideo || ringingHere || elsewhereHere}>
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
        {notices.map((notice) => (
          <output key={notice.kind} className={styles.notice}>
            {notice.text ? <span>{notice.text}</span> : null}
            <Button size="sm" variant="secondary" onDark onClick={() => answerNotice(notice.kind)}>
              {notice.label}
            </Button>
          </output>
        ))}
      </div>

      {ringingHere || elsewhereHere ? null : (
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
    </>
  );

  const over = state.phase === 'ended' ? state : null;
  return (
    <div ref={layer} className={`${room.room} ${room.immersive}`} data-phase={phase}>
      {over && hangingUp ? (
        <div className={styles.endedWrap}>
          <div className={styles.ended}>
            <p className={room.status} aria-live="polite">
              <span className={room.spinner} aria-hidden="true" />
              {t('screen.hangingUp')}
            </p>
          </div>
        </div>
      ) : over ? (
        <EndedCard
          kind={over.reason}
          name={otherName}
          chat={chatHref(app, locale, tieId, ownHost)}
          again={callPageHref(app, locale, tieId, ownHost, { start: true })}
          other={over.elsewhere ? callPageHref(app, locale, over.elsewhere.tieId, ownHost) : null}
          onReport={over.answered ? () => reportDialog.current?.showModal() : null}
          onBlock={over.answered ? () => blockDialog.current?.showModal() : null}
        />
      ) : (
        screen
      )}
      {over ? null : (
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
      )}
      <CallReport
        dialog={reportDialog}
        name={otherName}
        reasons={reasons}
        onSend={sendReport}
        onHangUp={() => (over ? toChat() : void hangUp())}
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
  /** The call was answered: it can be reported or its person blocked. */
  onReport: (() => void) | null;
  onBlock: (() => void) | null;
};

/** What a call that is over says, and the one or two places to go next (whole document loads). */
function EndedCard({ kind, name, chat, again, other, onReport, onBlock }: EndedCardProps) {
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
        {onReport || onBlock ? (
          <div className={styles.endedActions}>
            {onReport ? (
              <Button size="sm" variant="ghost" onDark onClick={onReport}>
                {t('menu.report')}
              </Button>
            ) : null}
            {onBlock ? (
              <Button size="sm" variant="ghost" onDark onClick={onBlock}>
                {t('menu.block')}
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}

'use client';

import { useTranslations } from 'next-intl';
import { usePathname } from 'next/navigation';
import { useEffect, useId, useRef, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { useOwnHost } from '@/i18n/webapp-context';
import {
  callEventsEndpoint,
  callPageHref,
  isCallPath,
  markCall,
  type CallActions,
  type CallApp,
  type CallEvent,
} from '@/lib/calls';
import styles from './IncomingCall.module.css';
import { useCallStream } from './use-call-stream';
import { useRingLeft } from './use-ring-left';

/** The name of each app as the ring says it: a brand name, never translated. */
const APP_NAME: Record<CallApp, string> = { swipe: 'Swipe', cruising: 'Cruising' };

type Ringing = {
  id: string;
  tieId: string;
  name: string;
  ringExpiresAt: string;
  /** The ring was just made (its own event): its time is counted whole from now. */
  fresh: boolean;
  /** The person was typing when it came: focus stays where it was and the ring is announced. */
  typing: boolean;
};

/** Whether the focus is in something the person writes in: a ring never takes it from there. */
function isTyping(): boolean {
  const element = document.activeElement;
  if (!(element instanceof HTMLElement)) return false;
  return (
    element.isContentEditable ||
    element instanceof HTMLInputElement ||
    element instanceof HTMLTextAreaElement ||
    element instanceof HTMLSelectElement
  );
}

type IncomingCallProps = {
  app: CallApp;
  locale: string;
  actions: Pick<CallActions, 'accept' | 'decline' | 'current'>;
};

/**
 * The ring of a call, in the shell of an app: it listens to the app's own stream while the page is
 * seen, and shows who is calling with Accept and Decline. Accepting asks the server and then loads
 * the call page as a whole document (never client navigation), which asks for the camera and the
 * token itself. The database is the truth: a ring that the stream never told of is found by the
 * snapshot every connection starts with. It stays out of a call page, which has its own.
 */
export function IncomingCall({ app, locale, actions }: IncomingCallProps) {
  const t = useTranslations('Calls.ring');
  const ownHost = useOwnHost();
  const onCallPage = isCallPath(usePathname() ?? '');
  const [ringing, setRinging] = useState<Ringing | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  /** A new count of the same ring: the server still said it rings when the last one ended. */
  const [round, setRound] = useState(0);
  /** The count is over and the server is being asked: the ring stays until it answers. */
  const [checking, setChecking] = useState(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const pressed = useRef(false);
  const accept = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const leftId = useId();

  /**
   * The count is over, or the stream said there is no call: the ring that is shown is checked with
   * the server. While the server says it rings, it stays (a clock that is ahead, a frame that was
   * lost); a read that fails is tried once more after a second.
   */
  async function confirm(again = true) {
    const shown = ringing?.id;
    if (!shown) return;
    const result = await actions.current().catch(() => null);
    if (!alive.current) return;
    if (!result?.ok) {
      if (again) setTimeout(() => alive.current && void confirm(false), 1_000);
      else setChecking(false);
      return;
    }
    const call = result.call;
    if (call && call.id === shown && call.role === 'CALLEE' && call.state === 'RINGING') {
      setRound((count) => count + 1);
    } else {
      setRinging((now) => (now?.id === shown ? null : now));
    }
    setChecking(false);
  }

  useCallStream(
    callEventsEndpoint(app, locale, ownHost),
    (event: CallEvent) => {
      if (event.type === 'snapshot') {
        const call = event.call;
        if (!call) {
          // Nothing open, says a stream that may have missed something: the server is asked before a
          // ring that is still in time goes (a lost frame is not the end of a call).
          void confirm();
          return;
        }
        // A call the person made, or one that is answered, is not a ring.
        setRinging(
          call.role === 'CALLEE' && call.state === 'RINGING'
            ? {
                id: call.id,
                tieId: call.tieId,
                name: call.name ?? '',
                ringExpiresAt: call.ringExpiresAt,
                fresh: false,
                typing: isTyping(),
              }
            : null,
        );
        return;
      }
      if (event.type === 'ringing') {
        pressed.current = false;
        setFailed(false);
        setBusy(false);
        setRinging({
          id: event.id,
          tieId: event.tieId,
          name: event.name,
          ringExpiresAt: event.ringExpiresAt,
          fresh: true,
          typing: isTyping(),
        });
        return;
      }
      // Cancelled, missed, or answered in another window: the ring stops.
      if (event.type === 'ended')
        setRinging((current) => (current?.id === event.id ? null : current));
    },
    !onCallPage,
  );

  const id = ringing?.id ?? null;
  const typing = ringing?.typing ?? false;
  // A visible countdown, in words, from the moment the ring arrived.
  const left = useRingLeft(
    id ? `${id}:${round}` : null,
    ringing?.ringExpiresAt ?? null,
    ringing?.fresh ?? false,
    () => {
      setChecking(true);
      void confirm();
    },
  );

  // Focus goes to Accept when the ring appears, unless the person is writing: then it is announced.
  useEffect(() => {
    if (id && !typing) accept.current?.focus();
  }, [id, typing]);

  // Over by the clock: the server's own end is on its way, and a ring is never kept.
  if (onCallPage || !ringing || (left === 0 && !checking)) return null;

  async function answer() {
    if (!ringing || pressed.current) return;
    // A second tap while the first is on its way does nothing.
    pressed.current = true;
    setBusy(true);
    setFailed(false);
    const call = ringing;
    let result = await actions.accept({ id: call.id }).catch(() => null);
    if (!result) {
      // The answer was lost on the way: the server may have taken the call all the same.
      const open = await actions.current().catch(() => null);
      if (open?.ok && open.call?.id === call.id && open.call.state === 'ACTIVE') {
        result = { ok: true };
      }
    }
    if (result?.ok) {
      // This tab won the call: the call page then opens its camera without asking who is joining.
      markCall(call.id);
      // A whole document: the call page keeps the policy of its own first load.
      window.location.assign(callPageHref(app, locale, ringing.tieId, ownHost));
      return;
    }
    // Over already (another window answered, or it was cancelled), or it did not work.
    pressed.current = false;
    setBusy(false);
    if (result && !result.ok && result.error === 'ended') setRinging(null);
    else setFailed(true);
  }

  async function refuse() {
    if (!ringing || pressed.current) return;
    pressed.current = true;
    setBusy(true);
    await actions.decline({ id: ringing.id }).catch(() => null);
    setRinging(null);
    pressed.current = false;
    setBusy(false);
  }

  return (
    <div
      className={styles.ring}
      role="alertdialog"
      aria-labelledby={titleId}
      aria-describedby={leftId}
    >
      {typing ? (
        <p className={styles.hidden} role="alert">
          {t('title', { name: ringing.name || t('someone') })}
        </p>
      ) : null}
      <div className={styles.text}>
        <p id={titleId} className={styles.title}>
          {t('title', { name: ringing.name || t('someone') })}
        </p>
        <p className={styles.app}>{t('inApp', { app: APP_NAME[app] })}</p>
        <p id={leftId} className={styles.left}>
          {failed ? t('failed') : busy ? t('answering') : t('left', { seconds: left })}
        </p>
      </div>
      <div className={styles.actions}>
        <Button ref={accept} size="sm" disabled={busy} onClick={() => void answer()}>
          {t('accept')}
        </Button>
        <Button variant="secondary" size="sm" disabled={busy} onClick={() => void refuse()}>
          {t('decline')}
        </Button>
      </div>
    </div>
  );
}

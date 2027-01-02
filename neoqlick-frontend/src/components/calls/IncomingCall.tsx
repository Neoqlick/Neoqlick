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
  secondsLeft,
  type CallActions,
  type CallApp,
  type CallEvent,
} from '@/lib/calls';
import styles from './IncomingCall.module.css';
import { useCallStream } from './use-call-stream';

/** The name of each app as the ring says it: a brand name, never translated. */
const APP_NAME: Record<CallApp, string> = { swipe: 'Swipe', cruising: 'Cruising' };

type Ringing = { id: string; tieId: string; name: string; ringExpiresAt: string };

type IncomingCallProps = {
  app: CallApp;
  locale: string;
  actions: Pick<CallActions, 'accept' | 'decline'>;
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
  const [now, setNow] = useState(() => Date.now());
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const pressed = useRef(false);
  const accept = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const leftId = useId();

  useCallStream(
    callEventsEndpoint(app, locale, ownHost),
    (event: CallEvent) => {
      if (event.type === 'snapshot') {
        const call = event.call;
        // A call the person made, or one that is answered, is not a ring.
        setRinging(
          call && call.role === 'CALLEE' && call.state === 'RINGING'
            ? {
                id: call.id,
                tieId: call.tieId,
                name: call.name ?? '',
                ringExpiresAt: call.ringExpiresAt,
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
  const expires = ringing?.ringExpiresAt ?? null;
  // A visible countdown, in words: one tick a second while it rings.
  useEffect(() => {
    if (!id) return undefined;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [id]);
  const left = expires ? secondsLeft(expires, now) : 0;

  // Focus goes to Accept when the ring appears.
  useEffect(() => {
    if (id) accept.current?.focus();
  }, [id]);

  // Over by the clock: the server's own end is on its way, and a ring is never kept.
  if (onCallPage || !ringing || left === 0) return null;

  async function answer() {
    if (!ringing || pressed.current) return;
    // A second tap while the first is on its way does nothing.
    pressed.current = true;
    setBusy(true);
    setFailed(false);
    const result = await actions.accept({ id: ringing.id }).catch(() => null);
    if (result?.ok) {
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

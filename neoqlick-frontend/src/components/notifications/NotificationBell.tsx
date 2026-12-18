'use client';

import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';
import { Link, usePathname } from '@/i18n/navigation';
import { announcement, BELL_POLL_MS, bellCount, notificationsHref } from '@/lib/notifications';
import type { Webapp } from '@/lib/webapps';
import { realtimeBusy } from './busy';
import styles from './NotificationBell.module.css';

type NotificationBellProps = {
  app: Webapp;
  /** The unread count the server rendered. */
  initial: number;
  /** The route handler of this app the bell asks (never the API). */
  endpoint: string;
};

/**
 * The notification centre's bell in an app's header: a link to the app's notifications page,
 * named in words ("Notifications, 3 unread"), with the count capped at "99+". It asks its own
 * app's route handler every minute and on every navigation, only while the page is visible and no
 * call or Live is on, and a visually hidden polite region says "N new notifications" when the
 * count rises (at most once a minute).
 */
export function NotificationBell({ app, initial, endpoint }: NotificationBellProps) {
  const t = useTranslations('Notifications');
  // The last count asked, with the server's count it was asked under: a fresh server count wins.
  const [asked, setAsked] = useState<{ initial: number; unread: number } | null>(null);
  const [spoken, setSpoken] = useState('');
  const unread = asked && asked.initial === initial ? asked.unread : initial;
  const known = useRef(initial);
  const lastSpoke = useRef<number | null>(null);
  const pathname = usePathname();

  // What the bell shows now is what a rise is measured against (a fresh server count included).
  useEffect(() => {
    known.current = unread;
  }, [unread]);

  useEffect(() => {
    const stop = new AbortController();
    const refresh = () => {
      if (document.visibilityState !== 'visible' || realtimeBusy()) return;
      void fetch(endpoint, { cache: 'no-store', signal: stop.signal })
        .then(async (response) => {
          if (!response.ok) return;
          const body = (await response.json()) as { app?: unknown };
          if (stop.signal.aborted || typeof body.app !== 'number') return;
          const rise = announcement(known.current, body.app, lastSpoke.current, Date.now());
          known.current = body.app;
          setAsked({ initial, unread: body.app });
          if (rise !== null) {
            lastSpoke.current = Date.now();
            setSpoken(t('newAnnouncement', { count: rise }));
          }
        })
        .catch(() => {
          // Offline or a hiccup: the next round asks again.
        });
    };
    refresh();
    const timer = setInterval(refresh, BELL_POLL_MS);
    return () => {
      stop.abort();
      clearInterval(timer);
    };
  }, [endpoint, pathname, initial, t]);

  const count = bellCount(unread);
  return (
    <>
      <Link
        href={notificationsHref(app)}
        prefetch={false}
        className={styles.bell}
        aria-label={
          count ? (unread > 99 ? t('bellMany') : t('bellUnread', { count: unread })) : t('bell')
        }
      >
        <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false">
          <path
            d="M12 3a6 6 0 0 0-6 6v3.6L4.3 15.4A1 1 0 0 0 5.2 17h13.6a1 1 0 0 0 .9-1.6L18 12.6V9a6 6 0 0 0-6-6Zm-2.5 15a2.5 2.5 0 0 0 5 0"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
        {count ? (
          <span className={styles.count} aria-hidden="true">
            {count}
          </span>
        ) : null}
      </Link>
      <output className={styles.live} aria-live="polite" aria-atomic="true">
        {spoken}
      </output>
    </>
  );
}

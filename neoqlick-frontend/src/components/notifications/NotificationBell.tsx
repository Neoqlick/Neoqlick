'use client';

import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';
import { Link, usePathname } from '@/i18n/navigation';
import { announcement, bellCount, notificationsHref } from '@/lib/notifications';
import type { Webapp } from '@/lib/webapps';
import { refreshCounts, subscribeCounts } from './counts-feed';
import styles from './NotificationBell.module.css';
import { Icon } from '@/components/ui/Icon';

type NotificationBellProps = {
  app: Webapp;
  /** The unread count the server rendered. */
  initial: number;
  /** The route handler of this app the bell asks (never the API). */
  endpoint: string;
  /**
   * The page's address as a plain link with a page load of its own (the app host, where the bell can
   * lead from one app to another); without it, the app's own page through the router.
   */
  href?: string;
};

/**
 * The notification centre's bell in an app's header: a link to the app's notifications page,
 * named in words ("Notifications, 3 unread"), with the count capped at "99+". It asks its own
 * app's route handler every minute and on every navigation, only while the page is visible and no
 * call or Live is on, and a visually hidden polite region says "N new notifications" when the
 * count rises (at most once a minute).
 */
export function NotificationBell({ app, initial, endpoint, href }: NotificationBellProps) {
  const t = useTranslations('Notifications');
  // The last count asked, with the server's count it was asked under: a fresh server count wins.
  const [asked, setAsked] = useState<{ initial: number; unread: number } | null>(null);
  const [spoken, setSpoken] = useState('');
  const unread = asked && asked.initial === initial ? asked.unread : initial;
  const known = useRef(initial);
  const lastSpoke = useRef<number | null>(null);
  const pathname = usePathname();
  // On the app host every entry of the bar is a page load whose counts the server has just read:
  // asking again at once would double the calls of someone who only moves about.
  const fresh = useRef(href !== undefined);

  // What the bell shows now is what a rise is measured against (a fresh server count included).
  useEffect(() => {
    known.current = unread;
  }, [unread]);

  useEffect(() => {
    // The page's other listener (the app switcher) shares this one request a minute.
    const stop = subscribeCounts(endpoint, (body) => {
      const counted = (body as { app?: unknown } | null)?.app;
      if (typeof counted !== 'number') return;
      const rise = announcement(known.current, counted, lastSpoke.current, Date.now());
      known.current = counted;
      setAsked({ initial, unread: counted });
      if (rise !== null) {
        lastSpoke.current = Date.now();
        setSpoken(t('newAnnouncement', { count: rise }));
      }
    });
    if (fresh.current) fresh.current = false;
    else refreshCounts(endpoint);
    return stop;
  }, [endpoint, pathname, initial, t]);

  const count = bellCount(unread);
  const shared = {
    className: styles.bell,
    'data-testid': 'notification-bell',
    'aria-label': count
      ? unread > 99
        ? t('bellMany')
        : t('bellUnread', { count: unread })
      : t('bell'),
  };
  const face = (
    <>
      <Icon name="bell" />
      {count ? (
        <span className={styles.count} aria-hidden="true">
          {count}
        </span>
      ) : null}
    </>
  );
  return (
    <>
      {href ? (
        <a href={href} {...shared}>
          {face}
        </a>
      ) : (
        <Link href={notificationsHref(app)} prefetch={false} {...shared}>
          {face}
        </Link>
      )}
      <output className={styles.live} aria-live="polite" aria-atomic="true">
        {spoken}
      </output>
    </>
  );
}

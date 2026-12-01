'use client';

import { useRouter } from 'next/navigation';
import { useEffect } from 'react';
import { MAX_TIMER_MS, REFRESH_EVERY_MS } from '@/lib/swipe-flash';

/**
 * Asks the server for the page again every 15 seconds, only while `active` (a Flash is live with
 * its list on the page) and only while the page is visible: a hidden tab asks for nothing, and
 * nothing at all once no Flash is live. The server re-renders the list and the browser keeps what
 * the person was doing (a question open, the focus). One more refresh comes when the nearest Flash
 * ends (`endsAt`, in milliseconds), also without the 15 seconds (a page without lists), so the state,
 * numbers and names of a Flash that is over change at its end and not up to 15 seconds later, also
 * for a tab that was hidden at that moment.
 */
export function FlashRefresh({
  active,
  endsAt,
  everyMs = REFRESH_EVERY_MS,
}: {
  active: boolean;
  endsAt: number | null;
  everyMs?: number;
}) {
  const router = useRouter();

  useEffect(() => {
    if (!active && endsAt === null) return;
    const visible = () => document.visibilityState === 'visible';
    const every = active
      ? window.setInterval(() => {
          if (visible()) router.refresh();
        }, everyMs)
      : undefined;
    let atEnd: number | undefined;
    if (endsAt !== null) {
      const wait = Math.min(Math.max(endsAt - Date.now(), 0) + 1000, MAX_TIMER_MS);
      atEnd = window.setTimeout(() => {
        if (visible()) router.refresh();
      }, wait);
    }
    // A tab that was hidden when its Flash ended is brought up to date as soon as it is seen.
    const onVisible = () => {
      if (visible() && endsAt !== null && Date.now() >= endsAt) router.refresh();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      if (every !== undefined) window.clearInterval(every);
      if (atEnd !== undefined) window.clearTimeout(atEnd);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [active, endsAt, everyMs, router]);

  return null;
}

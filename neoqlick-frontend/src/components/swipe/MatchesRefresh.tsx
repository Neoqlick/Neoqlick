'use client';

import { useRouter } from 'next/navigation';
import { useEffect } from 'react';

/** How often the list beside a chat asks for the current counts and previews, while on screen. */
const REFRESH_MS = 30_000;

/** The width from which the list stands beside the chat; below it the list is not on screen. */
export const LIST_BESIDE = '(min-width: 64rem)';

/**
 * Keeps the list beside a chat current with messages that arrive in the other chats. It only runs
 * while the list is on screen (from 64rem, and when the window changes across it): a phone does not
 * render the chat page on the server every 30 s for a list it does not show.
 */
export function MatchesRefresh() {
  const router = useRouter();
  useEffect(() => {
    const wide = window.matchMedia(LIST_BESIDE);
    let timer: ReturnType<typeof setInterval> | undefined;
    const sync = () => {
      clearInterval(timer);
      timer = wide.matches
        ? setInterval(() => {
            if (document.visibilityState === 'visible') router.refresh();
          }, REFRESH_MS)
        : undefined;
    };
    sync();
    wide.addEventListener('change', sync);
    return () => {
      wide.removeEventListener('change', sync);
      clearInterval(timer);
    };
  }, [router]);
  return null;
}

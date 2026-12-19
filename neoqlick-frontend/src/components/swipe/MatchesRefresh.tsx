'use client';

import { useRouter } from 'next/navigation';
import { useEffect } from 'react';

/** How often the list beside a chat asks for the current counts and previews, while on screen. */
const REFRESH_MS = 30_000;

/** Keeps the list beside a chat current with messages that arrive in the other chats. */
export function MatchesRefresh() {
  const router = useRouter();
  useEffect(() => {
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') router.refresh();
    }, REFRESH_MS);
    return () => clearInterval(timer);
  }, [router]);
  return null;
}

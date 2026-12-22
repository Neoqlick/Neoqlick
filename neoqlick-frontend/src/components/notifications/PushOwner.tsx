'use client';

import { useEffect } from 'react';
import { withPushLock } from '@/lib/push-lock';

/** The account and subscription this tab has already asked about. */
const KEY = 'neoqlick.push-owner';

function asked(): string | null {
  try {
    return sessionStorage.getItem(KEY);
  } catch {
    return null;
  }
}

function remember(mark: string) {
  try {
    sessionStorage.setItem(KEY, mark);
  } catch {
    // A browser that keeps nothing: asked again on the next page.
  }
}

/**
 * The browser's one subscription on the app host is the account's that turned it on. When somebody
 * else signs in without the last person signing out, it is dropped here, on the first page they
 * open: the server says whether it is theirs, and forgets the other account's device. Asked once a
 * visit for each account and subscription; an answer that could not be had changes nothing. Renders
 * nothing.
 */
export function PushOwner({
  account,
  releaseAction,
}: {
  /** A mark of the signed-in account (not its id): it only has to differ between two. */
  account: string;
  releaseAction: (endpoint: string) => Promise<{ released: boolean | null }>;
}) {
  useEffect(() => {
    if (!('serviceWorker' in navigator)) return;
    void withPushLock(async () => {
      const registration = await navigator.serviceWorker.getRegistration('/');
      const subscription = await registration?.pushManager?.getSubscription();
      if (!subscription) return;
      const mark = `${account} ${subscription.endpoint}`;
      if (asked() === mark) return;
      const { released } = await releaseAction(subscription.endpoint);
      if (released === false) remember(mark);
      else if (released) await subscription.unsubscribe();
    }).catch(() => {
      // Best effort: the next page asks again.
    });
  }, [account, releaseAction]);
  return null;
}

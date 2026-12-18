'use client';

import { useEffect } from 'react';

/** The attribute of a sign-out form that asks this host's push device to be dropped first. */
export const SIGN_OUT_ATTRIBUTE = 'data-push-signout';

/** The longest the sign-out waits for the device to be forgotten. */
const WAIT_MS = 3_000;

/**
 * Signing out on an app's host unsubscribes that host's push device, best effort: the browser
 * unsubscribes and the website deletes the stored device, and then the sign-out goes on whatever
 * happened. Only the host's own worker can be reached from here, which is why the other hosts
 * keep theirs until they are signed out too. Renders nothing; without JavaScript the form signs out
 * as usual.
 */
export function PushSignOut({
  unsubscribeAction,
}: {
  unsubscribeAction: (endpoint: string) => Promise<{ ok: boolean }>;
}) {
  useEffect(() => {
    async function forget() {
      try {
        const registration = await navigator.serviceWorker.getRegistration('/');
        const subscription = await registration?.pushManager.getSubscription();
        if (!subscription) return;
        await Promise.race([
          unsubscribeAction(subscription.endpoint).catch(() => null),
          new Promise((resolve) => setTimeout(resolve, WAIT_MS)),
        ]);
        await subscription.unsubscribe().catch(() => false);
      } catch {
        // Best effort: signing out matters more.
      }
    }

    function onSubmit(event: SubmitEvent) {
      const form = event.target;
      if (!(form instanceof HTMLFormElement) || !form.hasAttribute(SIGN_OUT_ATTRIBUTE)) return;
      if (form.dataset.pushDone || !('serviceWorker' in navigator)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      void forget().finally(() => {
        form.dataset.pushDone = 'true';
        form.requestSubmit(event.submitter);
      });
    }

    document.addEventListener('submit', onSubmit, true);
    return () => document.removeEventListener('submit', onSubmit, true);
  }, [unsubscribeAction]);
  return null;
}

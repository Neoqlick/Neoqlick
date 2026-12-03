'use client';

import { useEffect } from 'react';

/** The service workers of the apps that have no component of their own (Swipe, Videochat). */
export type AppServiceWorkerScript = '/swipe-sw.js' | '/videochat-sw.js';

/**
 * Registers an app's service worker as soon as the app opens, so the installed app shows its
 * offline page instead of the browser's error with no connection, whether or not the member ever
 * turns notifications on (the push toggle registers the same file again, which is harmless).
 * The workers cache only the offline page and the icons. Renders nothing.
 */
export function AppServiceWorker({ script }: { script: AppServiceWorkerScript }) {
  useEffect(() => {
    // Not in development: the cached build files would hide hot reloads.
    if (process.env.NODE_ENV !== 'production' || !('serviceWorker' in navigator)) return;
    navigator.serviceWorker.register(script, { scope: '/' }).catch(() => {
      // Private windows and some browsers refuse it: the app works the same without it.
    });
  }, [script]);
  return null;
}

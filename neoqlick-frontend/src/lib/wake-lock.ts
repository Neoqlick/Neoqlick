'use client';

import { useEffect } from 'react';

type WakeLockSentinelLike = {
  released?: boolean;
  release: () => Promise<void>;
};

type WakeLockNavigator = Navigator & {
  wakeLock?: {
    request: (type: 'screen') => Promise<WakeLockSentinelLike>;
  };
};

/**
 * Keeps the device screen awake while `active` is true (e.g. during a Live broadcast or playback).
 * Silently no-ops when the browser does not support Screen Wake Lock or denies the request, and
 * re-acquires when the tab returns to the foreground.
 */
export function useScreenWakeLock(active: boolean): void {
  useEffect(() => {
    if (!active || typeof navigator === 'undefined') return;
    const wl = (navigator as WakeLockNavigator).wakeLock;
    if (!wl?.request) return;

    const abort = new AbortController();
    const state: { sentinel: WakeLockSentinelLike | null; acquiring: boolean } = {
      sentinel: null,
      acquiring: false,
    };

    async function acquire() {
      if (abort.signal.aborted || state.acquiring || document.visibilityState !== 'visible') return;
      state.acquiring = true;
      try {
        const next = await wl!.request('screen');
        if (abort.signal.aborted) {
          await next.release().catch(() => undefined);
          return;
        }
        if (state.sentinel && state.sentinel !== next && !state.sentinel.released) {
          void state.sentinel.release().catch(() => undefined);
        }
        state.sentinel = next;
      } catch {
        // Low-battery mode or unsupported context: safe to ignore.
      } finally {
        state.acquiring = false;
      }
    }

    function onVisibility() {
      if (document.visibilityState === 'visible' && (!state.sentinel || state.sentinel.released)) {
        void acquire();
      }
    }

    void acquire();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      abort.abort();
      document.removeEventListener('visibilitychange', onVisibility);
      if (state.sentinel && !state.sentinel.released) {
        void state.sentinel.release().catch(() => undefined);
      }
      state.sentinel = null;
    };
  }, [active]);
}

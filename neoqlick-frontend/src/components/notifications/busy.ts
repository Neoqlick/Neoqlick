'use client';

import { useEffect } from 'react';

/** The attribute of `<html>` that says a call or a Live is on: the bell stops asking meanwhile. */
export const BUSY_ATTRIBUTE = 'data-nq-realtime';

/** Whether a call or a Live is on in this page. */
export function realtimeBusy(root: Element = document.documentElement): boolean {
  return root.hasAttribute(BUSY_ATTRIBUTE);
}

/**
 * Marks the page as in a call or a Live while the component using it is mounted, so the bell's
 * polling (one request a minute) never competes with the media. Renders nothing.
 */
export function useRealtimeBusy(active = true): void {
  useEffect(() => {
    if (!active) return;
    const root = document.documentElement;
    // Two at once (a call and a Live) count: the attribute stays until the last one leaves.
    const count = Number(root.getAttribute(BUSY_ATTRIBUTE) ?? 0) + 1;
    root.setAttribute(BUSY_ATTRIBUTE, String(count));
    return () => {
      const left = Number(root.getAttribute(BUSY_ATTRIBUTE) ?? 1) - 1;
      if (left > 0) root.setAttribute(BUSY_ATTRIBUTE, String(left));
      else root.removeAttribute(BUSY_ATTRIBUTE);
    };
  }, [active]);
}

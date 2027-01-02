'use client';

import { useEffect, useRef } from 'react';
import { HIDDEN_CLOSE_MS, parseCallEvent, type CallEvent } from '@/lib/calls';

const NAMES = ['call.snapshot', 'call.ringing', 'call.state', 'call.accepted', 'call.ended'];

/** How long to wait before asking again after the server refused the stream (401, 403, 429, 502). */
export function retryDelay(failures: number): number {
  return Math.min(60_000, 2_000 * 2 ** Math.min(failures, 5));
}

/**
 * Opens the event stream of an app (the website's route, never the API). A stream the server
 * refuses is closed for good by the browser, so it is asked for again after a longer wait each
 * time; one that drops by itself (a deploy, a lost network, the ten minutes the route allows) is
 * opened again by the browser, and each new one starts with a snapshot. Returns what closes it.
 */
export function connectCallStream(endpoint: string, onEvent: (event: CallEvent) => void) {
  let source: EventSource | null = null;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let failures = 0;
  let closed = false;

  function open() {
    if (closed) return;
    const stream = new EventSource(endpoint);
    source = stream;
    for (const name of NAMES) {
      stream.addEventListener(name, (message) => {
        failures = 0;
        const event = parseCallEvent(name, (message as MessageEvent<string>).data);
        if (event) onEvent(event);
      });
    }
    stream.onerror = () => {
      // Closed: the server said no, and the browser will not ask again. Connecting: it does.
      if (stream.readyState !== EventSource.CLOSED || closed) return;
      source = null;
      failures += 1;
      retry = setTimeout(open, retryDelay(failures));
    };
  }

  open();
  return () => {
    closed = true;
    clearTimeout(retry);
    source?.close();
    source = null;
  };
}

/**
 * Listens to an app's call events while the page is seen: closed after a minute hidden (a phone in
 * a pocket does not hold a stream), opened again, with a new snapshot, when the page is seen. A page
 * that was hidden only a moment keeps the stream it has.
 */
export function useCallStream(
  endpoint: string,
  onEvent: (event: CallEvent) => void,
  enabled = true,
): void {
  const latest = useRef(onEvent);
  useEffect(() => {
    latest.current = onEvent;
  });
  useEffect(() => {
    if (!enabled || typeof EventSource === 'undefined') return undefined;
    let close: (() => void) | null = null;
    let hiddenTimer: ReturnType<typeof setTimeout> | undefined;
    const start = () => {
      close ??= connectCallStream(endpoint, (event) => latest.current(event));
    };
    const stop = () => {
      close?.();
      close = null;
    };
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        hiddenTimer = setTimeout(stop, HIDDEN_CLOSE_MS);
        return;
      }
      clearTimeout(hiddenTimer);
      // Still open: the stream kept up. Closed while hidden: a new one, with its snapshot.
      start();
    };
    if (document.visibilityState !== 'hidden') start();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      clearTimeout(hiddenTimer);
      stop();
    };
  }, [endpoint, enabled]);
}

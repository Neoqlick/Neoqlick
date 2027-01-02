'use client';

import { useEffect, useRef, useState } from 'react';
import { RING_SECONDS, ringMsLeft } from '@/lib/calls';

/**
 * The seconds a ring has left, counted from the moment it arrived on a clock that cannot be set
 * (`performance.now`), so a device clock that is off shows neither a ring already over nor one that
 * lasts an hour. `fresh` is a ring that was just made (its event, not a reading of an older one).
 * `onDone` runs once when the count reaches zero: the server is then asked what became of the call.
 */
export function useRingLeft(
  key: string | null,
  ringExpiresAt: string | null,
  fresh: boolean,
  onDone: () => void,
): number {
  const [counted, setCounted] = useState<{ key: string | null; seconds: number }>({
    key: null,
    seconds: RING_SECONDS,
  });
  const done = useRef(onDone);
  useEffect(() => {
    done.current = onDone;
  });
  useEffect(() => {
    if (!key || !ringExpiresAt) return undefined;
    const deadline = performance.now() + ringMsLeft(ringExpiresAt, Date.now(), fresh);
    const run = { over: false };
    const tick = () => {
      const ms = deadline - performance.now();
      setCounted({ key, seconds: Math.max(0, Math.ceil(ms / 1000)) });
      if (ms <= 0 && !run.over) {
        run.over = true;
        done.current();
      }
    };
    const first = setTimeout(tick, 0);
    const every = setInterval(tick, 500);
    return () => {
      clearTimeout(first);
      clearInterval(every);
    };
  }, [key, ringExpiresAt, fresh]);
  // A new ring starts whole, before its first tick.
  return counted.key === key ? counted.seconds : RING_SECONDS;
}

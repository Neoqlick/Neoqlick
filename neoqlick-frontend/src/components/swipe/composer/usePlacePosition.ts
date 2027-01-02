'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { roundPosition, type RoundedPosition } from '@/lib/position';
import { POSITION_TIMEOUT_MS, POSITION_WAIT_MS } from '@/lib/swipe-places';

/**
 * Where the person is, for the Location sticker, and nothing else: it is asked once, from the tap
 * on Location (`ask` is called by that click), and only in this component's memory. The position is
 * rounded to three decimals in the browser's callback, before it is stored anywhere, so the raw one
 * never reaches a variable, an action, a request or a log. Refusing, a timeout, an unsupported or
 * insecure page all end as `off`: the search works without it, and nothing asks again. The wait
 * for the answer starts before the person has read the permission prompt, so at the end of our
 * timer the sheet says `off` and the search goes on, but the browser is still listening: a position
 * that arrives later, while the sheet is open, is taken (the first use on a phone takes a while).
 */
export type PlacePosition =
  | { phase: 'idle' }
  | { phase: 'asking' }
  | { phase: 'ready'; position: RoundedPosition }
  | { phase: 'off' };

export function usePlacePosition() {
  const [state, setState] = useState<PlacePosition>({ phase: 'idle' });
  // Each ask is one generation: an answer of an older one (after a reset, a timeout or the end of
  // the sheet) is ignored.
  const generation = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const asked = useRef(false);

  const stopTimer = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  }, []);

  /** Forgets the position and any answer still on its way. */
  const reset = useCallback(() => {
    generation.current += 1;
    asked.current = false;
    stopTimer();
    setState({ phase: 'idle' });
  }, [stopTimer]);

  /** Asks the browser for the position. Call it from the tap on Location, once per opening. */
  const ask = useCallback(() => {
    // A second tap while the first is being answered, or after it, asks nothing more.
    if (asked.current) return;
    asked.current = true;
    generation.current += 1;
    const mine = generation.current;
    const supported =
      typeof navigator !== 'undefined' &&
      'geolocation' in navigator &&
      Boolean(navigator.geolocation) &&
      typeof window !== 'undefined' &&
      window.isSecureContext !== false;
    if (!supported) {
      setState({ phase: 'off' });
      return;
    }
    setState({ phase: 'asking' });
    const finish = (next: PlacePosition) => {
      if (generation.current !== mine) return;
      stopTimer();
      setState(next);
      // An answer after this one is a late one: it is ignored.
      generation.current += 1;
    };
    // Our timer only stops the "looking" line: the answer may still come, while this sheet is open.
    timer.current = setTimeout(() => {
      if (generation.current === mine) setState({ phase: 'off' });
    }, POSITION_TIMEOUT_MS + 500);
    navigator.geolocation.getCurrentPosition(
      (found) => {
        const rounded = roundPosition(found.coords.latitude, found.coords.longitude);
        finish(rounded ? { phase: 'ready', position: rounded } : { phase: 'off' });
      },
      () => finish({ phase: 'off' }),
      // The browser's own limit is long: it may count the time the prompt is read.
      { enableHighAccuracy: false, timeout: POSITION_WAIT_MS, maximumAge: 0 },
    );
  }, [stopTimer]);

  useEffect(
    () => () => {
      generation.current += 1;
      stopTimer();
    },
    [stopTimer],
  );

  return { state, ask, reset };
}

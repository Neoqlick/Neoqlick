import { useCallback, useEffect, useRef, useState } from 'react';
import type { LiveBroadcast } from '@/lib/live-media';

/** While "No sound" shows the page asks the track again this often, one question at a time. */
export const PRACTICE_SILENCE_CHECK_MS = 4_000;

type Options = {
  /** The broadcast of the page, once it has one. */
  cast: () => LiveBroadcast | null;
  /** The line is wanted: a practice, and not yet on air. */
  enabled: boolean;
  /** The person turned the microphone off on purpose: that is not "no sound". */
  micOff: boolean;
};

/**
 * What a practice can say about how it is going, from what LiveKit says about the host's own side:
 * "Weak connection" (the quality of the local participant is poor or lost) and "No sound" (the
 * microphone that was published carries complete silence). Nothing is measured by the page.
 *
 * LiveKit says the silence once, when the microphone is published, so the page keeps asking the
 * track while the line shows (it takes the line back when there is sound) and once more when the
 * microphone is opened again. A microphone that goes silent in the middle of a practice is not
 * noticed: LiveKit does not say it.
 */
export function usePracticeSignals({ cast, enabled, micOff }: Options) {
  const [poor, setPoor] = useState(false);
  const [silent, setSilent] = useState(false);
  const asking = useRef(false);
  const castRef = useRef(cast);
  useEffect(() => {
    castRef.current = cast;
  });

  /** One question at a time: an answer that comes late never overtakes a newer one. */
  const check = useCallback(async () => {
    if (asking.current) return;
    asking.current = true;
    try {
      const answer = await castRef.current()?.checkSilence?.();
      if (answer === true) setSilent(true);
      else if (answer === false) setSilent(false);
    } finally {
      asking.current = false;
    }
  }, []);

  const visible = enabled && !micOff;
  // While the line shows: ask again every few seconds.
  useEffect(() => {
    if (!visible || !silent) return undefined;
    const timer = setInterval(() => void check(), PRACTICE_SILENCE_CHECK_MS);
    return () => clearInterval(timer);
  }, [visible, silent, check]);

  // The microphone is opened again: ask once, as nothing else will say whether it has sound.
  const wasOff = useRef(micOff);
  useEffect(() => {
    const opened = wasOff.current && !micOff;
    wasOff.current = micOff;
    if (opened && enabled) void check();
  }, [micOff, enabled, check]);

  return {
    /** The words of LiveKit's events, for the broadcast. */
    onQuality: setPoor,
    onSilence: useCallback(() => setSilent(true), []),
    /** The line to show instead of "Nobody can see you", if any. */
    problem: !enabled
      ? null
      : poor
        ? ('weak' as const)
        : visible && silent
          ? ('noSound' as const)
          : null,
  };
}

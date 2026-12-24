import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { isNotNow, LIVE_NOT_NOW_MS, NO_STAGE, reduceStage, type Stage } from '@/lib/live-stage';

type Sender = { send: (message: Record<string, unknown>) => boolean };

/**
 * The stage of a Live as a page keeps it: who is on camera, who asked, who was invited and where
 * this page stands. Every `ready` brings all of it back, so a reconnection restores it; an API that
 * does not speak protocol 3 leaves it empty and the page as it always was. Nothing is decided here:
 * each button sends its message and the server's answer changes what the page shows.
 */
export function useLiveStage(connection: RefObject<Sender | null>) {
  const [stage, setStage] = useState<Stage>(NO_STAGE);
  const stageRef = useRef<Stage>(NO_STAGE);
  /** "Not now" is on screen for a moment after a decline, an offer that ran out or a refusal. */
  const [notNow, setNotNow] = useState(false);

  const notNowTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(notNowTimer.current), []);

  /** What a message of the socket does to the stage; returns the stage after it. */
  const handle = useCallback((message: Record<string, unknown>): Stage => {
    const next = reduceStage(stageRef.current, message);
    if (next !== stageRef.current) {
      stageRef.current = next;
      setStage(next);
      // "Not now" shows for a moment after an answer, and goes with any other state.
      if (message.type === 'guest-you' || message.type === 'ready') {
        clearTimeout(notNowTimer.current);
        setNotNow(isNotNow(next));
        if (isNotNow(next)) {
          notNowTimer.current = setTimeout(() => setNotNow(false), LIVE_NOT_NOW_MS);
        }
      }
    }
    return next;
  }, []);

  const send = useCallback(
    (message: Record<string, unknown>) => connection.current?.send(message) ?? false,
    [connection],
  );

  return {
    stage,
    stageRef,
    notNow,
    handle,
    /** A viewer's. "Join" in an invitation is the same message as asking. */
    ask: () => send({ type: 'guest-ask' }),
    /** Takes the request back, or says "Not now" to an invitation. */
    unask: () => send({ type: 'guest-unask' }),
    /** "Go live": the preview is ready. */
    go: () => send({ type: 'guest-go' }),
    /** "Back to watching", or "Cancel" in the preview. */
    back: () => send({ type: 'guest-back' }),
    /** The host's. */
    inviteViewer: (viewerId: string) => send({ type: 'guest-invite', viewerId }),
    inviteComment: (commentId: string) => send({ type: 'guest-invite', commentId }),
    accept: (viewerId: string) => send({ type: 'guest-accept', viewerId }),
    decline: (viewerId: string) => send({ type: 'guest-decline', viewerId }),
    off: (turnId: string) => send({ type: 'guest-off', id: turnId }),
  };
}

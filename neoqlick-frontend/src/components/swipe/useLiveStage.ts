import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { isNotNow, LIVE_NOT_NOW_MS, NO_STAGE, reduceStage, type Stage } from '@/lib/live-stage';

type Sender = { send: (message: Record<string, unknown>) => boolean };

/**
 * The stage of a Live as a page keeps it: who is on camera, who asked, who was invited and where
 * this page stands. Every `ready` brings all of it back, so a reconnection restores it; an API that
 * does not speak protocol 3 leaves it empty and the page as it always was.
 *
 * The server decides who goes on camera, but the person decides to leave, and that never waits for
 * an answer: `leave` puts this page back to `viewer` at once (the camera, the sheet and the stage
 * flag of the next ticket all follow from it) and tells the server as well as the chat allows. An
 * offer or a turn that the server still reports for a person who left is answered with another
 * `guest-back`, until a new request or invitation makes a new offer.
 */
export function useLiveStage(connection: RefObject<Sender | null>) {
  const [stage, setStage] = useState<Stage>(NO_STAGE);
  const stageRef = useRef<Stage>(NO_STAGE);
  /** "Not now" is on screen for a moment after a decline, an offer that ran out or a refusal. */
  const [notNow, setNotNow] = useState(false);
  /**
   * "I want to be on camera": set by "Go live", cleared by every way out. The page sends its camera
   * and microphone, and asks for its tickets as a guest, only while it is set.
   */
  const wantRef = useRef(false);
  /** The person left (back, cancel, removed from the room) and the server may not know yet. */
  const leftRef = useRef(false);

  const notNowTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(notNowTimer.current), []);

  const send = useCallback(
    (message: Record<string, unknown>) => connection.current?.send(message) ?? false,
    [connection],
  );

  const apply = useCallback((next: Stage) => {
    stageRef.current = next;
    setStage(next);
  }, []);

  /** What a message of the socket does to the stage; returns the stage after it. */
  const handle = useCallback(
    (message: Record<string, unknown>): Stage => {
      let next = reduceStage(stageRef.current, message);
      const answer = message.type === 'guest-you' || message.type === 'ready';
      if (answer && next.v3) {
        if (next.you === 'viewer' || next.you === 'asking' || next.you === 'invited') {
          // The server agrees, or a new request or invitation began: what was left is settled.
          leftRef.current = false;
        } else if (leftRef.current || (next.you === 'guest' && !wantRef.current)) {
          // The person left and the server has not caught up, or never pressed "Go live" in this
          // page: its offer or turn is not wanted (a turn that this page asked for is kept).
          next = { ...next, you: 'viewer', why: null };
          send({ type: 'guest-back' });
        }
        if (next.you !== 'guest' && next.you !== 'offered') wantRef.current = false;
      }
      if (next !== stageRef.current) {
        apply(next);
        // "Not now" shows for a moment after an answer, and goes with any other state.
        if (answer) {
          clearTimeout(notNowTimer.current);
          setNotNow(isNotNow(next));
          if (isNotNow(next)) {
            notNowTimer.current = setTimeout(() => setNotNow(false), LIVE_NOT_NOW_MS);
          }
        }
      }
      return next;
    },
    [apply, send],
  );

  /** This page goes back to watching, whatever the server has heard or will say. */
  const leave = useCallback(() => {
    wantRef.current = false;
    leftRef.current = true;
    if (stageRef.current.v3 && stageRef.current.you !== 'viewer') {
      apply({ ...stageRef.current, you: 'viewer', why: null });
    }
    return send({ type: 'guest-back' });
  }, [apply, send]);

  return {
    stage,
    stageRef,
    notNow,
    wantRef,
    handle,
    leave,
    /** A viewer's. "Join" in an invitation is the same message as asking. */
    ask: () => {
      leftRef.current = false;
      return send({ type: 'guest-ask' });
    },
    /** Takes the request back, or says "Not now" to an invitation: this page is a viewer again. */
    unask: () => {
      const sent = send({ type: 'guest-unask' });
      const now = stageRef.current;
      if (now.v3 && (now.you === 'asking' || now.you === 'invited')) {
        apply({ ...now, you: 'viewer', why: null });
      }
      return sent;
    },
    /** "Go live": the preview is ready. Only a message that went out is a wish to be on camera. */
    go: () => {
      const sent = send({ type: 'guest-go' });
      if (sent) wantRef.current = true;
      return sent;
    },
    /** The host's. */
    inviteViewer: (viewerId: string) => send({ type: 'guest-invite', viewerId }),
    inviteComment: (commentId: string) => send({ type: 'guest-invite', commentId }),
    accept: (viewerId: string) => send({ type: 'guest-accept', viewerId }),
    decline: (viewerId: string) => send({ type: 'guest-decline', viewerId }),
    off: (turnId: string) => send({ type: 'guest-off', id: turnId }),
  };
}

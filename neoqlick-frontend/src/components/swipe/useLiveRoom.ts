import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import {
  addHearts,
  addLine,
  createHeartBatcher,
  heartLane,
  heartsDrawn,
  parseComment,
  parseJoined,
  type Heart,
  type PinnedComment,
  type RoomLine,
} from '@/lib/live-room';
import {
  LIVE_HEART_RISE_MS,
  LIVE_HEART_STEP_MS,
  LIVE_OLD_HEART_GAP_MS,
  LIVE_PROTOCOL,
} from '@/lib/swipe-live';

/** How long the heart button shows that it was pressed, for a person who has no hearts rising. */
const PULSE_MS = 250;

type Sender = { send: (message: Record<string, unknown>) => boolean };

/**
 * The room of a Live as a page draws it, the same for the host and for a viewer: the lines (comments
 * and "joined"), the pinned comment, whether comments are on, and the hearts rising. Every `ready`
 * brings the pin and the switch back, so a reconnection restores them; an API that does not say
 * `v: 2` gets the old messages and none of the new controls.
 */
export function useLiveRoom(connection: RefObject<Sender | null>, canSend: boolean) {
  /** The API speaks protocol 2: the page shows the new controls only then. */
  const [v2, setV2] = useState(false);
  const [lines, setLines] = useState<RoomLine[]>([]);
  const [pinned, setPinned] = useState<PinnedComment | null>(null);
  const [commentsOn, setCommentsOn] = useState(true);
  const [hearts, setHearts] = useState<Heart[]>([]);
  const [pulsing, setPulsing] = useState(false);

  const v2Ref = useRef(false);
  const canSendRef = useRef(canSend);
  const sequence = useRef(0);
  const lastOldHeart = useRef(0);
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());
  const pulseTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => {
    canSendRef.current = canSend;
  }, [canSend]);

  const send = useCallback(
    (message: Record<string, unknown>) => connection.current?.send(message) ?? false,
    [connection],
  );
  const [batcher] = useState(() => createHeartBatcher((n) => send({ type: 'hearts', n })));

  useEffect(() => {
    const pending = timers.current;
    return () => {
      batcher.stop();
      clearTimeout(pulseTimer.current);
      for (const timer of pending) clearTimeout(timer);
      pending.clear();
    };
  }, [batcher]);

  const draw = useCallback((count: number) => {
    if (count < 1) return;
    const fresh: Heart[] = Array.from({ length: count }, (_, index) => {
      const id = ++sequence.current;
      return { id, x: heartLane(id), wait: index * LIVE_HEART_STEP_MS };
    });
    setHearts((prev) => addHearts(prev, fresh));
    const gone = new Set(fresh.map((heart) => heart.id));
    const timer = setTimeout(
      () => {
        timers.current.delete(timer);
        setHearts((prev) => prev.filter((heart) => !gone.has(heart.id)));
      },
      LIVE_HEART_RISE_MS + (count - 1) * LIVE_HEART_STEP_MS,
    );
    timers.current.add(timer);
  }, []);

  function pulse() {
    setPulsing(true);
    clearTimeout(pulseTimer.current);
    pulseTimer.current = setTimeout(() => setPulsing(false), PULSE_MS);
  }

  /** What the room says. Returns nothing: the page keeps for itself whatever is not the room's. */
  const handle = useCallback(
    (message: Record<string, unknown>) => {
      switch (message.type) {
        case 'ready': {
          const two = message.v === LIVE_PROTOCOL;
          v2Ref.current = two;
          setV2(two);
          setPinned(two ? parseComment(message.pinned, () => `pin-${++sequence.current}`) : null);
          setCommentsOn(two ? message.commentsOn !== false : true);
          break;
        }
        case 'comment': {
          const line = parseComment(message, () => `c-${++sequence.current}`);
          if (line) setLines((prev) => addLine(prev, line));
          break;
        }
        case 'joined': {
          const line = parseJoined(message, `j-${++sequence.current}`);
          if (line) setLines((prev) => addLine(prev, line));
          break;
        }
        case 'hearts':
          draw(heartsDrawn(message.n));
          break;
        // An API that does not know hearts: each reaction it relays is one heart.
        case 'react':
          draw(1);
          break;
        case 'pinned':
          setPinned(parseComment(message.comment, () => `pin-${++sequence.current}`));
          break;
        case 'comments':
          if (typeof message.on === 'boolean') setCommentsOn(message.on);
          break;
        case 'error':
          if (message.code === 'COMMENTS_OFF') setCommentsOn(false);
          break;
        default:
          break;
      }
    },
    [draw],
  );

  /** A tap on the picture or on the heart button. */
  function tapHeart() {
    if (!canSendRef.current) return;
    pulse();
    if (v2Ref.current) {
      // Seen at once, and counted into the next message: the room never sends a person their own.
      draw(1);
      batcher.tap();
      return;
    }
    // The old way: one reaction at a time, and the API sends it back to everybody, this person too.
    const now = Date.now();
    if (now - lastOldHeart.current < LIVE_OLD_HEART_GAP_MS) return;
    if (send({ type: 'react', kind: 'HEART' })) lastOldHeart.current = now;
  }

  function pin(commentId: string) {
    send({ type: 'pin', commentId });
  }

  function unpin() {
    send({ type: 'unpin' });
  }

  function toggleComments() {
    const on = !commentsOn;
    if (send({ type: 'comments', on })) setCommentsOn(on);
  }

  return {
    v2,
    lines,
    pinned,
    commentsOn,
    hearts,
    pulsing,
    handle,
    tapHeart,
    pin,
    unpin,
    toggleComments,
  };
}

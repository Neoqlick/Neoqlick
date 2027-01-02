import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import {
  addHearts,
  addLine,
  createHeartBatcher,
  heartLane,
  heartsDrawn,
  NO_QUESTIONS,
  parseComment,
  parseJoined,
  parseQuestions,
  parseShown,
  type Heart,
  type NoteLine,
  type OpenQuestions,
  type PinnedComment,
  type RoomLine,
  type ShownQuestion,
} from '@/lib/live-room';
import { LIVE_HEART_RISE_MS, LIVE_HEART_STEP_MS, LIVE_OLD_HEART_GAP_MS } from '@/lib/swipe-live';

/** How long the heart button shows that it was pressed, for a person who has no hearts rising. */
const PULSE_MS = 250;

type Sender = { send: (message: Record<string, unknown>) => boolean };

/**
 * The room of a Live as a page draws it, the same for the host and for a viewer: the lines (comments
 * and "joined"), the pinned comment, whether comments are on, and the hearts rising. Every `ready`
 * brings the pin and the switch back, so a reconnection restores them; an API that does not say
 * `v: 2` gets the old messages and none of the new controls. With `v: 4` it also keeps the
 * questions (the one on screen, whether the host takes them, the host's list) and whether this
 * person is a moderator. With `v: 5` it keeps whether the Live is recorded (`record`: the host
 * asked for it; `recording`: the recorder runs), and a viewer's page (`tellRecorded`) puts the line
 * that says so first in the comments, once, and again if the recording starts later.
 */
export function useLiveRoom(
  connection: RefObject<Sender | null>,
  canSend: boolean,
  tellRecorded = false,
) {
  /** The API speaks protocol 2: the page shows the new controls only then. */
  const [v2, setV2] = useState(false);
  const [lines, setLines] = useState<RoomLine[]>([]);
  const [pinned, setPinned] = useState<PinnedComment | null>(null);
  const [commentsOn, setCommentsOn] = useState(true);
  /** What the switch was before it was pressed, until the API answers it. */
  const switching = useRef<boolean | null>(null);
  const [hearts, setHearts] = useState<Heart[]>([]);
  /** The API speaks protocol 4: questions and moderators show only then. */
  const [v4, setV4] = useState(false);
  /** The host's page takes questions (it speaks protocol 4 too). */
  const [asking, setAsking] = useState(false);
  const [shown, setShown] = useState<ShownQuestion | null>(null);
  const [questions, setQuestions] = useState<OpenQuestions>(NO_QUESTIONS);
  const [moderator, setModerator] = useState(false);
  const moderatorRef = useRef(false);
  const [pulsing, setPulsing] = useState(false);
  /** The API speaks protocol 5: the recording is shown only then. */
  const [v5, setV5] = useState(false);
  /** The host asked for this Live to be recorded. */
  const [record, setRecord] = useState(false);
  /** The recorder is running now. */
  const [recording, setRecording] = useState(false);
  /** The recorder ran at some time in this Live: what it recorded is in the archive. */
  const [recordedOnce, setRecordedOnce] = useState(false);
  const recordingRef = useRef(false);
  const tellRecordedRef = useRef(tellRecorded);

  const v2Ref = useRef(false);
  const v4Ref = useRef(false);
  const v5Ref = useRef(false);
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

  /** A quiet line of the person's own in the comments. */
  const note = useCallback((kind: NoteLine['note']) => {
    setLines((prev) => addLine(prev, { id: `n-${++sequence.current}`, note: kind }));
  }, []);

  /** `recording` changed: a line says so when it turns on, but not again for the same recording. */
  const settleRecording = useCallback(
    (on: boolean) => {
      const was = recordingRef.current;
      recordingRef.current = on;
      setRecording(on);
      if (on) setRecordedOnce(true);
      if (on && !was && tellRecordedRef.current) note('recorded');
    },
    [note],
  );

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
          const two = typeof message.v === 'number' && message.v >= 2;
          v2Ref.current = two;
          setV2(two);
          setPinned(two ? parseComment(message.pinned, () => `pin-${++sequence.current}`) : null);
          switching.current = null;
          setCommentsOn(two ? message.commentsOn !== false : true);
          // Everything of protocol 4 comes back with each `ready`; an older API leaves it all off.
          const four = typeof message.v === 'number' && message.v >= 4;
          v4Ref.current = four;
          setV4(four);
          setAsking(four && message.asking === true);
          setShown(four ? parseShown(message.shown) : null);
          setQuestions(four ? parseQuestions(message.questions) : NO_QUESTIONS);
          moderatorRef.current = four && message.moderator === true;
          setModerator(moderatorRef.current);
          // Protocol 5: whether it is recorded comes back with each `ready` too.
          const five = typeof message.v === 'number' && message.v >= 5;
          v5Ref.current = five;
          setV5(five);
          setRecord(five && message.record === true);
          settleRecording(five && message.recording === true);
          break;
        }
        case 'recording':
          if (v5Ref.current && typeof message.on === 'boolean') settleRecording(message.on);
          break;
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
          switching.current = null;
          break;
        case 'error':
          if (message.code === 'COMMENTS_OFF') setCommentsOn(false);
          // The API refused the switch: it goes back to how it was.
          if (
            (message.code === 'UNAVAILABLE' || message.code === 'FORBIDDEN') &&
            switching.current !== null
          ) {
            setCommentsOn(switching.current);
          }
          switching.current = null;
          break;
        // Protocol 4: only an API that said `v: 4` is listened to for these.
        case 'asking':
          if (v4Ref.current && typeof message.on === 'boolean') setAsking(message.on);
          break;
        case 'question-shown':
          if (v4Ref.current) setShown(parseShown(message.question));
          break;
        case 'questions':
          if (v4Ref.current) setQuestions(parseQuestions(message));
          break;
        case 'moderator-you': {
          if (!v4Ref.current || typeof message.on !== 'boolean') break;
          const on = message.on;
          // A line only for a change: "You are now a moderator" is not said twice.
          if (moderatorRef.current !== on) note(on ? 'moderatorOn' : 'moderatorOff');
          moderatorRef.current = on;
          // The API does not answer a switch pressed as the role went: nothing changed.
          if (!on && switching.current !== null) {
            setCommentsOn(switching.current);
            switching.current = null;
          }
          setModerator(on);
          break;
        }
        default:
          break;
      }
    },
    [draw, note, settleRecording],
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

  function ask(text: string) {
    return send({ type: 'question', text });
  }

  function showQuestion(id: string) {
    return send({ type: 'question-show', id });
  }

  function doneQuestion(id: string) {
    return send({ type: 'question-done', id });
  }

  function nameModerator(viewerId: string, on: boolean) {
    return send({ type: 'moderator', viewerId, on });
  }

  function removeViewer(viewerId: string) {
    return send({ type: 'kick', viewerId });
  }

  function removeCommentAuthor(commentId: string) {
    return send({ type: 'kick', commentId });
  }

  function toggleComments() {
    const on = !commentsOn;
    if (send({ type: 'comments', on })) {
      // Pressed twice before an answer: what it was is still what the room had.
      switching.current ??= commentsOn;
      setCommentsOn(on);
    }
  }

  return {
    v2,
    lines,
    pinned,
    commentsOn,
    hearts,
    pulsing,
    v4,
    asking,
    shown,
    questions,
    moderator,
    v5,
    record,
    recording,
    recordedOnce,
    note,
    ask,
    showQuestion,
    doneQuestion,
    nameModerator,
    removeViewer,
    removeCommentAuthor,
    handle,
    tapHeart,
    pin,
    unpin,
    toggleComments,
  };
}

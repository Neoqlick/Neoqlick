import { useCallback, useEffect, useRef, useState } from 'react';
import { LIVE_COMMENT_MAX, LIVE_QUESTION_SETTLE_MS } from '@/lib/swipe-live';

/** The answers of the API that a question can get: the draft stays after each of them. */
export const QUESTION_REFUSALS = ['COMMENTS_OFF', 'RATE_LIMIT', 'CONTACT_BLOCKED', 'UNAVAILABLE'];
/** An error this soon after a question that was said to be sent is still that question's. */
const LATE_MS = 5_000;

type Options = {
  /** Sends the question; false when the chat is not there. */
  ask: (text: string) => boolean;
  /** The question was not refused in time: the page says "Question sent". */
  onSent: () => void;
};

/**
 * What a person asking a question can honestly be told. The API sends no confirmation, only an
 * error when it refuses, and sends it as soon as it has read the question. So the draft stays in
 * the field while the question waits that long (`sending`): an error in that time gives the draft
 * back with the reason; silence is "Question sent", and the field is emptied then. The same
 * silence is what a question with a hidden word gets, so the author never sees a difference. An
 * error that comes a moment later still gives the draft back, if the field is empty.
 */
export function useLiveQuestion({ ask, onSent }: Options) {
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  /** The code of the refusal of the last question, for the sheet to say. */
  const [refused, setRefused] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const waiting = useRef<string | null>(null);
  const sentAt = useRef<{ text: string; at: number } | null>(null);
  /** What the page sent last: an error belongs to that. */
  const last = useRef<'question' | 'other' | null>(null);
  const onSentRef = useRef(onSent);
  useEffect(() => {
    onSentRef.current = onSent;
  });
  useEffect(() => () => clearTimeout(timer.current), []);

  const send = useCallback(() => {
    const text = draft.trim().slice(0, LIVE_COMMENT_MAX);
    if (!text || waiting.current !== null) return;
    setRefused(null);
    if (!ask(text)) {
      setRefused('UNREACHABLE');
      return;
    }
    last.current = 'question';
    waiting.current = text;
    setSending(true);
    timer.current = setTimeout(() => {
      waiting.current = null;
      sentAt.current = { text, at: Date.now() };
      setSending(false);
      setDraft('');
      onSentRef.current();
    }, LIVE_QUESTION_SETTLE_MS);
  }, [ask, draft]);

  /** Any other message that can be answered with an error went out: an error after it is its. */
  const otherSent = useCallback(() => {
    last.current = 'other';
  }, []);

  /**
   * The chat dropped, or a new `ready` came, while the question waited: the room that was asked is
   * gone, so nothing is said to be sent. The draft stays, and the sheet says the question did not go.
   */
  const cancel = useCallback(() => {
    if (waiting.current === null) return;
    clearTimeout(timer.current);
    waiting.current = null;
    last.current = null;
    setSending(false);
    setRefused('UNREACHABLE');
  }, []);

  /**
   * An error of the room. Returns whether it was this person's question's, and whether it came
   * after the line "Question sent" (then the page says it where the room's errors go).
   */
  const handleError = useCallback((code: unknown): { question: boolean; late: boolean } => {
    if (typeof code !== 'string' || !QUESTION_REFUSALS.includes(code)) {
      return { question: false, late: false };
    }
    if (last.current !== 'question') return { question: false, late: false };
    if (waiting.current !== null) {
      clearTimeout(timer.current);
      waiting.current = null;
      setSending(false);
      setRefused(code);
      return { question: true, late: false };
    }
    const done = sentAt.current;
    if (done && Date.now() - done.at < LATE_MS) {
      sentAt.current = null;
      // The draft comes back unless the person has begun another.
      setDraft((now) => (now === '' ? done.text : now));
      setRefused(code);
      return { question: true, late: true };
    }
    return { question: false, late: false };
  }, []);

  return {
    draft,
    setDraft,
    sending,
    refused,
    clearRefusal: () => setRefused(null),
    send,
    otherSent,
    cancel,
    handleError,
  };
}

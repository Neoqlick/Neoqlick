'use client';

import { useTranslations } from 'next-intl';
import {
  useCallback,
  useEffect,
  useId,
  useReducer,
  useRef,
  useState,
  type FocusEvent,
  type KeyboardEvent,
} from 'react';
import { answerStickerAction, withdrawAnswerAction } from '@/app/[locale]/swipe/flash/[id]/actions';
import {
  ANSWER_MAX,
  cleanAnswerText,
  holdsViewer,
  initialStickerState,
  reduceSticker,
  type AnswerFailure,
  type StickerAnswer,
  type StickerResults,
  type StickerState,
  type ViewSticker,
} from '@/lib/flash-stickers';
import { placementStyle } from './stickers/placement';
import styles from './stickers/Sticker.module.css';

/** The counter of an answer shows only when this few characters are left. */
const COUNTER_AT = 40;

type Asking = Exclude<ViewSticker, { type: 'MENTION' }>;

type LayerProps = {
  flashId: string;
  stickers: readonly ViewSticker[];
  /** The author's name, for the notice and the mention. */
  authorName: string;
  /** The chat with the author, for the mentioned person. */
  chatHref: (matchId: string) => string;
  /** True while any sticker holds the viewer (the timer waits, nothing advances). */
  onHold: (held: boolean) => void;
  /** The API said 404: the Flash ended, was hidden, or someone blocked the other. */
  onGone: () => void;
  /** What the live region says. */
  announce: (text: string) => void;
};

/**
 * The interactive stickers over the picture of a Flash, as the API sent them to this viewer. The
 * viewer is told once, before the first tap, that the author sees who answered. A press on a
 * sticker belongs to the sticker (the viewer's gestures skip `data-sticker`).
 */
export function FlashStickers({
  flashId,
  stickers,
  authorName,
  chatHref,
  onHold,
  onGone,
  announce,
}: LayerProps) {
  const t = useTranslations('Swipe.flash.stickers');
  const noticeId = useId();
  const asking = stickers.filter((sticker): sticker is Asking => sticker.type !== 'MENTION');
  const [answered, setAnswered] = useState<ReadonlySet<string>>(
    () => new Set(asking.filter((sticker) => sticker.myAnswer).map((sticker) => sticker.id)),
  );
  const [holding, setHolding] = useState<ReadonlySet<string>>(new Set());
  const held = holding.size > 0;
  const heldRef = useRef(onHold);
  useEffect(() => {
    heldRef.current = onHold;
  });
  useEffect(() => {
    heldRef.current(held);
  }, [held]);
  // The layer going away (another Flash, the picture leaving) lets go of the timer.
  useEffect(() => () => heldRef.current(false), []);

  const onAnswered = useCallback(
    (id: string) => setAnswered((now) => (now.has(id) ? now : new Set(now).add(id))),
    [],
  );
  const onHolding = useCallback(
    (id: string, on: boolean) =>
      setHolding((now) => {
        if (now.has(id) === on) return now;
        const next = new Set(now);
        if (on) next.add(id);
        else next.delete(id);
        return next;
      }),
    [],
  );

  if (stickers.length === 0) return null;
  // Said once, next to the stickers, until the first answer is given.
  const showNotice = asking.length > 0 && answered.size === 0;
  return (
    <div className={styles.layer}>
      {showNotice ? (
        <p id={noticeId} className={styles.notice}>
          {t('notice', { name: authorName })}
        </p>
      ) : null}
      {stickers.map((sticker) => (
        <div key={sticker.id} className={styles.item} style={placementStyle(sticker)}>
          {sticker.type === 'MENTION' ? (
            <a
              className={styles.mention}
              href={chatHref(sticker.matchId)}
              aria-label={t('mentionedLabel', { name: `@${authorName}` })}
            >
              {t('mentioned', { name: `@${authorName}` })}
            </a>
          ) : (
            <AskingSticker
              flashId={flashId}
              sticker={sticker}
              noticeId={showNotice ? noticeId : undefined}
              onAnswered={onAnswered}
              onHolding={onHolding}
              onGone={onGone}
              announce={announce}
            />
          )}
        </div>
      ))}
    </div>
  );
}

type StickerProps = {
  flashId: string;
  sticker: Asking;
  noticeId: string | undefined;
  onAnswered: (id: string) => void;
  onHolding: (id: string, on: boolean) => void;
  onGone: () => void;
  announce: (text: string) => void;
};

/** A poll, a question or a slider: one group named by its prompt, with the controls it needs. */
function AskingSticker({
  flashId,
  sticker,
  noticeId,
  onAnswered,
  onHolding,
  onGone,
  announce,
}: StickerProps) {
  const t = useTranslations('Swipe.flash.stickers');
  const promptId = useId();
  const group = useRef<HTMLDivElement>(null);
  const [state, dispatch] = useReducer(reduceSticker, sticker, initialStickerState);
  const [touch, setTouch] = useState({ pointerDown: false, focusInside: false });
  const stateRef = useRef<StickerState>(state);
  // Focus goes back into the sticker after a result or Cancel, only if it was in it.
  const refocus = useRef(false);
  useEffect(() => {
    stateRef.current = state;
  });

  const engaged = holdsViewer(state, touch);
  useEffect(() => {
    onHolding(sticker.id, engaged);
    return () => onHolding(sticker.id, false);
  }, [engaged, onHolding, sticker.id]);

  // A press that began on the sticker ends wherever it is lifted.
  function pressed() {
    setTouch((now) => ({ ...now, pointerDown: true }));
    const release = () => {
      setTouch((now) => ({ ...now, pointerDown: false }));
      window.removeEventListener('pointerup', release);
      window.removeEventListener('pointercancel', release);
    };
    window.addEventListener('pointerup', release);
    window.addEventListener('pointercancel', release);
  }

  function focused(event: FocusEvent<HTMLDivElement>) {
    // Only a keyboard's focus holds the Flash: a tap's leaves it to the press and the answer.
    let keyboard = true;
    try {
      keyboard = (event.target as HTMLElement).matches(':focus-visible');
    } catch {
      keyboard = true;
    }
    if (keyboard) setTouch((now) => ({ ...now, focusInside: true }));
  }
  function blurred(event: FocusEvent<HTMLDivElement>) {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
      setTouch((now) => ({ ...now, focusInside: false }));
    }
  }

  // After a result, or Cancel, a keyboard person is put back on the sticker.
  const phase = state.phase;
  useEffect(() => {
    if (!refocus.current) return;
    refocus.current = false;
    const target =
      group.current?.querySelector<HTMLElement>('[data-first]:not(:disabled)') ?? group.current;
    target?.focus({ preventScroll: true });
  }, [phase]);

  // A question's box takes the focus as it opens (inside the tap that opened it).
  const boxOpen =
    sticker.type === 'QUESTION' && (state.phase === 'drafting' || state.phase === 'sending');
  useEffect(() => {
    if (boxOpen)
      group.current?.querySelector<HTMLElement>('textarea')?.focus({ preventScroll: true });
  }, [boxOpen]);

  const sending = state.phase === 'sending';
  const answered = state.phase === 'answered';
  const error = state.phase === 'idle' || state.phase === 'drafting' ? state.error : null;
  const text = state.phase === 'drafting' || state.phase === 'sending' ? state.text : '';
  const value = state.phase === 'drafting' || state.phase === 'sending' ? state.value : 50;

  /** What the live region says about an answer that was taken: what the API gave, nothing more. */
  function spoken(results: StickerResults, mine: StickerAnswer): string {
    if (results && 'average' in results) return t('average', { average: results.average });
    if (results && 'percent' in results && sticker.type === 'POLL') {
      return sticker.options
        .map((option, index) => t('optionShare', { option, percent: results.percent[index] ?? 0 }))
        .join(', ');
    }
    return mine && 'text' in mine ? t('answerSent') : t('thanks');
  }

  async function send(input: { choice: number } | { text: string }, draftText: string, at: number) {
    refocus.current = group.current?.contains(document.activeElement) ?? false;
    dispatch({ t: 'send', text: draftText, value: at });
    const result = await answerStickerAction(flashId, sticker.id, input);
    if (result.ok) {
      dispatch({ t: 'sent', answer: result.myAnswer, results: result.results });
      onAnswered(sticker.id);
      announce(spoken(result.results, result.myAnswer));
      return;
    }
    if (result.why === 'gone') return onGone();
    dispatch({
      t: 'failed',
      why: result.why,
      text: draftText,
      value: at,
      draft: sticker.type !== 'POLL',
    });
    if (result.why === 'answered') {
      onAnswered(sticker.id);
      announce(t('already'));
    }
  }

  function cancel() {
    refocus.current = true;
    dispatch({ t: 'cancel' });
  }

  async function withdraw() {
    refocus.current = true;
    if (await withdrawAnswerAction(flashId, sticker.id)) {
      dispatch({ t: 'withdrawn' });
      announce(t('withdrawn'));
    } else {
      announce(t('errors.failed'));
    }
  }

  const errorText = (why: AnswerFailure | null) =>
    why === null || why === 'answered'
      ? null
      : t(
          why === 'tooMany'
            ? 'errors.tooMany'
            : why === 'contact'
              ? 'errors.contact'
              : 'errors.failed',
        );

  const note =
    state.phase === 'answered' && state.note === 'already'
      ? t('already')
      : state.phase === 'answered' && state.note === 'withdrawn'
        ? t('withdrawn')
        : null;

  // The handlers only watch what happens in the controls inside (a press, the focus): the group
  // itself is not a control, it is named by its prompt.
  return (
    <>
      {/* oxlint-disable jsx-a11y/no-noninteractive-element-interactions, jsx-a11y/prefer-tag-over-role */}
      <div
        ref={group}
        role="group"
        tabIndex={-1}
        data-sticker={sticker.type}
        aria-labelledby={promptId}
        aria-describedby={answered ? undefined : noticeId}
        className={styles.card}
        onPointerDown={pressed}
        onFocus={focused}
        onBlur={blurred}
      >
        {/* oxlint-enable jsx-a11y/no-noninteractive-element-interactions, jsx-a11y/prefer-tag-over-role */}
        <p id={promptId} className={styles.prompt}>
          {sticker.prompt}
        </p>

        {sticker.type === 'POLL' ? (
          <div className={styles.options}>
            {sticker.options.map((option, index) => {
              const chosen =
                state.phase === 'answered' && state.answer && 'choice' in state.answer
                  ? state.answer.choice === index
                  : false;
              const results = state.phase === 'answered' ? state.results : null;
              const percent = results && 'percent' in results ? results.percent[index] : null;
              return (
                <button
                  key={index}
                  type="button"
                  className={styles.option}
                  data-first={index === 0 ? '' : undefined}
                  data-chosen={chosen ? 'true' : undefined}
                  aria-pressed={answered ? chosen : undefined}
                  disabled={answered || sending}
                  onClick={() => void send({ choice: index }, '', 50)}
                >
                  {percent !== null ? (
                    <span className={styles.share} style={{ width: `${percent}%` }} />
                  ) : null}
                  <span className={styles.optionText}>
                    <span>{option}</span>
                    {percent !== null ? (
                      <span className={styles.percent}>{t('percent', { percent })}</span>
                    ) : null}
                  </span>
                </button>
              );
            })}
          </div>
        ) : null}

        {sticker.type === 'QUESTION' ? (
          state.phase === 'drafting' || state.phase === 'sending' ? (
            <>
              <textarea
                className={styles.answerBox}
                value={text}
                rows={3}
                data-first=""
                disabled={sending}
                aria-label={t('boxLabel', { prompt: sticker.prompt })}
                autoComplete="off"
                onChange={(event) =>
                  dispatch({ t: 'draft', text: cleanAnswerText(event.target.value) })
                }
                onKeyDown={(event: KeyboardEvent<HTMLTextAreaElement>) => {
                  if (event.key === 'Escape') {
                    // Escape ends the box, never the viewer.
                    event.preventDefault();
                    event.stopPropagation();
                    if (!sending) cancel();
                  } else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
                    event.preventDefault();
                    if (!sending && text.trim() !== '')
                      void send({ text: text.trim() }, text, value);
                  }
                }}
              />
              {ANSWER_MAX - Array.from(text).length <= COUNTER_AT ? (
                <p className={styles.counter}>
                  {t('remaining', { count: ANSWER_MAX - Array.from(text).length })}
                </p>
              ) : null}
            </>
          ) : state.phase === 'idle' ? (
            <button
              type="button"
              className={styles.box}
              data-first=""
              onClick={() => dispatch({ t: 'draft', text: '' })}
            >
              {t('open')}
            </button>
          ) : null
        ) : null}

        {sticker.type === 'SLIDER' ? (
          <span className={styles.sliderWrap}>
            <span className={styles.track} />
            <span
              className={styles.thumb}
              style={{
                left: `${state.phase === 'answered' && state.answer && 'choice' in state.answer ? state.answer.choice : value}%`,
              }}
            >
              {sticker.emoji}
            </span>
            <input
              type="range"
              className={styles.range}
              min={0}
              max={100}
              step={1}
              data-first=""
              value={
                state.phase === 'answered' && state.answer && 'choice' in state.answer
                  ? state.answer.choice
                  : value
              }
              disabled={answered || sending}
              aria-label={t('sliderLabel', { prompt: sticker.prompt })}
              aria-valuetext={t('sliderValue', { value })}
              onChange={(event) => dispatch({ t: 'draft', value: Number(event.target.value) })}
            />
          </span>
        ) : null}

        {(sticker.type === 'QUESTION' || sticker.type === 'SLIDER') &&
        (state.phase === 'drafting' || state.phase === 'sending') ? (
          <div className={styles.actions}>
            <button
              type="button"
              className={styles.action}
              data-primary="true"
              disabled={sending || (sticker.type === 'QUESTION' && text.trim() === '')}
              onClick={() =>
                void (sticker.type === 'QUESTION'
                  ? send({ text: text.trim() }, text, value)
                  : send({ choice: value }, '', value))
              }
            >
              {sending ? t('sending') : t('send')}
            </button>
            <button type="button" className={styles.action} disabled={sending} onClick={cancel}>
              {t('cancel')}
            </button>
          </div>
        ) : null}

        {state.phase === 'answered' ? (
          <AnsweredLines
            sticker={sticker}
            state={state}
            note={note}
            onWithdraw={() => void withdraw()}
          />
        ) : null}
        {error !== null && errorText(error) ? (
          <p className={styles.error} role="alert">
            {errorText(error)}
          </p>
        ) : null}
      </div>
    </>
  );
}

/** What a sticker says once it is answered: what was sent, the result, or only "Thanks". */
function AnsweredLines({
  sticker,
  state,
  note,
  onWithdraw,
}: {
  sticker: Asking;
  state: Extract<StickerState, { phase: 'answered' }>;
  note: string | null;
  onWithdraw: () => void;
}) {
  const t = useTranslations('Swipe.flash.stickers');
  if (note) return <p className={styles.status}>{note}</p>;
  if (sticker.type === 'QUESTION') {
    return (
      <>
        <p className={styles.status}>{t('answerSent')}</p>
        <div className={styles.actions}>
          <button type="button" className={styles.action} onClick={onWithdraw}>
            {t('withdraw')}
          </button>
        </div>
      </>
    );
  }
  if (state.results && 'average' in state.results) {
    return <p className={styles.status}>{t('average', { average: state.results.average })}</p>;
  }
  // A poll with its result shows it on the options; until then, and for a slider, "Thanks".
  if (state.results && 'percent' in state.results) return null;
  return <p className={styles.status}>{t('thanks')}</p>;
}

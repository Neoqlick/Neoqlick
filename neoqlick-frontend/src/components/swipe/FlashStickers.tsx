'use client';

import { useTranslations } from 'next-intl';
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
  type FocusEvent,
  type KeyboardEvent,
  type RefObject,
} from 'react';
import { createPortal } from 'react-dom';
import { answerStickerAction, withdrawAnswerAction } from '@/app/[locale]/swipe/flash/[id]/actions';
import { ANSWER_MAX } from '@/lib/flash-composer/limits';
import {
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
import { useVisibleBox } from './composer/useVisibleBox';
import { placementStyle } from './stickers/placement';
import look from './stickers/Sticker.module.css';

/** The counter of an answer shows only when this few characters are left. */
const COUNTER_AT = 40;

type Asking = Exclude<ViewSticker, { type: 'MENTION' }>;

type LayerProps = {
  flashId: string;
  stickers: readonly ViewSticker[];
  /** The author's name, for the mention. */
  authorName: string;
  /** The chat with the author, for the mentioned person. */
  chatHref: (matchId: string) => string;
  /** True while any sticker holds the viewer (the timer waits, nothing advances). */
  onHold: (held: boolean) => void;
  /** The API said 404: the Flash ended, was hidden, or someone blocked the other. */
  onGone: () => void;
  /** What the live region says. */
  announce: (text: string) => void;
  /** What the viewer kept of the stickers of this Flash that were answered, by sticker. */
  outcomes: Readonly<Record<string, StickerState>>;
  /** A sticker was answered (or taken back): the viewer keeps it, so leaving and coming back shows it. */
  onOutcome: (flashId: string, stickerId: string, state: StickerState) => void;
};

/** Whether the focus that just came to this element is a keyboard's. */
function keyboardFocus(element: Element): boolean {
  try {
    return element.matches(':focus-visible');
  } catch {
    return true;
  }
}

/**
 * Keeps a sticker inside its frame: a sticker dragged to an edge, or a mention that is wider than
 * what is left, is shifted back by the few pixels it sticks out. Measured in the screen's pixels
 * and applied as the `translate` property, which acts before the sticker's own turn and scale.
 */
function useKeepInside(ref: RefObject<HTMLDivElement | null>) {
  useLayoutEffect(() => {
    const item = ref.current;
    const frame = item?.parentElement;
    if (!item || !frame) return undefined;
    const fit = () => {
      item.style.translate = '0px 0px';
      const a = item.getBoundingClientRect();
      const b = frame.getBoundingClientRect();
      if (!a.width || !b.width) return;
      const shift = (lo: number, hi: number, flo: number, fhi: number) =>
        hi - lo > fhi - flo
          ? (flo + fhi) / 2 - (lo + hi) / 2
          : lo < flo
            ? flo - lo
            : hi > fhi
              ? fhi - hi
              : 0;
      const x = shift(a.left, a.right, b.left, b.right);
      const y = shift(a.top, a.bottom, b.top, b.bottom);
      item.style.translate = `${Math.round(x)}px ${Math.round(y)}px`;
    };
    fit();
    // Measured again only when the sticker or the frame changes size (a state changes its content,
    // the window resizes), never on the viewer's own ticks.
    const watch = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(fit);
    watch?.observe(item);
    watch?.observe(frame);
    return () => watch?.disconnect();
  }, [ref]);
}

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
  outcomes,
  onOutcome,
}: LayerProps) {
  const t = useTranslations('Swipe.flash.stickers');
  const noticeId = useId();
  const asking = stickers.filter((sticker): sticker is Asking => sticker.type !== 'MENTION');
  const [answered, setAnswered] = useState<ReadonlySet<string>>(
    () =>
      new Set(
        asking
          .filter((sticker) => outcomes[sticker.id] || sticker.myAnswer)
          .map((sticker) => sticker.id),
      ),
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
    <div className={look.layer}>
      {showNotice ? (
        <p id={noticeId} className={look.notice}>
          {t('notice', { name: authorName })}
        </p>
      ) : null}
      {stickers.map((sticker) =>
        sticker.type === 'MENTION' ? (
          <Placed key={sticker.id} sticker={sticker}>
            <a
              className={look.mention}
              href={chatHref(sticker.matchId)}
              aria-label={t('mentionedLabel', { name: `@${authorName}` })}
            >
              {t('mentioned', { name: `@${authorName}` })}
            </a>
          </Placed>
        ) : (
          <AskingSticker
            key={sticker.id}
            flashId={flashId}
            sticker={sticker}
            saved={outcomes[sticker.id]}
            noticeId={showNotice ? noticeId : undefined}
            onAnswered={onAnswered}
            onHolding={onHolding}
            onOutcome={onOutcome}
            onGone={onGone}
            announce={announce}
          />
        ),
      )}
    </div>
  );
}

/** A sticker at its place in the frame, turned and scaled, and kept inside the frame. */
function Placed({
  sticker,
  open = false,
  children,
}: {
  sticker: ViewSticker;
  /** The answer box is open: the sticker leaves its place (see `AskingSticker`). */
  open?: boolean;
  children: React.ReactNode;
}) {
  const item = useRef<HTMLDivElement>(null);
  useKeepInside(item);
  return (
    <div ref={item} className={look.item} style={placementStyle(sticker)} hidden={open}>
      {children}
    </div>
  );
}

type StickerProps = {
  flashId: string;
  sticker: Asking;
  saved: StickerState | undefined;
  noticeId: string | undefined;
  onAnswered: (id: string) => void;
  onHolding: (id: string, on: boolean) => void;
  onOutcome: (flashId: string, stickerId: string, state: StickerState) => void;
  onGone: () => void;
  announce: (text: string) => void;
};

/** A poll, a question or a slider: one group named by its prompt, with the controls it needs. */
function AskingSticker({
  flashId,
  sticker,
  saved,
  noticeId,
  onAnswered,
  onHolding,
  onOutcome,
  onGone,
  announce,
}: StickerProps) {
  const t = useTranslations('Swipe.flash.stickers');
  const promptId = useId();
  const group = useRef<HTMLDivElement>(null);
  const [state, dispatch] = useReducer(
    reduceSticker,
    sticker,
    // A newer view that already has an answer (its results are fresher) wins over what was kept.
    (first) =>
      first.myAnswer ? initialStickerState(first) : (saved ?? initialStickerState(first)),
  );
  const [touch, setTouch] = useState({ pointerDown: false, focusInside: false });
  // Focus goes back into the sticker after a result or Cancel, only if it was in it.
  const refocus = useRef(false);
  const box = useVisibleBox();
  // Where an open answer box is drawn: the viewer's own root (the page behind it is inert, so the
  // body would not do), found when the box opens.
  const [host, setHost] = useState<Element | null>(null);

  const engaged = holdsViewer(state, touch);
  useEffect(() => {
    onHolding(sticker.id, engaged);
    return () => onHolding(sticker.id, false);
  }, [engaged, onHolding, sticker.id]);

  // What was answered is kept by the viewer, by Flash and sticker.
  useEffect(() => {
    if (state.phase === 'answered') onOutcome(flashId, sticker.id, state);
  }, [state, onOutcome, flashId, sticker.id]);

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

  // Only a keyboard's focus on a control holds the Flash, and each new focus decides it again: a
  // text field always matches `:focus-visible`, so the box that was just closed must not leave its
  // hold on the button the focus goes back to.
  function focused(event: FocusEvent<HTMLDivElement>) {
    const keyboard = keyboardFocus(event.target as Element);
    setTouch((now) => (now.focusInside === keyboard ? now : { ...now, focusInside: keyboard }));
  }
  function blurred(event: FocusEvent<HTMLDivElement>) {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
      setTouch((now) => (now.focusInside ? { ...now, focusInside: false } : now));
    }
  }

  // Escape anywhere in an open sticker (the box, Send, Cancel, the slider) ends the draft and never
  // the viewer; while the answer is on its way it is ignored, also not reaching the viewer.
  function escaped(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key !== 'Escape') return;
    if (state.phase === 'drafting') cancel();
    else if (state.phase !== 'sending' && state.phase !== 'withdrawing') return;
    event.preventDefault();
    event.stopPropagation();
  }

  // After a result, a failure or Cancel, a person who had the focus in the sticker is put back on
  // it. The request waits while something is on its way: the controls are disabled then, and the
  // sticker is redrawn when the result comes.
  const phase = state.phase;
  useEffect(() => {
    if (!refocus.current || phase === 'sending' || phase === 'withdrawing') return;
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
  const shownValue =
    state.phase === 'answered' && state.answer && 'choice' in state.answer
      ? state.answer.choice
      : value;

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

  /**
   * The control in use is about to be disabled or taken away: the focus goes to the sticker itself
   * now, so the page (and Escape) never falls to the body. Says whether the focus was inside.
   */
  function keepFocus(): boolean {
    const inside = group.current?.contains(document.activeElement) ?? false;
    if (inside) group.current?.focus({ preventScroll: true });
    return inside;
  }

  async function send(input: { choice: number } | { text: string }, draftText: string, at: number) {
    refocus.current = keepFocus();
    dispatch({ t: 'send', text: draftText, value: at });
    // A rejected call (offline, a page from before a deploy) is a failure like any other.
    const result = await answerStickerAction(flashId, sticker.id, input).catch(
      () => ({ ok: false, why: 'failed' }) as const,
    );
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
    keepFocus();
    dispatch({ t: 'withdrawStart' });
    const done = await withdrawAnswerAction(flashId, sticker.id).catch(() => false);
    if (done) {
      dispatch({ t: 'withdrawn' });
      announce(t('withdrawn'));
    } else {
      dispatch({ t: 'withdrawFailed' });
      announce(t('withdrawFailed'));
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
  const card = (
    <>
      {/* oxlint-disable jsx-a11y/no-noninteractive-element-interactions, jsx-a11y/prefer-tag-over-role */}
      <div
        ref={group}
        role="group"
        tabIndex={-1}
        data-sticker={sticker.type}
        aria-labelledby={promptId}
        aria-describedby={answered ? undefined : noticeId}
        className={boxOpen ? `${look.card} ${look.openCard}` : look.card}
        onPointerDown={pressed}
        onKeyDown={escaped}
        onFocus={focused}
        onBlur={blurred}
      >
        {/* oxlint-enable jsx-a11y/no-noninteractive-element-interactions, jsx-a11y/prefer-tag-over-role */}
        <p id={promptId} className={look.prompt}>
          {sticker.prompt}
        </p>

        {sticker.type === 'POLL' ? (
          <div className={look.options}>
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
                  className={look.option}
                  data-first={index === 0 ? '' : undefined}
                  data-chosen={chosen ? 'true' : undefined}
                  aria-pressed={answered ? chosen : undefined}
                  disabled={answered || sending}
                  onClick={() => void send({ choice: index }, '', 50)}
                >
                  {percent !== null ? (
                    <span className={look.share} style={{ width: `${percent}%` }} />
                  ) : null}
                  <span className={look.optionText}>
                    <span>{option}</span>
                    {percent !== null ? (
                      <span className={look.percent}>{t('percent', { percent })}</span>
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
                className={look.answerBox}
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
                  if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
                    event.preventDefault();
                    if (!sending && text.trim() !== '')
                      void send({ text: text.trim() }, text, value);
                  }
                }}
              />
              {ANSWER_MAX - Array.from(text).length <= COUNTER_AT ? (
                <p className={look.counter}>
                  {t('remaining', { count: ANSWER_MAX - Array.from(text).length })}
                </p>
              ) : null}
            </>
          ) : state.phase === 'idle' ? (
            <button
              type="button"
              className={look.box}
              data-first=""
              onClick={(event) => {
                setHost(event.currentTarget.closest('[data-phase]') ?? document.body);
                dispatch({ t: 'draft', text: '' });
              }}
            >
              {t('open')}
            </button>
          ) : null
        ) : null}

        {sticker.type === 'SLIDER' ? (
          <span className={look.sliderWrap}>
            <span className={look.track} />
            <span className={look.thumb} style={{ left: `${shownValue}%` }}>
              {sticker.emoji}
            </span>
            <input
              type="range"
              className={look.range}
              min={0}
              max={100}
              step={1}
              data-first=""
              value={shownValue}
              disabled={answered || sending}
              aria-label={t('sliderLabel', { prompt: sticker.prompt })}
              aria-valuetext={t('sliderValue', { value: shownValue })}
              onChange={(event) => dispatch({ t: 'draft', value: Number(event.target.value) })}
            />
          </span>
        ) : null}

        {(sticker.type === 'QUESTION' || sticker.type === 'SLIDER') &&
        (state.phase === 'drafting' || state.phase === 'sending') ? (
          <div className={look.actions}>
            <button
              type="button"
              className={look.action}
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
            <button type="button" className={look.action} disabled={sending} onClick={cancel}>
              {t('cancel')}
            </button>
          </div>
        ) : null}

        {state.phase === 'answered' || state.phase === 'withdrawing' ? (
          <AnsweredLines
            sticker={sticker}
            state={state}
            note={note}
            onWithdraw={() => void withdraw()}
          />
        ) : null}
        {error !== null && errorText(error) ? (
          <p className={look.error} role="alert">
            {errorText(error)}
          </p>
        ) : null}
      </div>
    </>
  );

  // An open answer box leaves the sticker's place, size and turn: it is drawn upright, at full
  // size, in the part of the screen the keyboard leaves, so its Send is never outside the frame or
  // under the keyboard. The sticker itself waits, hidden, where it was.
  return (
    <Placed sticker={sticker} open={boxOpen}>
      {boxOpen && host
        ? createPortal(
            <div
              className={look.openLayer}
              style={box ? { top: box.top, height: box.height, bottom: 'auto' } : undefined}
            >
              <div className={look.openFrame}>{card}</div>
            </div>,
            host,
          )
        : card}
    </Placed>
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
  state: Extract<StickerState, { phase: 'answered' | 'withdrawing' }>;
  note: string | null;
  onWithdraw: () => void;
}) {
  const t = useTranslations('Swipe.flash.stickers');
  if (state.phase === 'withdrawing') return <p className={look.status}>{t('sending')}</p>;
  if (note) return <p className={look.status}>{note}</p>;
  if (sticker.type === 'QUESTION') {
    return (
      <>
        <p className={look.status}>{t('answerSent')}</p>
        {state.withdrawFailed ? (
          <p className={look.error} role="alert">
            {t('withdrawFailed')}
          </p>
        ) : null}
        <div className={look.actions}>
          <button type="button" className={look.action} data-first="" onClick={onWithdraw}>
            {t('withdraw')}
          </button>
        </div>
      </>
    );
  }
  if (state.results && 'average' in state.results) {
    return <p className={look.status}>{t('average', { average: state.results.average })}</p>;
  }
  // A poll with its result shows it on the options; until then, and for a slider, "Thanks".
  if (state.results && 'percent' in state.results) return null;
  return <p className={look.status}>{t('thanks')}</p>;
}

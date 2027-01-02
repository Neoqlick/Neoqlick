'use client';

import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Button } from '@/components/ui/Button';
import look from '@/components/swipe/stickers/Sticker.module.css';
import { OPTION_MAX, PROMPT_MAX } from '@/lib/flash-composer/limits';
import {
  cleanStickerText,
  draftProblem,
  SLIDER_EMOJI,
  type AskingDraft,
} from '@/lib/flash-composer/stickers';
import styles from './Composer.module.css';
import { useVisibleBox } from './useVisibleBox';

type StickerLayerProps = {
  /** The fields the sticker starts with (blank for a new one). */
  initial: AskingDraft;
  /** Done with valid fields. */
  onDone: (draft: AskingDraft) => void;
  /** Cancel and Escape: what was there before stays. */
  onCancel: () => void;
  /** Called with a function that ends the layer as Escape does, for the composer's own Escape. */
  registerEscape: (end: (() => void) | null) => void;
};

/**
 * The layer that opens over the editor to write a poll, a question or a slider: the sticker itself,
 * as it will look, with the fields on it, and nothing else but the emoji of a slider, Cancel and
 * Done. It follows the visual viewport as the text layer does.
 */
export function StickerLayer({ initial, onDone, onCancel, registerEscape }: StickerLayerProps) {
  const t = useTranslations('FlashComposer');
  const [draft, setDraft] = useState(initial);
  const [tried, setTried] = useState(false);
  const fields = useRef<Array<HTMLInputElement | null>>([]);
  const box = useVisibleBox();
  const problem = draftProblem(draft);

  useEffect(() => {
    // The focus is made inside the tap that opened the layer, or the phone's keyboard stays shut.
    fields.current[0]?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    registerEscape(onCancel);
    return () => registerEscape(null);
  }, [registerEscape, onCancel]);

  function done() {
    if (problem) {
      setTried(true);
      // The first thing missing takes the focus.
      const at = problem === 'prompt' ? 0 : problem === 'option2' ? 2 : 1;
      fields.current[at]?.focus({ preventScroll: true });
      return;
    }
    onDone(draft);
  }

  function keydown(event: KeyboardEvent<HTMLInputElement>, at: number) {
    if (event.key === 'Escape') {
      // Escape ends the layer; it never closes the composer from here.
      event.preventDefault();
      event.stopPropagation();
      onCancel();
    } else if (event.key === 'Enter') {
      event.preventDefault();
      const next = fields.current[at + 1];
      if (next && !(event.ctrlKey || event.metaKey)) next.focus({ preventScroll: true });
      else done();
    }
  }

  const prompt = (
    <input
      ref={(element) => {
        fields.current[0] = element;
      }}
      className={look.promptInput}
      value={draft.prompt}
      aria-label={t(`sticker.promptLabel.${draft.kind}`)}
      placeholder={t(`sticker.promptPlaceholder.${draft.kind}`)}
      autoComplete="off"
      enterKeyHint={draft.kind === 'poll' ? 'next' : 'done'}
      aria-invalid={tried && problem === 'prompt' ? true : undefined}
      onChange={(event) =>
        setDraft({ ...draft, prompt: cleanStickerText(event.target.value, PROMPT_MAX) })
      }
      onKeyDown={(event) => keydown(event, 0)}
    />
  );

  return (
    <section
      className={styles.textLayer}
      aria-label={t(`sticker.layer.${draft.kind}`)}
      style={box ? { top: box.top, height: box.height, bottom: 'auto' } : undefined}
    >
      <div className={styles.textStage}>
        <div className={`${look.card} ${look.layerCard}`}>
          {prompt}
          {draft.kind === 'poll' ? (
            <div className={look.options}>
              {([0, 1] as const).map((at) => (
                <div key={at} className={look.option}>
                  <input
                    ref={(element) => {
                      fields.current[at + 1] = element;
                    }}
                    className={look.optionInput}
                    value={draft.options[at]}
                    aria-label={t('sticker.optionLabel', { number: at + 1 })}
                    placeholder={t(`sticker.optionPlaceholder.${at}`)}
                    autoComplete="off"
                    enterKeyHint={at === 0 ? 'next' : 'done'}
                    aria-invalid={
                      tried && (problem === `option${at + 1}` || problem === 'sameOptions')
                        ? true
                        : undefined
                    }
                    onChange={(event) => {
                      const options: [string, string] = [...draft.options];
                      options[at] = cleanStickerText(event.target.value, OPTION_MAX);
                      setDraft({ ...draft, options });
                    }}
                    onKeyDown={(event) => keydown(event, at + 1)}
                  />
                </div>
              ))}
            </div>
          ) : null}
          {draft.kind === 'question' ? (
            <span className={look.box}>{t('sticker.answerHere')}</span>
          ) : null}
          {draft.kind === 'slider' ? (
            <span className={look.sliderWrap} aria-hidden="true">
              <span className={look.track} />
              <span className={look.thumb} style={{ left: '50%' }}>
                {draft.emoji}
              </span>
            </span>
          ) : null}
        </div>
      </div>

      <div className={styles.textTools}>
        {draft.kind === 'slider' ? (
          <fieldset className={look.emojiRow}>
            <legend className="visually-hidden">{t('sticker.emojiLabel')}</legend>
            {SLIDER_EMOJI.map((glyph) => (
              <button
                key={glyph}
                type="button"
                className={look.emojiPick}
                aria-pressed={draft.emoji === glyph}
                onClick={() => setDraft({ ...draft, emoji: glyph })}
              >
                {glyph}
              </button>
            ))}
          </fieldset>
        ) : null}
        <p className={look.hint}>{t('sticker.byName')}</p>
        {tried && problem ? (
          <p className={look.missing} role="alert">
            {t(`sticker.problem.${problem}`)}
          </p>
        ) : null}
        <div className={styles.nextBar}>
          <Button variant="secondary" size="sm" onDark onClick={onCancel}>
            {t('sticker.cancel')}
          </Button>
          <Button size="sm" onDark aria-disabled={problem ? true : undefined} onClick={done}>
            {t('sticker.done')}
          </Button>
        </div>
      </div>
    </section>
  );
}
